import * as path from "node:path";
import { parseCommandString, readPfpdfOptions, tokenizeCommandLine } from "./cliOptions";
import { isLocalAbsolutePath } from "./pfpdfInstallation";
import { t } from "../i18n";
import type { BuildScope } from "../core/types";
import { resolveLocalCommand, isExecutableFile } from "./pfpdfCommand";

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
	for (const option of readPfpdfOptions(args)) {
		if (option.name === "--browser-path") {
			if (browser) throw new Error(t("Specify --browser-path only once in {source}.", "「{source}」で --browser-path を指定できるのは一度だけです。", { source: browserSourceLabel(source) }));
			if (option.kind !== "value" || !option.value) throw new Error(t("Missing executable path after --browser-path in {source}.", "「{source}」の --browser-path の後に実行ファイルのパスを入力してください。", { source: browserSourceLabel(source) }));
			browser = option.value;
		} else if (option.name.startsWith("--browser-path=")) {
			throw new Error(t("In {source}, use --browser-path followed by a space and the executable path.", "「{source}」には --browser-path に続けて空白と実行ファイルのパスを入力してください。", { source: browserSourceLabel(source) }));
		} else {
			remaining.push(option.name);
			if (option.name === "--log-level") explicitLogLevel = true;
			if (option.kind === "value") remaining.push(option.value);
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

export function resolveBrowserOptions(config: Pick<PfpdfBuildRequest, "browserPath" | "extraArgs">, baseOptions: string[], required: boolean) {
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

export async function validatePdfBuildSettings(command: string, browserPath: string, extraArgs: string): Promise<void> {
	resolveBrowserOptions({ browserPath, extraArgs }, configuredCommandOptions(command), true);
	await resolveLocalCommand(command);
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
