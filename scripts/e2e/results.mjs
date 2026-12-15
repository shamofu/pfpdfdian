import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { distDirectory, verifyRuntimeFiles } from "./artifact-identity.mjs";

export async function prepareResultsDirectory(resultsDir) {
	await mkdir(resultsDir, { recursive: true });
	for (const name of [
		"report.json",
		"print-geometry.json",
		"artifact-identity.json",
		"runtime-version.json",
		"renderer.log",
		"obsidian-stdout.log",
		"obsidian-stderr.log",
		"ready.png",
		"live-preview.png",
		"pfn-cover.png",
		"pdf-viewer.png",
		"live-pages.png",
		"live-pages-wide-dark.png",
		"pdf-pages.png",
		"failure.png",
		"checkbox-failure.json",
		"checkbox-failure.png",
		"japanese-browser-picker.json",
		"japanese-browser-picker.png",
	]) {
		await rm(join(resultsDir, name), { force: true });
	}
}

export function createResults(resultsDir) {
	const rendererLog = [];
	const pageErrors = [];
	const checks = {};

	async function recordCheck(name, fn) {
		console.log(`Obsidian E2E: ${name}`);
		const detail = await fn();
		checks[name] = {
			passed: true,
			detail: detail ?? "Passed",
			observedAt: new Date().toISOString(),
		};
	}

	function observeRenderer(page) {
		page.on("console", (message) =>
			rendererLog.push(
				`${new Date().toISOString()} ${message.type()} ${message.text()}`,
			),
		);
		page.on("pageerror", (error) => {
			const stack = error.stack || error.message || String(error);
			pageErrors.push(stack);
			rendererLog.push(`${new Date().toISOString()} pageerror ${stack}`);
		});
	}

	function writeRuntimeVersion(obsidian) {
		return writeFile(join(resultsDir, "runtime-version.json"), JSON.stringify(obsidian, null, 2));
	}

	async function checkArtifactIdentity(environment, obsidian) {
		assert.equal(
			pageErrors.length,
			0,
			`Uncaught pageerror(s) during E2E:\n${pageErrors.join("\n")}`,
		);
		const afterInstalled = await verifyRuntimeFiles(
			environment.candidateHashes,
			environment.plugin,
		);
		await verifyRuntimeFiles(environment.candidateHashes, distDirectory);

		await writeFile(
			join(resultsDir, "artifact-identity.json"),
			JSON.stringify(
				{
					candidate: environment.candidateHashes,
					installed: environment.installedHashes,
					afterE2e: afterInstalled,
					runtime: environment.runtimeIdentity,
					obsidian,
				},
				null,
				2,
			),
		);
		return "Zero pageerror events and SHA-256 matched across dist/, installed plugin, and post-E2E.";
	}

	async function writeReport(version, obsidian) {
		await writeFile(
			join(resultsDir, "report.json"),
			JSON.stringify(
				{
					schemaVersion: 1,
					plugin: "pfpdfdian",
					version,
					obsidian,
					platform: process.platform,
					arch: process.arch,
					checks,
					pageErrors,
					completedAt: new Date().toISOString(),
				},
				null,
				2,
			),
		);
	}

	async function captureFailure(page) {
		await page
			?.screenshot({ path: join(resultsDir, "failure.png"), timeout: 5_000 })
			.catch(() => {});
	}

	async function writeRendererLog() {
		await writeFile(
			join(resultsDir, "renderer.log"),
			`${rendererLog.join("\n")}\n`,
		).catch(() => {});
	}

	return {
		pageErrors,
		recordCheck,
		observeRenderer,
		writeRuntimeVersion,
		checkArtifactIdentity,
		writeReport,
		captureFailure,
		writeRendererLog,
	};
}
