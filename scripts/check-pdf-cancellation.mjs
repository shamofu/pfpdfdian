import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const tlcSha256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const root = new URL("../", import.meta.url);
const invariants = [
	"NoStartAfterLoss", "NoStartAfterCancel", "CancelIsNotBuild", "OwnsPendingRequest", "OnlyInterruptedRequestsDrop",
];
const actions = ["LoseInstallation", "RecoverSamePath", "PressCancel", "RequestAgain", "PrepareOutputAndStart"];

export function assertTlcCompleted(status, stdout) {
	if (status !== 0) {
		throw new Error(`TLC failed (exit status ${status ?? "unavailable"}).`);
	}
	const finished = /^Model checking completed\. No error has been found\.$/m.test(stdout);
	const exhausted = /^[\d,]+ states generated, [1-9][\d,]* distinct states found, 0 states left on queue\.$/m.test(stdout);
	if (!finished || !exhausted) {
		throw new Error("TLC did not report a completed check of a nonempty state graph.");
	}
	const coverage = new Map();
	for (const [, name, count] of stdout.matchAll(/^<(\w+) line [^>\r\n]+>(?:: [\d,]+:([\d,]+))?$/gm)) {
		coverage.set(name, count);
	}
	for (const rule of invariants) {
		if (!coverage.has(rule)) throw new Error(`TLC skipped invariant ${rule}.`);
	}
	for (const action of actions) {
		if (!Number.parseInt(coverage.get(action), 10)) throw new Error(`TLC never exercised ${action}.`);
	}
}

function checkModel() {
	if (!process.env.TLA2TOOLS) {
		throw new Error("Set TLA2TOOLS to the path to tla2tools.jar from TLA+ Tools 1.7.4.");
	}
	const jar = resolve(process.env.TLA2TOOLS);
	const checksum = createHash("sha256").update(readFileSync(jar)).digest("hex");
	if (checksum !== tlcSha256) {
		throw new Error(`TLA2TOOLS must point to the TLA+ Tools 1.7.4 release JAR. SHA-256 mismatch for ${jar}.`);
	}

	const java = process.env.JAVA ? resolve(process.env.JAVA) : "java";
	const version = spawnSync(java, ["--version"], { encoding: "utf8", timeout: 10_000 });
	if (version.error) {
		throw new Error(`Could not run Java 25 using ${java}. Set JAVA to the Java 25 executable. ${version.error.message}`);
	}
	if (version.status !== 0 || !/^(?:openjdk|java) 25(?:[.+-]\S*)?(?:\s|$)/m.test(version.stdout + "\n" + version.stderr)) {
		throw new Error(`Java 25 is required. Output from ${java} --version:\n${version.stdout}${version.stderr}`);
	}

	const modelDirectory = new URL("formal/", root);
	const spec = "PdfBuildCancellation.tla";
	const config = "PdfBuildCancellation.cfg";
	accessSync(new URL(spec, modelDirectory));
	accessSync(new URL(config, modelDirectory));

	const metadata = mkdtempSync(join(tmpdir(), "pfpdfdian-tlc-"));
	try {
		const result = spawnSync(java, [
			"-Duser.language=en", "-Duser.country=US", "-XX:+UseParallelGC",
			"-cp", jar, "tlc2.TLC", "-workers", "1", "-coverage", "1", "-metadir", metadata,
			"-config", config, spec,
		], { cwd: modelDirectory, encoding: "utf8", timeout: 240_000 });
		const output = result.stdout ?? "";
		process.stdout.write(result.status === 0 ? output.replace(/^[ |]*line \d+, col .*\r?\n/gm, "") : output);
		process.stderr.write(result.stderr ?? "");
		if (result.error) throw result.error;
		assertTlcCompleted(result.status, result.stdout);
	} finally {
		rmSync(metadata, { recursive: true, force: true });
	}
}

export function assertTestsCompleted({ success, numPassedTests, numTotalTests }) {
	if (!success || !(numPassedTests > 0) || numPassedTests !== numTotalTests) {
		throw new Error("The PDF cancellation suite must run and pass without skipped tests.");
	}
}

export function assertDesktopChecks({ checks }) {
	for (const name of ["pfpdf-required", "pending-pdf-cancellation"]) {
		if (checks?.[name]?.passed !== true) throw new Error(`Missing or failed desktop check: ${name}.`);
	}
}

function checkImplementation() {
	const temp = mkdtempSync(join(tmpdir(), "pfpdfdian-vitest-"));
	try {
		const vitest = fileURLToPath(new URL("node_modules/vitest/vitest.mjs", root));
		const report = join(temp, "results.json");
		const result = spawnSync(process.execPath, [
			vitest, "run", "tests/pdf/pdfBuildCancellation.test.ts",
			"--reporter=default", "--reporter=json", `--outputFile.json=${report}`,
		], { cwd: root, stdio: "inherit", timeout: 30_000 });
		if (result.error) throw result.error;
		if (result.status !== 0) throw new Error("PDF cancellation tests failed.");
		assertTestsCompleted(JSON.parse(readFileSync(report, "utf8")));
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
	try {
		const { values } = parseArgs({ options: {
			"tlc-only": { type: "boolean" },
			"desktop-report": { type: "string" },
		} });
		if (values["desktop-report"] !== undefined) {
			if (values["tlc-only"]) throw new Error("Choose either --desktop-report or --tlc-only.");
			assertDesktopChecks(JSON.parse(readFileSync(values["desktop-report"], "utf8")));
		} else {
			checkModel();
			if (!values["tlc-only"]) checkImplementation();
		}
	} catch (error) {
		console.error(error.message);
		process.exitCode = 1;
	}
}
