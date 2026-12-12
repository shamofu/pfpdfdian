import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { onTestFinished } from "vitest";

export function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pfpdfdian-sanitizer-"));
	onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
	return dir;
}
