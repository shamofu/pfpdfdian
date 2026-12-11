import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runStubCli } from "../../../scripts/e2e/stub-pfpdf.mjs";

const args = process.argv.slice(2);
const mode = args[args.indexOf("--fixture-mode") + 1];
const directory = args[args.indexOf("--fixture-directory") + 1];

// The desktop test releases each stage after it has observed the previous one.
// A bounded wait also terminates an orphaned fixture when the test fails.
async function waitForFile(name) {
	const file = join(directory, name);
	const deadline = Date.now() + 45_000;
	while (!existsSync(file)) {
		if (Date.now() >= deadline) throw new Error("Timed out waiting for " + name);
		await delay(25);
	}
}

process.stdout.write(Array.from({ length: 100 }, (_, i) => `${mode} output ${i + 1}\n`).join(""));
process.stderr.write("組版の途中経過\n");
await waitForFile("continue");
process.stdout.write(mode + " next page\n");
await waitForFile("finish");
if (mode === "failure") {
	process.stderr.write("fixture rendering failed\n");
	process.exitCode = 2;
} else {
	process.exitCode = runStubCli(args);
}
