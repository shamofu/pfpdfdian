import type { PreviewContentLayout } from "../core/previewZoom";
import { t } from "../i18n";

interface ProcessStatus {
	exitCode: number | null;
	signal: NodeJS.Signals | null;
	cancelled: boolean;
	stdout: string;
	stderr: string;
	durationMs: number;
}

export interface PfpdfBuildResult extends ProcessStatus {
	contentLayout?: PreviewContentLayout;
	success: boolean;
	outputPath?: string;
	classification: string;
	command: string;
	args: string[];
	error?: string;
}

type FailureDetails = Pick<PfpdfBuildResult, "command" | "args" | "classification" | "error" | "outputPath">
	& Partial<ProcessStatus>;

export function failedPfpdfResult(details: FailureDetails): PfpdfBuildResult {
	const {
		exitCode = null, signal = null, cancelled = false,
		stdout = "", stderr = "", durationMs = 0,
		classification, command, args, error = classification,
	} = details;
	return {
		success: false, exitCode, signal, cancelled, stdout, stderr,
		...("outputPath" in details ? { outputPath: details.outputPath } : {}),
		durationMs, classification, command, args, error,
	};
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
