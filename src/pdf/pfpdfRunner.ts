import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as processTimers from "node:timers";
import { classifyPfpdfExit, failedPfpdfResult, type PfpdfBuildResult } from "./pfpdfResult";
import { t } from "../i18n";
import type { BuildScope } from "../core/types";
import { type PfpdfBuildRequest, resolveBrowserOptions, buildPfpdfCliArgs } from "./pfpdfArgs";
import { readPfpdfOptions } from "./cliOptions";
import {
	type LocalCommand,
	resolveInstalledPfpdf,
	mergeProcessEnv,
	validateNoControlChars,
} from "./pfpdfCommand";

export interface PfpdfRunCallbacks {
	onStdout?: (chunk: string) => void;
	onStderr?: (chunk: string) => void;
	onStart?: (info: { command: string; args: string[]; cwd: string }) => void;
}

function cancelledLaunch(command: string, args: string[]): PfpdfBuildResult {
	return failedPfpdfResult({ command, args, cancelled: true, classification: t("Cancelled", "キャンセル") });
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

type ProcessKind = "build" | "doctor";

export class PfpdfRunner {
	private activeProcess: { child: ChildProcess; kind: ProcessKind } | null = null;
	private cancelRequested = false;
	private launchGeneration = 0;

	public isRunning(kind?: ProcessKind): boolean {
		return this.activeProcess !== null && (kind === undefined || this.activeProcess.kind === kind);
	}

	public cancel(): boolean {
		this.launchGeneration++;
		const proc = this.activeProcess?.child;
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
		launchSignal?: AbortSignal,
	): Promise<PfpdfBuildResult> {
		const generation = this.launchGeneration;
		const commandStr = req.command?.trim() || "pfpdf";
		let cliArgs: string[];
		let parsed: LocalCommand;
		try {
			parsed = (await resolveInstalledPfpdf(commandStr, mergeProcessEnv(process.env, req.env))).command;
			cliArgs = buildPfpdfCliArgs(req, parsed.options);
			validateNoControlChars(commandStr, cliArgs);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return failedPfpdfResult({
				command: commandStr, args: [], outputPath: req.outputPath,
				classification: t("Invalid pfpdf build configuration: {message}", "pfpdf のビルド設定に誤りがあります。{message}", { message }),
				error: message,
			});
		}

		if (launchSignal?.aborted) return cancelledLaunch(parsed.command, cliArgs);
		const cwd = req.cwd ?? resolveDefaultCwd(req.inputPath, req.scope);

		try {
			const outDir = path.dirname(req.outputPath);
			if (outDir) {
				await fs.promises.mkdir(outDir, { recursive: true });
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return failedPfpdfResult({
				command: commandStr, args: cliArgs, outputPath: req.outputPath,
				classification: t("Failed to prepare output directory: {message}", "保存先フォルダーを準備できませんでした。{message}", { message }),
				error: message,
			});
		}

		if (launchSignal?.aborted) return cancelledLaunch(parsed.command, cliArgs);
		const result = await this.run("build", generation, parsed, cliArgs, cwd, callbacks, req.timeoutMs);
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
		const generation = this.launchGeneration;
		try {
			const { command: parsed } = await resolveInstalledPfpdf(commandStr);
			const { browser, baseOptions } = resolveBrowserOptions(config, parsed.options, false);
			const args = browser ? ["--doctor", "--browser-path", browser] : ["--doctor"];
			for (const option of readPfpdfOptions(baseOptions)) {
				if (option.kind === "flag" && option.name === "--host-fonts") args.push(option.name);
			}
			return this.run("doctor", generation, parsed, args, cwd, callbacks);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return failedPfpdfResult({ command: commandStr, args: [], classification: message });
		}
	}

	private async run(
		kind: ProcessKind,
		generation: number,
		parsed: LocalCommand,
		args: string[],
		cwd: string,
		callbacks?: PfpdfRunCallbacks,
		timeoutMs?: number,
	): Promise<PfpdfBuildResult> {
		if (generation !== this.launchGeneration) {
			return cancelledLaunch(parsed.command, args);
		}
		if (this.activeProcess !== null) {
			return failedPfpdfResult({
				command: parsed.command, args,
				classification: t("A pfpdf process is already running", "pfpdf はすでに実行中です。"),
			});
		}

		const combinedArgs = [...parsed.baseArgs, ...args];
		const invocation = { command: parsed.command, args: combinedArgs };
		try {
			validateNoControlChars(parsed.command, combinedArgs);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return failedPfpdfResult({
				...invocation,
				classification: t("Invalid pfpdf arguments: {message}", "pfpdf の引数に誤りがあります。{message}", { message }),
				error: message,
			});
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
				if (this.activeProcess?.child === child) {
					this.activeProcess = null;
				}
				resolve(result);
			};

			let child: ChildProcess;
			try {
				child = spawn(parsed.command, combinedArgs, {
					cwd,
					env: parsed.env,
					shell: false,
					windowsHide: true,
					stdio: ["ignore", "pipe", "pipe"],
				});
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				resolve(failedPfpdfResult({
					...invocation,
					durationMs: Date.now() - startTime,
					classification: t("Failed to spawn pfpdf: {message}", "pfpdf を起動できませんでした。{message}", { message }),
					error: message,
				}));
				return;
			}

			this.activeProcess = { child, kind };
			callbacks?.onStart?.({ ...invocation, cwd });

			if (timeoutMs && timeoutMs > 0) {
				timeoutHandle = processTimers.setTimeout(() => {
					timedOut = true;
					this.terminateProcessTree(child);
				}, timeoutMs);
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

			const snapshot = () => ({
				cancelled: this.cancelRequested,
				stdout,
				stderr,
				durationMs: Date.now() - startTime,
			});

			child.on("error", (err: NodeJS.ErrnoException) => {
				const isNotFound = err.code === "ENOENT";
				const message = isNotFound
					? `Command not found: ${parsed.command}`
					: err.message;
				finish(failedPfpdfResult({
					...invocation,
					...snapshot(),
					classification: isNotFound
						? t("pfpdf CLI failure: command not found ({command})", "コマンドが見つかりません。{command}", { command: parsed.command })
						: t("Failed to execute pfpdf: {message}", "pfpdf を実行できませんでした。{message}", { message }),
					error: message,
				}));
			});

			child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
				const status = { exitCode: code, signal, ...snapshot() };
				if (status.cancelled) {
					finish(failedPfpdfResult({
						...invocation,
						...status,
						classification: t("Cancelled", "キャンセル"),
						error: t("pfpdf build cancelled by user", "ビルドをキャンセルしました。"),
					}));
					return;
				}
				if (timedOut) {
					finish(failedPfpdfResult({
						...invocation,
						...status,
						classification: t("pfpdf CLI failure: render timed out", "描画がタイムアウトしました。"),
						error: t("pfpdf timed out after {ms}ms", "pfpdf が {ms} ミリ秒でタイムアウトしました。", { ms: timeoutMs ?? 0 }),
					}));
					return;
				}

				const classification = classifyPfpdfExit(code, status.stderr);
				finish(code === 0
					? { success: true, ...status, classification, ...invocation, error: undefined }
					: failedPfpdfResult({ ...invocation, ...status, classification }));
			});
		});
	}

	private terminateProcessTree(proc: ChildProcess): void {
		const safeKill = (signal?: NodeJS.Signals): void => {
			try {
				if (this.activeProcess?.child === proc && proc.exitCode === null && proc.signalCode === null) {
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
		const forceKill = processTimers.setTimeout(() => safeKill("SIGKILL"), 1500);
		forceKill.unref?.();
		proc.once("close", () => processTimers.clearTimeout(forceKill));
	}
}
