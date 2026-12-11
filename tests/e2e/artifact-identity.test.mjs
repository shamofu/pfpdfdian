import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	hashRuntimeFiles,
	runtimeFiles,
	verifyRuntimeFiles,
} from "../../scripts/e2e/artifact-identity.mjs";

describe("E2E artifact identity verification", () => {
	const tempDirs = [];

	afterEach(async () => {
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("accepts identical runtime files and rejects tampering or missing files", async () => {
		const root = await mkdtemp(join(tmpdir(), "pfpdfdian-artifact-identity-"));
		tempDirs.push(root);

		const candidate = join(root, "candidate");
		const installed = join(root, "installed");
		await mkdir(candidate);
		await mkdir(installed);

		const files = {
			"main.js": "module.exports = {};",
			"manifest.json": '{"id":"pfpdfdian","version":"0.1.0"}',
			"styles.css": ".pfpdfdian-preview-container {}",
		};

		expect(runtimeFiles).toEqual(["main.js", "manifest.json", "styles.css"]);

		for (const [file, content] of Object.entries(files)) {
			await writeFile(join(candidate, file), content);
			await writeFile(join(installed, file), content);
		}

		const expected = await hashRuntimeFiles(candidate);
		expect(await verifyRuntimeFiles(expected, installed)).toEqual(expected);

		for (const [file, content] of Object.entries(files)) {
			await writeFile(join(installed, file), `${content}\ntampered`);
			await expect(verifyRuntimeFiles(expected, installed)).rejects.toThrow(
				/differ from the tested candidate/,
			);
			await writeFile(join(installed, file), content);
		}

		await rm(join(installed, "main.js"));
		await expect(verifyRuntimeFiles(expected, installed)).rejects.toMatchObject({
			code: "ENOENT",
		});
	});
});
