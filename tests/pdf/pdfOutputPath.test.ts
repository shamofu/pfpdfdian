import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { resolvePdfOutputPath } from "../../src/pdf/pdfOutputPath";

describe("resolvePdfOutputPath", () => {
	const tempDir = path.join(os.tmpdir(), "pfpdfdian-test-tmp");

	it("resolves deterministic temp paths under <tempDir>/pfpdfdian/<hash>.pdf", () => {
		const inputPath = path.join("C:", "Vault", "日本語 フォルダ", "note 1.md");
		const out1 = resolvePdfOutputPath({
			inputPath,
			scope: "file",
			mode: "temp",
			tempDir,
		});
		const out2 = resolvePdfOutputPath({
			inputPath,
			scope: "file",
			mode: "temp",
			tempDir,
		});
		const outFolder = resolvePdfOutputPath({
			inputPath,
			scope: "folder",
			mode: "temp",
			tempDir,
		});

		expect(out1).toBe(out2);
		expect(path.dirname(out1)).toBe(path.join(tempDir, "pfpdfdian"));
		expect(path.extname(out1)).toBe(".pdf");
		expect(outFolder).not.toBe(out1);
	});

	it("resolves alongside path for single file scope (preserving spaces, dots, and Japanese)", () => {
		const inputPath = path.join(
			"C:",
			"Vault",
			"論文 2026",
			"v1.2.最終 レポート.md",
		);
		const out = resolvePdfOutputPath({
			inputPath,
			scope: "file",
			mode: "alongside",
			tempDir,
		});

		expect(out).toBe(
			path.join("C:", "Vault", "論文 2026", "v1.2.最終 レポート.pdf"),
		);
	});

	it("resolves alongside path for folder scope as <dir>/<folderName>.pdf", () => {
		const folderPath = path.join("C:", "Vault", "プロジェクト 資料");
		const out = resolvePdfOutputPath({
			inputPath: folderPath,
			scope: "folder",
			mode: "alongside",
			tempDir,
		});

		expect(out).toBe(path.join(folderPath, "プロジェクト 資料.pdf"));

		const outTrailing = resolvePdfOutputPath({
			inputPath: `${folderPath}${path.sep}`,
			scope: "folder",
			mode: "alongside",
			tempDir,
		});
		expect(outTrailing).toBe(path.join(folderPath, "プロジェクト 資料.pdf"));
	});

	it("resolves custom output directory for both file and folder scopes", () => {
		const customOutputDir = path.join("C:", "Exports", "PDF 出力");

		const fileOut = resolvePdfOutputPath({
			inputPath: path.join("C:", "Vault", "notes", "仕様書.md"),
			scope: "file",
			mode: "custom",
			customOutputDir,
			tempDir,
		});
		expect(fileOut).toBe(path.join(customOutputDir, "仕様書.pdf"));

		const folderOut = resolvePdfOutputPath({
			inputPath: path.join("C:", "Vault", "書籍 プロジェクト"),
			scope: "folder",
			mode: "custom",
			customOutputDir,
			tempDir,
		});
		expect(folderOut).toBe(path.join(customOutputDir, "書籍 プロジェクト.pdf"));
	});
});
