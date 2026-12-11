import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const distDirectory = fileURLToPath(
	new URL("../../dist/", import.meta.url),
);
export const runtimeFiles = ["main.js", "manifest.json", "styles.css"];

export async function hashFile(filePath) {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(filePath)) {
		hash.update(chunk);
	}
	return hash.digest("hex");
}

export async function hashRuntimeFiles(directory) {
	return Object.fromEntries(
		await Promise.all(
			runtimeFiles.map(async (file) => [
				file,
				createHash("sha256")
					.update(await readFile(join(directory, file)))
					.digest("hex"),
			]),
		),
	);
}

export async function verifyRuntimeFiles(expected, directory) {
	const actual = await hashRuntimeFiles(directory);
	assert.deepEqual(
		actual,
		expected,
		"Production files differ from the tested candidate.",
	);
	return actual;
}
