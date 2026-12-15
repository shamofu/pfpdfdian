import * as fs from "node:fs";
import * as path from "node:path";
import { parseCommandString, type ParsedCommand } from "./cliOptions";
import { isLocalAbsolutePath, readPfpdfInstallation } from "./pfpdfInstallation";
import { t } from "../i18n";

const CONTROL_CHAR_RE = /[\0\r\n]/;
const WINDOWS_BATCH_EXT_RE = /\.(cmd|bat)$/i;
const WINDOWS_KNOWN_EXE_EXT_RE = /\.(exe|com|cmd|bat)$/i;

const packageLaunchers = /^(?:npx|npm|pnpm|pnpx|yarn|yarnpkg|bun|bunx|corepack)(?:-cli)?(?:\.(?:exe|com|cmd|bat|ps1|[cm]?js))?$/i;
const commandShells = /^(?:cmd|powershell|pwsh|bash|sh|zsh|fish|env)(?:\.exe)?$/i;

export interface LocalCommand extends ParsedCommand {
	options: string[];
	env: NodeJS.ProcessEnv;
}

type Installation = NonNullable<Awaited<ReturnType<typeof readPfpdfInstallation>>>;

function setupGuidance(): string {
	return t("Set pfpdf command to the installed pfpdf launcher from @pfnet-research/pfpdf or to node followed by the absolute path to its declared JavaScript entry point.", "「pfpdf コマンド」には @pfnet-research/pfpdf のランチャーを指定するか、node に続けてパッケージが指定する JavaScript 起動ファイルの絶対パスを入力してください。");
}

export async function resolveLocalCommand(raw: string, env: NodeJS.ProcessEnv = process.env, files?: Set<string>): Promise<LocalCommand & { installation?: Installation }> {
	const parsed = parseCommandString(raw);
	validateNoControlChars(raw, parsed.baseArgs);
	const name = path.basename(parsed.command);
	const isNode = /^node(?:\.exe)?$/i.test(name);
	const local = isLocalAbsolutePath(parsed.command);
	const fromPath = parsed.command === name && (isNode || /^pfpdf(?:\.(?:exe|cmd|bat|com))?$/i.test(name));
	if ((!local && !fromPath) || packageLaunchers.test(name) || commandShells.test(name)) {
		throw new Error(setupGuidance());
	}
	if (isNode) {
		const [script] = parsed.baseArgs;
		if (!script || !isLocalAbsolutePath(script) || !/\.js$/i.test(script) ||
			packageLaunchers.test(path.basename(script))) throw new Error(setupGuidance());
		files?.add(script);
		if (!isRegularFile(script)) {
			throw new Error(t("The pfpdf entry point is missing or unreadable. {setup}", "pfpdf の起動ファイルが見つからないか、読み取れません。{setup}", { setup: setupGuidance() }));
		}
	}
	const windowsCommand = process.platform === "win32" ? resolveWindowsExecutable(parsed.command, process.cwd(), env) : undefined;
	const executable = windowsCommand?.executable ?? (local ? parsed.command : (env.PATH ?? "").split(path.delimiter)
		.filter(isLocalAbsolutePath).map(dir => path.join(dir, name)).find(isExecutableFile));
	if (executable && isLocalAbsolutePath(executable)) files?.add(executable);
	if (!executable || !isLocalAbsolutePath(executable) || !isExecutableFile(executable)) {
		throw new Error(t("Could not find an installed executable for {command}. {setup}", "{command} の実行ファイルが見つかりません。{setup}", { command: parsed.command, setup: setupGuidance() }));
	}
	if (windowsCommand?.isBatch) {
		const installation = await readPfpdfInstallation(executable, files).catch(() => undefined);
		if (!installation?.declaredLauncher || !installation.shimDirectory) {
			throw new Error(t("Unrecognized Windows batch launcher. {setup}", "この Windows バッチは認識できません。{setup}", { setup: setupGuidance() }));
		}
		const adjacent = path.join(installation.shimDirectory, "node.exe");
		const node = isExecutableFile(adjacent) ? adjacent : resolveWindowsExecutable("node.exe", process.cwd(), env).executable;
		if (!isLocalAbsolutePath(node) || !isExecutableFile(node)) {
			throw new Error(t("Could not find node.exe beside the pfpdf launcher or on PATH. Set pfpdf command to the absolute paths to Node.js and the pfpdf JavaScript entry point.", "pfpdf ランチャーと同じ場所にも PATH 上にも node.exe が見つかりません。「pfpdf コマンド」には Node.js と pfpdf の JavaScript エントリーポイントの絶対パスを指定してください。"));
		}
		if (installation.nodePathPrefix) {
			const inherited = getEnvCaseInsensitive(env, "NODE_PATH");
			env = mergeProcessEnv(env, { NODE_PATH: [installation.nodePathPrefix, inherited].filter(Boolean).join(path.delimiter) });
		}
		files?.add(node);
		return { command: node, baseArgs: [installation.launcher], options: parsed.baseArgs, env, installation };
	}
	return { command: executable, env, baseArgs: isNode ? parsed.baseArgs.slice(0, 1) : [],
		options: isNode ? parsed.baseArgs.slice(1) : parsed.baseArgs };
}

/** Use one package and its declared entry point for Live, builds and diagnostics. */
export async function resolveInstalledPfpdf(raw: string, env: NodeJS.ProcessEnv = process.env, files?: Set<string>) {
	const { installation: batch, ...command } = await resolveLocalCommand(raw, env, files);
	const entry = command.baseArgs[0] ?? command.command;
	const installation = batch ?? await readPfpdfInstallation(entry, files).catch(() => undefined);
	if (!installation?.declaredLauncher || (process.platform === "win32" && !command.baseArgs.length) ||
		(!batch && command.baseArgs.length && installation.shimDirectory)) {
		throw new Error(t("Could not verify the @pfnet-research/pfpdf package and its launcher. {setup}", "@pfnet-research/pfpdf パッケージと起動ファイルの一致を確認できません。{setup}", { setup: setupGuidance() }));
	}
	if (command.baseArgs.length) {
		const runtime = await fs.promises.realpath(command.command).catch(() => undefined);
		if (!runtime || !isLocalAbsolutePath(runtime)) throw new Error(setupGuidance());
		files?.add(runtime);
		command.baseArgs = [installation.launcher];
	} else {
		command.command = installation.executable;
	}
	return { command, directory: installation.directory, installation };
}

export function mergeProcessEnv(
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
		if (!isLocalAbsolutePath(dir)) continue;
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

export function validateNoControlChars(command: string, args: string[]): void {
	if (CONTROL_CHAR_RE.test(command)) {
		throw new Error(t("Invalid control character in pfpdf command", "pfpdf コマンドに無効な制御文字があります。"));
	}
	for (const arg of args) {
		if (CONTROL_CHAR_RE.test(arg)) {
			throw new Error(t("Invalid control character in pfpdf argument", "pfpdf の引数に無効な制御文字があります。"));
		}
	}
}
