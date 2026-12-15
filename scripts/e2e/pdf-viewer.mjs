import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { installedBrowserPath } from "./policy-checks.mjs";
import { assertDrawerBodyClearOfStatusBar, checkPageLayout, selectZoom } from "./preview-layout.mjs";

export async function checkPdfBuildAndViewer(page, stubCommand, resultsDir) {
	const persistedCommand = await page.evaluate(async ({ cmd, browserPath }) => {
		const plugin = globalThis.app.plugins.plugins.pfpdfdian;
		plugin.settings.pfpdfCommand = cmd;
		plugin.settings.browserPath = browserPath;
		await plugin.saveSettings();
		plugin.notifySettingsChanged();
		const saved = await plugin.loadData();
		return saved?.pfpdfCommand ?? null;
	}, { cmd: stubCommand, browserPath: installedBrowserPath() });
	assert.equal(persistedCommand, stubCommand);

	const previewRoot = page.locator(".pfpdfdian-preview-container").first();
	await previewRoot.frameLocator("iframe.pfpdf-live-iframe")
		.locator('.pfpdf-content [data-source-file="Sample.md"]').first().waitFor({ state: "attached" });
	await page.evaluate(() => {
		globalThis.app.commands.executeCommandById("pfpdfdian:export-pdf");
	});
	const rendererNotice = page.locator(".modal").filter({ hasText: "Before your first PDF" });
	await rendererNotice.getByText(/operating-system permissions/i).waitFor();
	await rendererNotice.getByRole("button", { name: "Export PDF" }).waitFor();
	await rendererNotice.getByRole("button", { name: "Cancel" }).click();
	assert.equal(await page.evaluate(() => {
		const plugin = globalThis.app.plugins.plugins.pfpdfdian;
		return plugin.settings.hasSeenPdfRendererNotice || plugin.isPdfBuilding();
	}), false);
	await previewRoot.getByRole("button", { name: "Build PDF", exact: true }).click();
	await rendererNotice.getByRole("button", { name: "Build PDF" }).click();
	await page.waitForFunction(async () =>
		(await globalThis.app.plugins.plugins.pfpdfdian.loadData()).hasSeenPdfRendererNotice === true);

	const pdfPane = previewRoot.locator(".pfpdfdian-pdf-pane");
	await pdfPane.waitFor({ state: "visible" });

	const canvasLocator = pdfPane.locator(
		'.pfpdfdian-pdf-page-wrapper[data-page-number="1"] canvas.pfpdfdian-pdf-canvas',
	);
	await canvasLocator.waitFor({ state: "visible" });

	const canvasInfo = await canvasLocator.evaluate((canvas) => ({
		width: canvas.width,
		height: canvas.height,
	}));
	assert.ok(
		canvasInfo.width > 0 && canvasInfo.height > 0,
		`Expected rendered PDF canvas dimensions > 0, got ${canvasInfo.width}x${canvasInfo.height}.`,
	);

	const fitGeometry = await pdfPane.evaluate((pane) => {
		const viewport = pane.querySelector(".pfpdfdian-pdf-viewport");
		const canvas = pane.querySelector("canvas.pfpdfdian-pdf-canvas");
		if (!viewport || !canvas) return null;
		const vRect = viewport.getBoundingClientRect();
		const cRect = canvas.getBoundingClientRect();
		return {
			viewportClientWidth: viewport.clientWidth,
			viewportLeft: vRect.left,
			canvasCssWidth: cRect.width,
			canvasLeft: cRect.left,
		};
	});
	assert.ok(fitGeometry, "Expected PDF viewport and canvas geometry.");
	assert.ok(
		fitGeometry.canvasCssWidth <= fitGeometry.viewportClientWidth + 1,
		`Initial Fit Width canvas (${fitGeometry.canvasCssWidth}px) exceeded viewport width (${fitGeometry.viewportClientWidth}px).`,
	);
	assert.ok(
		fitGeometry.canvasLeft >= fitGeometry.viewportLeft - 1,
		`Initial Fit Width canvas left edge (${fitGeometry.canvasLeft}) clipped past viewport left (${fitGeometry.viewportLeft}).`,
	);

	// Zoom to 200% (wider than viewport) and confirm align-items: safe center keeps left edge unclipped at scrollLeft=0
	await selectZoom(previewRoot, 200);
	await page.waitForFunction(() => {
		const viewport = document.querySelector(".pfpdfdian-pdf-viewport");
		const canvas = document.querySelector("canvas.pfpdfdian-pdf-canvas");
		if (!viewport || !canvas) return false;
		return canvas.getBoundingClientRect().width > viewport.clientWidth;
	});
	const zoomedGeometry = await pdfPane.evaluate((pane) => {
		const viewport = pane.querySelector(".pfpdfdian-pdf-viewport");
		const canvas = pane.querySelector("canvas.pfpdfdian-pdf-canvas");
		if (!viewport || !canvas) return null;
		viewport.scrollLeft = 0;
		const vRect = viewport.getBoundingClientRect();
		const cRect = canvas.getBoundingClientRect();
		return {
			scrollLeft: viewport.scrollLeft,
			viewportLeft: vRect.left,
			canvasLeft: cRect.left,
			canvasCssWidth: cRect.width,
			viewportClientWidth: viewport.clientWidth,
		};
	});
	assert.ok(zoomedGeometry, "Expected zoomed PDF geometry.");
	assert.ok(
		zoomedGeometry.canvasLeft >= zoomedGeometry.viewportLeft - 1,
		`Zoomed PDF left edge (${zoomedGeometry.canvasLeft}) clipped into unscrollable space left of viewport (${zoomedGeometry.viewportLeft}).`,
	);

	await selectZoom(previewRoot, "fit-width");
	await page.waitForFunction(() => {
		const viewport = document.querySelector(".pfpdfdian-pdf-viewport");
		const canvas = document.querySelector("canvas.pfpdfdian-pdf-canvas");
		if (!viewport || !canvas) return false;
		return canvas.getBoundingClientRect().width <= viewport.clientWidth + 1;
	});

	await checkPageLayout(previewRoot, pdfPane.locator(".pfpdfdian-pdf-page-wrapper"),
		pdfPane.locator(".pfpdfdian-pdf-viewport"),
		() => page.screenshot({ path: join(resultsDir, "pdf-pages.png") }));
	await previewRoot.getByRole("button", { name: "Preview options" }).click();
	await previewRoot.getByRole("button", { name: "Build Log", exact: true }).click();
	await previewRoot
		.locator(".pfpdfdian-build-log", { hasText: "Stub pfpdf built:" })
		.waitFor({ state: "visible" });

	await assertDrawerBodyClearOfStatusBar(
		previewRoot,
		"pdf-viewer expanded Build Log drawer",
	);

	// Edit source after PDF build and verify PDF Outdated banner appears without auto-building
	await page.evaluate(() => {
		const leaf = globalThis.__pfpdfE2eMdLeaf;
		const editor = leaf.view.editor;
		const lastLine = editor.lastLine();
		const lastCh = editor.getLine(lastLine).length;
		editor.replaceRange("\n\nTrigger outdated banner.\n", {
			line: lastLine,
			ch: lastCh,
		});
	});

	await pdfPane
		.locator(".pfpdfdian-pdf-outdated-banner.is-visible")
		.waitFor({ state: "visible" });

	await page.screenshot({ path: join(resultsDir, "pdf-viewer.png") });
	await checkVaultPdfRebuild(page);
	return `Rendered a ${canvasInfo.width}x${canvasInfo.height} canvas, verified the build log and outdated banner, then reloaded a newly exported and overwritten vault PDF.`;
}

async function checkVaultPdfRebuild(page) {
	const first = await page.evaluate(async () => {
		const { vault, workspace } = globalThis.app;
		const view = workspace.getLeavesOfType("pfpdfdian-preview")[0].view;
		await view.triggerManualPdfBuild(true);
		return {
			expected: vault.adapter.getFullPath("Sample.pdf"),
			path: view.pdfViewer.getCurrentPdfPath(),
			pages: view.pdfViewer.getPageCount(),
		};
	});
	assert.equal(resolve(first.path), resolve(first.expected));
	assert.ok(first.pages > 0);
	await page.waitForFunction(() => Boolean(globalThis.app.vault.getFileByPath("Sample.pdf")));

	const next = await page.evaluate(async () => {
		const view = globalThis.app.workspace.getLeavesOfType("pfpdfdian-preview")[0].view;
		const editor = globalThis.__pfpdfE2eMdLeaf.view.editor;
		const original = editor.getValue();
		try {
			// The stub counts each horizontal rule as a page break.
			editor.setValue(original + "\n___\n");
			await view.triggerManualPdfBuild(true);
			return { path: view.pdfViewer.getCurrentPdfPath(), pages: view.pdfViewer.getPageCount() };
		} finally {
			editor.setValue(original);
		}
	});
	assert.equal(next.path, first.path);
	assert.equal(next.pages, first.pages + 1);
	// Export notices overlap the next preview screenshot until Obsidian dismisses them.
	await page.locator(".notice").filter({ hasText: "Exported PDF:" }).first().waitFor({ state: "detached" });
}

export async function checkPdfBuildEmptyFrontmatter(page, runtime) {
	const cases = [
		{
			name: "EmptyFrontMatter.md",
			exportPermanent: false,
			content: "---\n---\n\n# Empty Front Matter Body\n",
		},
		{
			name: "BlankStringProps.md",
			exportPermanent: true,
			content: '---\ntitle: ""\ntemplate: ""\npage_size: ""\n---\n\n# Blank String Props\n',
		},
	];

	for (const testCase of cases) {
		const result = await page.evaluate(async ({ name, content, exportPermanent }) => {
			const app = globalThis.app;
			const plugin = app.plugins.plugins.pfpdfdian;
			const existing = app.vault.getAbstractFileByPath(name);
			if (existing) {
				await app.vault.delete(existing);
			}
			const created = await app.vault.create(name, content);
			const { pdfOutputMode, customOutputDir } = plugin.settings;
			let buildResult;
			try {
				plugin.settings.pdfOutputMode = "custom";
				plugin.settings.customOutputDir = "../custom-pdfs";
				buildResult = await plugin.buildPdfOnDemand({ targetFile: created, exportPermanent });
			} finally {
				Object.assign(plugin.settings, { pdfOutputMode, customOutputDir });
			}
			const afterContent = await app.vault.read(created);
			return {
				success: buildResult?.success ?? false,
				exitCode: buildResult?.exitCode ?? null,
				classification: buildResult?.classification ?? null,
				stderr: buildResult?.stderr ?? "",
				output: buildResult?.outputPath,
				afterContent,
			};
		}, testCase);

		assert.equal(
			result.success,
			true,
			`Expected PDF build to succeed for ${testCase.name}, got exitCode=${result.exitCode}, classification=${result.classification}, stderr=${result.stderr}`,
		);
		assert.equal(
			result.afterContent,
			testCase.content,
			`Expected original Vault file ${testCase.name} to remain unmodified after sanitized PDF build.`,
		);
		const outside = join(runtime, "custom-pdfs", testCase.name.replace(/\.md$/, ".pdf"));
		assert.equal(resolve(result.output), outside);
		assert.equal((await readFile(outside)).toString("ascii", 0, 5), "%PDF-");
	}

	return "Build and Export wrote the PDFs to the chosen vault-relative external directory and preserved both original notes.";
}
