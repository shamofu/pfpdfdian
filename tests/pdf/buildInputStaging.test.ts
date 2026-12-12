import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { preparePfpdfBuildInput } from "../../src/pdf/buildInputStaging";
import { makeTempDir } from "./tempDirectory";

describe("buildInputSanitizer — front matter detection and rewriting", () => {
	it("uses fast path (no temp staging) when no sanitization is needed", async () => {
		const workDir = makeTempDir();
		const mdPath = path.join(workDir, "clean.md");
		fs.writeFileSync(
			mdPath,
			"---\ntitle: Clean\ntemplate: default\n---\n# Clean\n",
			"utf8",
		);

		const prepared = await preparePfpdfBuildInput({
			inputPath: mdPath,
			scope: "file",
		});
		try {
			expect(prepared.staged).toBe(false);
			expect(prepared.effectiveInputPath).toBe(mdPath);
		} finally {
			await prepared.cleanup();
		}
	});
});
