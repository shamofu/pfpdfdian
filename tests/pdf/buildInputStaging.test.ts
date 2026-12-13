import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { preparePfpdfBuildInput } from "../../src/pdf/buildInputStaging";
import { makeTempDir } from "./tempDirectory";

describe("PDF build staging", () => {
	it("uses fast path (no temp staging) when no sanitization is needed", async () => {
		const workDir = makeTempDir();
		const mdPath = path.join(workDir, "clean.md");
		const content = "---\ntitle: Clean\ntemplate: default\n---\n# Clean\n";

		const prepared = await preparePfpdfBuildInput({
			inputPath: mdPath,
			scope: "file",
			sources: [{ path: "clean.md", content }],
		});
		try {
			expect(prepared.staged).toBe(false);
			expect(prepared.effectiveInputPath).toBe(mdPath);
			expect(prepared.frontMatter?.fields).toMatchObject({ title: "Clean", template: "default" });
		} finally {
			await prepared.cleanup();
		}
	});

	it("passes the original path to the CLI without a template snapshot when the source is unavailable", async () => {
		const inputPath = path.join(makeTempDir(), "missing.md");
		const prepared = await preparePfpdfBuildInput({ inputPath, scope: "file", sources: [] });
		expect(prepared.effectiveInputPath).toBe(inputPath);
		expect(prepared.frontMatter).toBeUndefined();
		expect(prepared.staged).toBe(false);
		await prepared.cleanup();
	});

	it("uses the sanitized text for the staged copy and the template snapshot", async () => {
		const folder = makeTempDir();
		const inputPath = path.join(folder, "原稿.md");
		fs.writeFileSync(inputPath, "disk");
		const content = '---\ntemplate: ""\npage_size: A5\nlogo: ./logo.png\n---\n# New';
		const prepared = await preparePfpdfBuildInput({ inputPath, scope: "file", sources: [{ path: "原稿.md", content }] });
		try {
			expect(prepared.staged).toBe(true);
			expect(prepared.frontMatter?.data).toEqual({ page_size: "A5", logo: path.join(folder, "logo.png") });
			expect(fs.readFileSync(prepared.effectiveInputPath, "utf8")).toContain("# New");
			expect(fs.readFileSync(inputPath, "utf8")).toBe("disk");
		} finally {
			await prepared.cleanup();
		}
		expect(fs.existsSync(prepared.effectiveInputPath)).toBe(false);
	});
});
