import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { buildMinimalPdfBuffer } from "../../scripts/e2e/stub-pfpdf.mjs";

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const stubPath = join(root, "scripts", "e2e", "stub-pfpdf.mjs");

describe("E2E stub pfpdf CLI", () => {
	const tempDirs = [];

	afterEach(async () => {
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("builds a valid 1-page PDF 1.4 buffer with accurate xref offsets", () => {
		const buf = buildMinimalPdfBuffer("pfpdfdian E2E (test)");
		const text = buf.toString("latin1");

		expect(text.startsWith("%PDF-1.4\n")).toBe(true);
		expect(text.trimEnd().endsWith("%%EOF")).toBe(true);

		const startxrefMatch = text.match(/startxref\n(\d+)\n%%EOF/);
		expect(startxrefMatch).not.toBeNull();
		const xrefOffset = Number(startxrefMatch[1]);
		expect(buf.subarray(xrefOffset, xrefOffset + 4).toString("latin1")).toBe(
			"xref",
		);

		const entryMatches = [...text.matchAll(/^(\d{10}) 00000 n $/gm)];
		expect(entryMatches).toHaveLength(5);
		entryMatches.forEach((match, idx) => {
			const objOffset = Number(match[1]);
			const prefix = `${idx + 1} 0 obj`;
			expect(
				buf.subarray(objOffset, objOffset + prefix.length).toString("latin1"),
			).toBe(prefix);
		});
	});

	it("supports --doctor and --input/--output PDF generation via CLI", async () => {
		const workDir = await mkdtemp(join(tmpdir(), "pfpdfdian-stub-cli-"));
		tempDirs.push(workDir);

		const doctorRes = await execFileAsync(process.execPath, [
			stubPath,
			"--doctor",
		]);
		expect(doctorRes.stdout).toContain("pfpdf stub doctor ok");

		const inputMd = join(workDir, "Sample.md");
		const outputPdf = join(workDir, "nested", "Sample.pdf");
		await writeFile(inputMd, "# Hello\n", "utf8");

		const buildRes = await execFileAsync(process.execPath, [
			stubPath,
			"--input",
			inputMd,
			"--output",
			outputPdf,
		]);
		expect(buildRes.stdout).toContain(`Stub pfpdf built: ${outputPdf}`);

		const generated = await readFile(outputPdf);
		expect(generated.subarray(0, 8).toString("latin1")).toBe("%PDF-1.4");
		expect(generated.toString("latin1")).toContain("%%EOF");
	});

	it("exits non-zero when --input does not exist", async () => {
		const workDir = await mkdtemp(join(tmpdir(), "pfpdfdian-stub-cli-err-"));
		tempDirs.push(workDir);

		await expect(
			execFileAsync(process.execPath, [
				stubPath,
				"--input",
				join(workDir, "missing.md"),
				"--output",
				join(workDir, "out.pdf"),
			]),
		).rejects.toMatchObject({ code: 1 });
	});

	it("exits with code 2 when raw input has empty front matter or blank pfpdf keys, and accepts {}", async () => {
		const workDir = await mkdtemp(join(tmpdir(), "pfpdfdian-stub-cli-fm-"));
		tempDirs.push(workDir);

		const emptyFm = join(workDir, "empty.md");
		await writeFile(emptyFm, "---\n---\n# Body\n", "utf8");
		await expect(
			execFileAsync(process.execPath, [
				stubPath,
				"--input",
				emptyFm,
				"--output",
				join(workDir, "empty.pdf"),
			]),
		).rejects.toMatchObject({ code: 2 });

		const blankKey = join(workDir, "blank.md");
		await writeFile(blankKey, '---\ntitle: ""\ntemplate: ""\n---\n# Body\n', "utf8");
		await expect(
			execFileAsync(process.execPath, [
				stubPath,
				"--input",
				blankKey,
				"--output",
				join(workDir, "blank.pdf"),
			]),
		).rejects.toMatchObject({ code: 2 });

		const sanitized = join(workDir, "sanitized.md");
		const outPdf = join(workDir, "sanitized.pdf");
		await writeFile(sanitized, "---\n{}\n---\n# Body\n", "utf8");
		const okRes = await execFileAsync(process.execPath, [
			stubPath,
			"--input",
			sanitized,
			"--output",
			outPdf,
		]);
		expect(okRes.stdout).toContain(`Stub pfpdf built: ${outPdf}`);
	});
});
