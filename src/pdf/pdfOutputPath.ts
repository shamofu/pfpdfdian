import { createHash } from "node:crypto";
import * as path from "node:path";
import type { BuildScope, PdfOutputMode } from "../core/types";

export interface ResolvePdfOutputPathOptions {
	inputPath: string;
	scope: BuildScope;
	mode: PdfOutputMode;
	customOutputDir?: string;
	tempDir: string;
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
