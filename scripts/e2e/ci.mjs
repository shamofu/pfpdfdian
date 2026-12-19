import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createApplication } from "./application.mjs";
import { distDirectory } from "./artifact-identity.mjs";
import { checkBrowserPicker, checkSavedBrowser } from "./browser-picker.mjs";
import { checkBuildLog, checkPendingCancellation } from "./build-log.mjs";
import { checkChapterLifecycle } from "./chapter-lifecycle.mjs";
import { checkPfnCoverPaint } from "./cover-paint.mjs";
import { checkPreviewOnlyAssistance, checkSuggestionKeys } from "./editor-assistance.mjs";
import { checkFolderDocument } from "./folder-document.mjs";
import { checkFrontMatterPresets } from "./frontmatter-presets.mjs";
import { checkDisabledScripts, checkIncrementalEdit, checkLiveMultipageZoom, checkLivePreview, checkPaginatedEditorSync } from "./live-preview.mjs";
import { checkPdfBuildAndViewer, checkPdfBuildEmptyFrontmatter } from "./pdf-viewer.mjs";
import { installStubPfpdf } from "./pfpdf-fixture.mjs";
import { checkPfpdfRequired } from "./pfpdf-required.mjs";
import { checkOfflinePdf, checkTemplateNetwork, installedBrowserPath, startOfflineProxy } from "./policy-checks.mjs";
import { observePreviewInput } from "./preview-checkbox.mjs";
import { selectZoom } from "./preview-layout.mjs";
import { createResults, prepareResultsDirectory } from "./results.mjs";
import { prepareProbe } from "./run.mjs";
import { checkCleanLoad, checkJapaneseInterface, checkSearchableSettings } from "./settings.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export async function runCiE2e(printReference, benchmarkBundle) {
	const resultsDir = join(root, ".test-runtime", benchmarkBundle ? "pagination-benchmark-results" : printReference ? "print-geometry-results" : "results");
	if (!["win32", "linux"].includes(process.platform) || process.arch !== "x64") {
		throw new Error("The Obsidian E2E runner requires Windows x64 or Linux x64.");
	}

	await prepareResultsDirectory(resultsDir);

	const runtime = join(root, ".test-runtime", "runs", randomUUID());
	const cacheRoot = join(runtime, "browser-cache");
	const browserCache = join(cacheRoot, "vivliostyle", "browsers");
	const results = createResults(resultsDir);
	const { recordCheck, pageErrors } = results;

	let application;
	let stdout;
	let stderr;
	let offlineProxy;

	try {
		const environment = await prepareProbe({ runtime, cleanInstall: true, bundleDirectory: benchmarkBundle });
		offlineProxy = await startOfflineProxy();
		stdout = createWriteStream(join(resultsDir, "obsidian-stdout.log"));
		stderr = createWriteStream(join(resultsDir, "obsidian-stderr.log"));
		application = createApplication({ environment, cacheRoot, offlineProxy, stdout, stderr, results });
		await application.start();
		let page = application.page;
		if (benchmarkBundle) {
			const { benchmarkPagination } = await import("./pagination-benchmark.mjs");
			await benchmarkPagination(page, runtime, resultsDir, environment.installedHashes["main.js"],
				resolve(benchmarkBundle) === resolve(distDirectory));
			assert.deepEqual(pageErrors, [], "Uncaught renderer exceptions");
			return;
		}
		if (printReference) {
			const { verifyPrintGeometry } = await import("./print-geometry.mjs");
			await verifyPrintGeometry(page, resolve(printReference), resultsDir, {
				obsidian: application.obsidian,
				browser: application.browser.version(),
				pluginSha256: environment.installedHashes["main.js"],
			});
			assert.deepEqual(pageErrors, [], "Uncaught renderer exceptions");
			return;
		}

		const distManifest = JSON.parse(
			await readFile(join(distDirectory, "manifest.json"), "utf8"),
		);

		await recordCheck("plugin-clean-load", () => checkCleanLoad(page, distManifest, resultsDir));
		await observePreviewInput(page);
		const stub = await installStubPfpdf(join(runtime, "stub pfpdf"));
		await recordCheck("searchable-plugin-settings", () => checkSearchableSettings(page, stub));
		await recordCheck("pfpdf-required", () => checkPfpdfRequired(page, runtime, resultsDir));

		let initialBootId = "";
		await recordCheck("live-preview-render-and-sandbox", async () => {
			const { initialBootId: bootId, detail } = await checkLivePreview(page, root, resultsDir);
			initialBootId = bootId;
			return detail;
		});

		await recordCheck("front-matter-presets", () => checkFrontMatterPresets(page));

		await recordCheck("live-preview-incremental-edit", () => checkIncrementalEdit(page, initialBootId));
		await recordCheck("live-multipage-zoom", () => checkLiveMultipageZoom(page, resultsDir, initialBootId));
		await recordCheck("editor-tab-accepts-highlighted-suggestion", () => checkSuggestionKeys(page));
		await recordCheck("disabled-document-scripts", () => checkDisabledScripts(page, resultsDir));
		await recordCheck("paginated-editor-preview-sync", () => checkPaginatedEditorSync(page));
		await recordCheck("offline-template-resources", () => checkTemplateNetwork(page, runtime));

		await recordCheck("pdf-build-and-embedded-viewer", () => checkPdfBuildAndViewer(page, stub, resultsDir));

		await recordCheck("pdf-build-empty-frontmatter", () => checkPdfBuildEmptyFrontmatter(page, runtime));

		await recordCheck("preview-only-editing-assistance", () => checkPreviewOnlyAssistance(page));

		await recordCheck("pfn-cover-paint", () => checkPfnCoverPaint(page, join(resultsDir, "pfn-cover.png"), selectZoom));
		await recordCheck("persistent-folder-document", () => checkFolderDocument(page, root, installedBrowserPath(), selectZoom, resultsDir));
		await recordCheck("chapter-lifecycle", () => checkChapterLifecycle(page, root, resultsDir));

		let selectedBrowser = installedBrowserPath();
		await recordCheck("installed-browser-picker", async () => {
			const choice = await checkBrowserPicker(page, root, selectedBrowser);
			selectedBrowser = choice.saved;
			return choice.detail;
		});
		await recordCheck("browser-setting-after-restart", async () => {
			await application.restart();
			page = application.page;
			await checkSavedBrowser(page, selectedBrowser);
			return "The saved executable reappeared in Settings after a full Obsidian process restart in the same isolated profile.";
		});
		await recordCheck("offline-pdf-build-and-export", () => checkOfflinePdf(page, selectedBrowser, browserCache));
		await recordCheck("pending-pdf-cancellation", () => checkPendingCancellation(page, stub, runtime, selectedBrowser));
		await recordCheck("live-cli-log", () => checkBuildLog(page, stub, runtime, selectedBrowser));
		await recordCheck("japanese-plugin-interface", () => checkJapaneseInterface(page, browserCache, root, resultsDir, selectedBrowser, stub));

		await recordCheck("runtime-health-and-artifact-identity", () => results.checkArtifactIdentity(environment, application.obsidian));
		await results.writeReport(distManifest.version, application.obsidian);

		console.log("All minimal pfpdfdian Obsidian E2E checks passed.");
	} catch (error) {
		await results.captureFailure(application?.page);
		throw error;
	} finally {
		await application?.stop();
		offlineProxy?.close();
		stdout?.end();
		stderr?.end();
		await results.writeRendererLog();
	}
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
	await runCiE2e(process.argv[2] === "--print-geometry" ? process.argv[3] : undefined,
		process.argv[2] === "--pagination-benchmark" ? resolve(process.argv[3] ?? distDirectory) : undefined).catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}
