import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as processTimers from "node:timers";
import { t } from "../i18n";
import type { PreviewContentLayout } from "../core/previewZoom";
import type {
	BuildScope,
	PdfOutputMode,
} from "../core/types";

export interface ParsedCommand {
	command: string;
	baseArgs: string[];
}

export interface PfpdfBuildRequest {
	/** Command string to invoke pfpdf (e.g. "pfpdf" or a custom CLI invocation). Defaults to "pfpdf". */
	command?: string;
	/** Absolute path to a locally installed Chromium-compatible browser. */
	browserPath?: string;
	/** Absolute path to the input Markdown file (file scope) or directory (folder scope). */
	inputPath: string;
	/** Absolute destination .pdf path. */
	outputPath: string;
	/** Optional build scope metadata ("file" or "folder"). */
	scope?: BuildScope;
	/** Working directory for the spawned process. */
	cwd?: string;
	/** Optional template preset name, local template directory path, or git:: URL. */
	template?: string;
	/** Whether to pass --host-fonts. */
	hostFonts?: boolean;
	/** Optional additional CLI flags as a tokenized string or string array. */
	extraArgs?: string | string[];
	/** Request renderer progress for a preview build. */
	showProgress?: boolean;
	/** Optional timeout in milliseconds. */
	timeoutMs?: number;
	/** Optional extra environment variables merged over process.env. */
	env?: NodeJS.ProcessEnv;
}

export interface PfpdfRunCallbacks {
	onStdout?: (chunk: string) => void;
	onStderr?: (chunk: string) => void;
	onStart?: (info: { command: string; args: string[]; cwd: string }) => void;
}

export interface PfpdfBuildResult {
	contentLayout?: PreviewContentLayout;
	success: boolean;
	exitCode: number | null;
	signal: NodeJS.Signals | null;
	cancelled: boolean;
	stdout: string;
	stderr: string;
	outputPath?: string;
	durationMs: number;
	classification: string;
	command: string;
	args: string[];
	error?: string;
}

export interface ResolvePdfOutputPathOptions {
	inputPath: string;
	scope: BuildScope;
	mode: PdfOutputMode;
	customOutputDir?: string;
	tempDir: string;
}

const CONTROL_CHAR_RE = /[\0\r\n]/;
const WINDOWS_BATCH_EXT_RE = /\.(cmd|bat)$/i;
const WINDOWS_KNOWN_EXE_EXT_RE = /\.(exe|com|cmd|bat)$/i;
const CMD_META_RE = /([()%!^"<>&|;, ])/g;
const CMD_EXE_META_RE = /([()%!^"<>&|;,= ])/g;

/**
 * Tokenize a CLI command or argument string respecting single and double quotes
 * while preserving Windows path backslashes (only escaping quotes per Windows argv rules).
 */
export function tokenizeCommandLine(raw: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let hasToken = false;
	let quote: '"' | "'" | null = null;

	let i = 0;
	while (i < raw.length) {
		const ch = raw[i];

		if (quote === "'") {
			if (ch === "'") {
				quote = null;
			} else {
				current += ch;
			}
			i += 1;
			continue;
		}

		if (quote === '"') {
			if (ch === "\\") {
				let backslashes = 0;
				while (i < raw.length && raw[i] === "\\") {
					backslashes += 1;
					i += 1;
				}
				if (i < raw.length && raw[i] === '"') {
					current += "\\".repeat(Math.floor(backslashes / 2));
					if (backslashes % 2 === 1) {
						current += '"';
					} else {
						quote = null;
					}
					i += 1;
				} else {
					current += "\\".repeat(backslashes);
				}
				continue;
			}
			if (ch === '"') {
				quote = null;
				i += 1;
				continue;
			}
			current += ch;
			i += 1;
			continue;
		}

		// Outside quotes
		if (/\s/.test(ch)) {
			if (hasToken) {
				tokens.push(current);
				current = "";
				hasToken = false;
			}
			i += 1;
			continue;
		}

		if (ch === '"' || ch === "'") {
			quote = ch;
			hasToken = true;
			i += 1;
			continue;
		}

		current += ch;
		hasToken = true;
		i += 1;
	}

	if (quote !== null) {
		throw new Error(t("Unclosed {quote} quote in command string", "コマンド内の引用符 {quote} が閉じていません。", { quote }));
	}

	if (hasToken) {
		tokens.push(current);
	}

	return tokens;
}

export function parseCommandString(raw: string): ParsedCommand {
	const tokens = tokenizeCommandLine(raw);
	if (tokens.length === 0 || tokens[0].length === 0) {
		throw new Error(t("pfpdf command string cannot be empty", "pfpdf コマンドを入力してください。"));
	}
	return {
		command: tokens[0],
		baseArgs: tokens.slice(1),
	};
}

export function isLocalAbsolutePath(value: string): boolean {
	return process.platform === "win32" ? /^[a-z]:[\\/]/i.test(value) : value.startsWith("/") && !value.startsWith("//");
}

const packageLaunchers = /^(?:npx|npm|pnpm|pnpx|yarn|yarnpkg|bun|bunx|corepack)(?:-cli)?(?:\.(?:exe|com|cmd|bat|ps1|[cm]?js))?$/i;
const commandShells = /^(?:cmd|powershell|pwsh|bash|sh|zsh|fish|env)(?:\.exe)?$/i;

interface LocalCommand extends ParsedCommand {
	options: string[];
}

export function parseLocalCommand(raw: string, env: NodeJS.ProcessEnv = process.env): LocalCommand {
	const parsed = parseCommandString(raw);
	validateNoControlChars(raw, parsed.baseArgs);
	const name = path.basename(parsed.command);
	const isNode = /^node(?:\.exe)?$/i.test(name);
	const local = isLocalAbsolutePath(parsed.command);
	const setup = t("Set pfpdf command to the installed pfpdf executable or a trusted local wrapper.", "「pfpdf コマンド」にはインストール済みの pfpdf の実行ファイルか信頼できるローカルラッパーを指定してください。");
	const fromPath = parsed.command === name && (isNode || /^pfpdf(?:\.(?:exe|cmd|bat|com))?$/i.test(name));
	if ((!local && !fromPath) || packageLaunchers.test(name) || commandShells.test(name)) {
		throw new Error(setup);
	}
	if (isNode) {
		const [script] = parsed.baseArgs;
		if (!script || !isLocalAbsolutePath(script) || !/\.[cm]?js$/i.test(script) ||
			packageLaunchers.test(path.basename(script)) || !isRegularFile(script)) throw new Error(setup);
	}
	const executable = process.platform === "win32"
		? resolveWindowsExecutable(parsed.command, process.cwd(), env).executable
		: local ? parsed.command : (env.PATH ?? "").split(path.delimiter)
			.filter(isLocalAbsolutePath).map(dir => path.join(dir, name)).find(isExecutableFile);
	if (!executable || !isLocalAbsolutePath(executable) || !isExecutableFile(executable)) {
		throw new Error(t("Could not find an installed executable for {command}. {setup}", "{command} の実行ファイルが見つかりません。{setup}", { command: parsed.command, setup }));
	}
	return { command: executable, baseArgs: isNode ? parsed.baseArgs.slice(0, 1) : [],
		options: isNode ? parsed.baseArgs.slice(1) : parsed.baseArgs };
}

const optionsWithValues = new Set(["--input", "--output", "--template", "--template-preset", "--title",
	"--logo", "--font-dir", "--render-timeout-ms", "--log-level"]);

type BrowserOptionSource = "pfpdf command" | "Extra CLI arguments";

export function browserSourceLabel(source: BrowserOptionSource | "Chromium executable path"): string {
	switch (source) {
		case "pfpdf command": return t("pfpdf command", "pfpdf コマンド");
		case "Extra CLI arguments": return t("Extra CLI arguments", "CLI の追加引数");
		case "Chromium executable path": return t("Chromium executable path", "Chromium の実行ファイル");
	}
}

function takeBrowserOption(args: string[], source: BrowserOptionSource) {
	let browser = "";
	const remaining: string[] = [];
	let explicitLogLevel = false;
	for (let i = 0; i < args.length; i++) {
		const option = args[i];
		if (option === "--browser-path") {
			if (browser) throw new Error(t("Specify --browser-path only once in {source}.", "「{source}」で --browser-path を指定できるのは一度だけです。", { source: browserSourceLabel(source) }));
			browser = args[++i];
			if (!browser) throw new Error(t("Missing executable path after --browser-path in {source}.", "「{source}」の --browser-path の後に実行ファイルのパスを入力してください。", { source: browserSourceLabel(source) }));
		} else if (option.startsWith("--browser-path=")) {
			throw new Error(t("In {source}, use --browser-path followed by a space and the executable path.", "「{source}」には --browser-path に続けて空白と実行ファイルのパスを入力してください。", { source: browserSourceLabel(source) }));
		} else {
			remaining.push(option);
			if (option === "--log-level") explicitLogLevel = true;
			if (optionsWithValues.has(option) && i + 1 < args.length) remaining.push(args[++i]);
		}
	}
	return { browser, remaining, explicitLogLevel };
}

function configuredCommandOptions(command: string): string[] {
	const parsed = parseCommandString(command);
	return /^node(?:\.exe)?$/i.test(path.basename(parsed.command)) ? parsed.baseArgs.slice(1) : parsed.baseArgs;
}

export function getBrowserPathSources(command: string, extraArgs: string): BrowserOptionSource[] {
	const sources: BrowserOptionSource[] = [];
	if (takeBrowserOption(configuredCommandOptions(command), "pfpdf command").browser) sources.push("pfpdf command");
	if (takeBrowserOption(tokenizeCommandLine(extraArgs), "Extra CLI arguments").browser) sources.push("Extra CLI arguments");
	return sources;
}

function resolveBrowserOptions(config: Pick<PfpdfBuildRequest, "browserPath" | "extraArgs">, baseOptions: string[], required: boolean) {
	const base = takeBrowserOption(baseOptions, "pfpdf command");
	const args = typeof config.extraArgs === "string" ? tokenizeCommandLine(config.extraArgs) : config.extraArgs ?? [];
	const extra = takeBrowserOption(args, "Extra CLI arguments");
	const paths = ([
		{ source: "Chromium executable path", value: config.browserPath?.trim() },
		{ source: "pfpdf command", value: base.browser },
		{ source: "Extra CLI arguments", value: extra.browser },
	] as const).filter(entry => entry.value);
	if (paths.length > 1) {
		throw new Error(t("Specify the Chromium executable path only once. Check {sources}.", "Chromium の実行ファイルを指定する場所は一つにしてください。{sources}を確認してください。", { sources: paths.map(entry => browserSourceLabel(entry.source)).join(t(" and ", "と")) }));
	}
	const browser = paths[0]?.value ?? "";
	const guidance = t("Open Settings → pfpdfdian → Chromium executable path and choose Find installed browsers…", "設定の「pfpdfdian」→「Chromium の実行ファイル」で「インストール済みのブラウザーを探す…」を選んでください。");
	if (!browser && required) throw new Error(guidance);
	if (browser && (!isLocalAbsolutePath(browser) || !isExecutableFile(browser))) {
		throw new Error(t("The browser in {source} must be the absolute path to an installed executable. ", "「{source}」にはインストール済みのブラウザーの絶対パスを指定してください。", { source: browserSourceLabel(paths[0].source) }) +
			(paths[0].source === "Chromium executable path" ? guidance : t("Update --browser-path in {source}.", "「{source}」の --browser-path を確認してください。", { source: browserSourceLabel(paths[0].source) })));
	}
	return { browser, baseOptions: base.remaining, extraArgs: extra.remaining, explicitLogLevel: base.explicitLogLevel || extra.explicitLogLevel };
}

export function validatePdfBuildSettings(command: string, browserPath: string, extraArgs: string): void {
	resolveBrowserOptions({ browserPath, extraArgs }, configuredCommandOptions(command), true);
	parseLocalCommand(command);
}

export function buildPfpdfCliArgs(req: PfpdfBuildRequest, commandOptions: string[] = []): string[] {
	const { browser, baseOptions, extraArgs, explicitLogLevel } = resolveBrowserOptions(req, commandOptions, true);
	const args: string[] = ["--input", req.inputPath, "--output", req.outputPath, "--browser-path", browser, ...baseOptions];

	const template = req.template?.trim();
	if (template) {
		args.push("--template", template);
	}

	if (req.hostFonts) {
		args.push("--host-fonts");
	}

	if (req.showProgress && !explicitLogLevel) args.push("--log-level", "info");
	return [...args, ...extraArgs];
}

function stripTrailingSeparators(p: string): string {
	// Keep root paths like "/" or "C:\" intact while trimming redundant trailing slashes.
	if (p.length <= 1) {
		return p;
	}
	if (/^[A-Za-z]:[\\/]+$/.test(p)) {
		return p.slice(0, 3);
	}
	return p.replace(/[\\/]+$/, "");
}

function deriveBasePdfName(inputPath: string, scope: BuildScope): string {
	const cleaned = stripTrailingSeparators(inputPath);
	if (scope === "folder") {
		const folderName = path.basename(cleaned);
		return folderName && folderName !== "." && folderName !== ".."
			? `${folderName}.pdf`
			: "document.pdf";
	}
	const ext = path.extname(cleaned);
	const base = path.basename(cleaned, ext);
	return base ? `${base}.pdf` : "document.pdf";
}

export function resolvePdfOutputPath(opts: ResolvePdfOutputPathOptions): string {
	const cleanedInput = stripTrailingSeparators(opts.inputPath);

	if (opts.mode === "temp") {
		const normalizedForHash = cleanedInput.replace(/\\/g, "/");
		const digest = createHash("sha256")
			.update(`${opts.scope}:${normalizedForHash}`)
			.digest("hex")
			.slice(0, 16);
		return path.join(opts.tempDir, "pfpdfdian", `${digest}.pdf`);
	}

	const pdfFileName = deriveBasePdfName(cleanedInput, opts.scope);

	if (opts.mode === "custom") {
		const customDir = opts.customOutputDir?.trim();
		if (customDir) {
			return path.join(customDir, pdfFileName);
		}
	}

	// "alongside" (or fallback when "custom" has no customOutputDir)
	if (opts.scope === "folder") {
		return path.join(cleanedInput, pdfFileName);
	}
	return path.join(path.dirname(cleanedInput), pdfFileName);
}

export function classifyPfpdfExit(
	exitCode: number | null,
	stderr: string,
): string {
	if (exitCode === 0) {
		return t("Success", "成功");
	}
	if (exitCode === 2) {
		if (/mathjax|math|tex|formula/i.test(stderr)) {
			return t("pfpdf MathJax/content validation error (exit code 2): MathJax rendering or formula error", "MathJax の描画または数式に誤りがあります（終了コード 2）。");
		}
		return t("pfpdf MathJax/content validation error (exit code 2)", "MathJax または文書の内容を確認してください（終了コード 2）。");
	}
	if (exitCode === null) {
		return t("pfpdf process terminated unexpectedly (no exit code)", "pfpdf が予期せず終了しました（終了コードなし）。");
	}
	if (/enoent|not recognized|command not found/i.test(stderr)) {
		return t("pfpdf CLI failure (exit code {exitCode}): command not found", "コマンドが見つかりません（終了コード {exitCode}）。", { exitCode });
	}
	if (/chromium|browser|executable/i.test(stderr)) {
		return t("pfpdf CLI failure (exit code {exitCode}): browser or renderer error", "ブラウザーまたは描画処理でエラーが発生しました（終了コード {exitCode}）。", { exitCode });
	}
	if (/timeout|timed out/i.test(stderr)) {
		return t("pfpdf CLI failure (exit code {exitCode}): render timed out", "描画がタイムアウトしました（終了コード {exitCode}）。", { exitCode });
	}
	return t("pfpdf CLI failure (exit code {exitCode})", "pfpdf の実行に失敗しました（終了コード {exitCode}）。", { exitCode });
}

function mergeProcessEnv(
	base: NodeJS.ProcessEnv,
	overrides?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
	const merged: NodeJS.ProcessEnv = { ...base };
	if (!overrides) {
		return merged;
	}
	if (process.platform !== "win32") {
		return { ...merged, ...overrides };
	}
	for (const [overrideKey, overrideVal] of Object.entries(overrides)) {
		const lower = overrideKey.toLowerCase();
		for (const existingKey of Object.keys(merged)) {
			if (existingKey.toLowerCase() === lower && existingKey !== overrideKey) {
				delete merged[existingKey];
			}
		}
		merged[overrideKey] = overrideVal;
	}
	return merged;
}

function getEnvCaseInsensitive(
	env: NodeJS.ProcessEnv,
	key: string,
): string | undefined {
	const target = key.toLowerCase();
	for (const [k, v] of Object.entries(env)) {
		if (k.toLowerCase() === target && typeof v === "string") {
			return v;
		}
	}
	return undefined;
}

function isRegularFile(filePath: string): boolean {
	try {
		return fs.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

export function isExecutableFile(filePath: string): boolean {
	try {
		fs.accessSync(filePath, fs.constants.X_OK);
		return fs.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

export function resolveWindowsExecutable(
	command: string,
	cwd: string,
	env: NodeJS.ProcessEnv,
): { executable: string; isBatch: boolean } {
	const hasPathSeparator =
		command.includes("\\") ||
		command.includes("/") ||
		/^[A-Za-z]:/.test(command);

	const rawPathExt =
		getEnvCaseInsensitive(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD";
	const pathExts = rawPathExt
		.split(";")
		.map((ext) => ext.trim())
		.filter((ext) => WINDOWS_KNOWN_EXE_EXT_RE.test(ext));
	const candidateExts =
		pathExts.length > 0 ? pathExts : [".EXE", ".COM", ".CMD", ".BAT"];

	if (hasPathSeparator) {
		const resolved = path.isAbsolute(command)
			? command
			: path.resolve(cwd, command);

		if (WINDOWS_KNOWN_EXE_EXT_RE.test(resolved)) {
			return {
				executable: resolved,
				isBatch: WINDOWS_BATCH_EXT_RE.test(resolved),
			};
		}

		// Probe Windows executable extensions before falling back to extensionless shims (e.g. node_modules/.bin/pfpdf -> pfpdf.cmd).
		for (const ext of [".exe", ".com", ".cmd", ".bat"]) {
			const withExt = `${resolved}${ext}`;
			if (isRegularFile(withExt)) {
				return {
					executable: withExt,
					isBatch: WINDOWS_BATCH_EXT_RE.test(withExt),
				};
			}
		}

		return {
			executable: resolved,
			isBatch: false,
		};
	}

	const pathValue = getEnvCaseInsensitive(env, "PATH") ?? "";
	const pathDirs = pathValue
		.split(";")
		.map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"))
		.filter((dir) => dir.length > 0);

	const hasKnownExt = WINDOWS_KNOWN_EXE_EXT_RE.test(command);

	for (const dir of pathDirs) {
		if (hasKnownExt) {
			const candidate = path.join(dir, command);
			if (isRegularFile(candidate)) {
				return {
					executable: candidate,
					isBatch: WINDOWS_BATCH_EXT_RE.test(candidate),
				};
			}
		} else {
			for (const ext of candidateExts) {
				const candidate = path.join(dir, `${command}${ext}`);
				if (isRegularFile(candidate)) {
					return {
						executable: candidate,
						isBatch: WINDOWS_BATCH_EXT_RE.test(candidate),
					};
				}
			}
		}
	}

	return {
		executable: command,
		isBatch: WINDOWS_BATCH_EXT_RE.test(command),
	};
}

function escapeWindowsCmdExecutable(executable: string): string {
	if (executable.includes('"')) {
		throw new Error(t("Invalid double quote in Windows executable path", "Windows の実行ファイルのパスに無効な二重引用符があります。"));
	}
	return executable.replace(CMD_EXE_META_RE, "^$1");
}

/**
 * Escapes an argument for invocation of a Windows .cmd/.bat file through
 * `cmd.exe /d /s /c` with `windowsVerbatimArguments: true`.
 * Double-escaping cmd metacharacters prevents CVE-2024-27980 style batch injection
 * while delivering spaces, Japanese characters, quotes, and %VAR% verbatim.
 */
function escapeWindowsCmdArg(arg: string): string {
	let escaped = arg.replace(/(\\*)"/g, '$1$1\\"');
	escaped = escaped.replace(/(\\*)$/, "$1$1");
	escaped = `"${escaped}"`;
	escaped = escaped.replace(CMD_META_RE, "^$1");
	escaped = escaped.replace(CMD_META_RE, "^$1");
	return escaped;
}

function validateNoControlChars(command: string, args: string[]): void {
	if (CONTROL_CHAR_RE.test(command)) {
		throw new Error(t("Invalid control character in pfpdf command", "pfpdf コマンドに無効な制御文字があります。"));
	}
	for (const arg of args) {
		if (CONTROL_CHAR_RE.test(arg)) {
			throw new Error(t("Invalid control character in pfpdf argument", "pfpdf の引数に無効な制御文字があります。"));
		}
	}
}

function resolveDefaultCwd(inputPath: string, scope?: BuildScope): string {
	if (scope === "folder") {
		return inputPath;
	}
	try {
		if (fs.statSync(inputPath).isDirectory()) {
			return inputPath;
		}
	} catch {
		// Fall back to parent directory if the path does not yet exist.
	}
	return path.dirname(inputPath);
}

export class PfpdfRunner {
	private activeProcess: ChildProcess | null = null;
	private cancelRequested = false;

	public isRunning(): boolean {
		return this.activeProcess !== null;
	}

	public cancel(): boolean {
		const proc = this.activeProcess;
		if (!proc) {
			return false;
		}
		this.cancelRequested = true;
		this.terminateProcessTree(proc);
		return true;
	}

	public async build(
		req: PfpdfBuildRequest,
		callbacks?: PfpdfRunCallbacks,
	): Promise<PfpdfBuildResult> {
		const commandStr = req.command?.trim() || "pfpdf";
		let cliArgs: string[];
		let parsed: LocalCommand;
		try {
			parsed = parseLocalCommand(commandStr, mergeProcessEnv(process.env, req.env));
			cliArgs = buildPfpdfCliArgs(req, parsed.options);
			validateNoControlChars(commandStr, cliArgs);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return {
				success: false,
				exitCode: null,
				signal: null,
				cancelled: false,
				stdout: "",
				stderr: "",
				outputPath: req.outputPath,
				durationMs: 0,
				classification: t("Invalid pfpdf build configuration: {message}", "pfpdf のビルド設定に誤りがあります。{message}", { message }),
				command: commandStr,
				args: [],
				error: message,
			};
		}

		const cwd = req.cwd ?? resolveDefaultCwd(req.inputPath, req.scope);

		try {
			const outDir = path.dirname(req.outputPath);
			if (outDir) {
				await fs.promises.mkdir(outDir, { recursive: true });
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return {
				success: false,
				exitCode: null,
				signal: null,
				cancelled: false,
				stdout: "",
				stderr: "",
				outputPath: req.outputPath,
				durationMs: 0,
				classification: t("Failed to prepare output directory: {message}", "保存先フォルダーを準備できませんでした。{message}", { message }),
				command: commandStr,
				args: cliArgs,
				error: message,
			};
		}

		const result = await this.run(parsed, cliArgs, cwd, callbacks, {
			timeoutMs: req.timeoutMs,
			env: req.env,
		});
		return {
			...result,
			outputPath: req.outputPath,
		};
	}

	public async runDoctor(
		commandStr: string,
		cwd: string,
		callbacks?: PfpdfRunCallbacks,
		config: Pick<PfpdfBuildRequest, "browserPath" | "extraArgs"> = {},
	): Promise<PfpdfBuildResult> {
		try {
			const parsed = parseLocalCommand(commandStr);
			const { browser, baseOptions } = resolveBrowserOptions(config, parsed.options, false);
			const args = browser ? ["--doctor", "--browser-path", browser] : ["--doctor"];
			return this.run(parsed, [...args, ...baseOptions], cwd, callbacks);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return { success: false, exitCode: null, signal: null, cancelled: false, stdout: "", stderr: "",
				durationMs: 0, classification: message, command: commandStr, args: [], error: message };
		}
	}

	private async run(
		parsed: ParsedCommand,
		args: string[],
		cwd: string,
		callbacks?: PfpdfRunCallbacks,
		opts?: { timeoutMs?: number; env?: NodeJS.ProcessEnv },
	): Promise<PfpdfBuildResult> {
		if (this.activeProcess !== null) {
			return {
				success: false,
				exitCode: null,
				signal: null,
				cancelled: false,
				stdout: "",
				stderr: "",
				durationMs: 0,
				classification: t("A pfpdf process is already running", "pfpdf はすでに実行中です。"),
				command: parsed.command,
				args,
				error: t("A pfpdf process is already running", "pfpdf はすでに実行中です。"),
			};
		}

		const mergedEnv = mergeProcessEnv(process.env, opts?.env);
		const combinedArgs = [...parsed.baseArgs, ...args];
		try {
			validateNoControlChars(parsed.command, combinedArgs);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return {
				success: false,
				exitCode: null,
				signal: null,
				cancelled: false,
				stdout: "",
				stderr: "",
				durationMs: 0,
				classification: t("Invalid pfpdf arguments: {message}", "pfpdf の引数に誤りがあります。{message}", { message }),
				command: parsed.command,
				args: combinedArgs,
				error: message,
			};
		}

		let spawnBin = parsed.command;
		let spawnArgs = combinedArgs;
		let windowsVerbatimArguments = false;

		if (process.platform === "win32") {
			const resolved = resolveWindowsExecutable(parsed.command, cwd, mergedEnv);
			if (resolved.isBatch) {
				try {
					const escapedExe = escapeWindowsCmdExecutable(resolved.executable);
					const escapedArgs = combinedArgs.map(escapeWindowsCmdArg);
					const commandLine =
						escapedArgs.length > 0
							? `${escapedExe} ${escapedArgs.join(" ")}`
							: escapedExe;
					spawnBin =
						getEnvCaseInsensitive(mergedEnv, "ComSpec") ?? "cmd.exe";
					// Switch cmd.exe to UTF-8 (CP 65001) before invoking the batch shim so
					// non-ASCII (e.g. Japanese) paths inside UTF-8 npm/pnpm .cmd files do not mojibake.
					spawnArgs = [
						"/d",
						"/s",
						"/c",
						`"chcp 65001>nul 2>nul & ${commandLine}"`,
					];
					windowsVerbatimArguments = true;
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					return {
						success: false,
						exitCode: null,
						signal: null,
						cancelled: false,
						stdout: "",
						stderr: "",
						durationMs: 0,
						classification: t("Invalid Windows batch command: {message}", "Windows のバッチコマンドに誤りがあります。{message}", { message }),
						command: parsed.command,
						args: combinedArgs,
						error: message,
					};
				}
			} else {
				spawnBin = resolved.executable;
			}
		}

		const startTime = Date.now();
		this.cancelRequested = false;

		return new Promise<PfpdfBuildResult>((resolve) => {
			let stdout = "";
			let stderr = "";
			let settled = false;
			let timedOut = false;
			let timeoutHandle: NodeJS.Timeout | null = null;

			const finish = (result: PfpdfBuildResult): void => {
				if (settled) {
					return;
				}
				settled = true;
				if (timeoutHandle !== null) {
					processTimers.clearTimeout(timeoutHandle);
					timeoutHandle = null;
				}
				if (this.activeProcess === child) {
					this.activeProcess = null;
				}
				resolve(result);
			};

			let child: ChildProcess;
			try {
				child = spawn(spawnBin, spawnArgs, {
					cwd,
					env: mergedEnv,
					shell: false,
					windowsHide: true,
					windowsVerbatimArguments,
					stdio: ["ignore", "pipe", "pipe"],
				});
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				resolve({
					success: false,
					exitCode: null,
					signal: null,
					cancelled: false,
					stdout: "",
					stderr: "",
					durationMs: Date.now() - startTime,
					classification: t("Failed to spawn pfpdf: {message}", "pfpdf を起動できませんでした。{message}", { message }),
					command: parsed.command,
					args: combinedArgs,
					error: message,
				});
				return;
			}

			this.activeProcess = child;
			callbacks?.onStart?.({
				command: parsed.command,
				args: combinedArgs,
				cwd,
			});

			if (opts?.timeoutMs && opts.timeoutMs > 0) {
				timeoutHandle = processTimers.setTimeout(() => {
					timedOut = true;
					this.terminateProcessTree(child);
				}, opts.timeoutMs);
				timeoutHandle.unref?.();
			}

			child.stdout?.setEncoding("utf8");
			child.stdout?.on("data", (chunk: string) => {
				stdout += chunk;
				callbacks?.onStdout?.(chunk);
			});

			child.stderr?.setEncoding("utf8");
			child.stderr?.on("data", (chunk: string) => {
				stderr += chunk;
				callbacks?.onStderr?.(chunk);
			});

			child.on("error", (err: NodeJS.ErrnoException) => {
				const isNotFound = err.code === "ENOENT";
				const message = isNotFound
					? `Command not found: ${parsed.command}`
					: err.message;
				finish({
					success: false,
					exitCode: null,
					signal: null,
					cancelled: this.cancelRequested,
					stdout,
					stderr,
					durationMs: Date.now() - startTime,
					classification: isNotFound
						? t("pfpdf CLI failure: command not found ({command})", "コマンドが見つかりません。{command}", { command: parsed.command })
						: t("Failed to execute pfpdf: {message}", "pfpdf を実行できませんでした。{message}", { message }),
					command: parsed.command,
					args: combinedArgs,
					error: message,
				});
			});

			child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
				const durationMs = Date.now() - startTime;
				if (this.cancelRequested) {
					finish({
						success: false,
						exitCode: code,
						signal,
						cancelled: true,
						stdout,
						stderr,
						durationMs,
						classification: t("Cancelled", "キャンセル"),
						command: parsed.command,
						args: combinedArgs,
						error: t("pfpdf build cancelled by user", "ビルドをキャンセルしました。"),
					});
					return;
				}
				if (timedOut) {
					finish({
						success: false,
						exitCode: code,
						signal,
						cancelled: false,
						stdout,
						stderr,
						durationMs,
						classification: t("pfpdf CLI failure: render timed out", "描画がタイムアウトしました。"),
						command: parsed.command,
						args: combinedArgs,
						error: t("pfpdf timed out after {ms}ms", "pfpdf が {ms} ミリ秒でタイムアウトしました。", { ms: opts?.timeoutMs ?? 0 }),
					});
					return;
				}

				const classification = classifyPfpdfExit(code, stderr);
				const success = code === 0;
				finish({
					success,
					exitCode: code,
					signal,
					cancelled: false,
					stdout,
					stderr,
					durationMs,
					classification,
					command: parsed.command,
					args: combinedArgs,
					error: success ? undefined : classification,
				});
			});
		});
	}

	private terminateProcessTree(proc: ChildProcess): void {
		const safeKill = (signal?: NodeJS.Signals): void => {
			try {
				if (proc.exitCode === null && !proc.killed) {
					proc.kill(signal);
				}
			} catch {
				// Process already exited.
			}
		};

		const pid = proc.pid;
		if (process.platform === "win32" && typeof pid === "number") {
			let fallbackTimer: NodeJS.Timeout | null = processTimers.setTimeout(
				() => {
					fallbackTimer = null;
					safeKill();
				},
				250,
			);
			fallbackTimer.unref?.();

			const clearFallbackAndKill = (): void => {
				if (fallbackTimer !== null) {
					processTimers.clearTimeout(fallbackTimer);
					fallbackTimer = null;
				}
				safeKill();
			};

			try {
				const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
					windowsHide: true,
					stdio: "ignore",
				});
				killer.on("error", clearFallbackAndKill);
				killer.on("close", clearFallbackAndKill);
			} catch {
				clearFallbackAndKill();
			}
			return;
		}

		safeKill("SIGTERM");
		const forceKill = processTimers.setTimeout(() => {
			if (this.activeProcess === proc) {
				safeKill("SIGKILL");
			}
		}, 1500);
		forceKill.unref?.();
	}
}
