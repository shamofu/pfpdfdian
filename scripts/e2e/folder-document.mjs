import assert from "node:assert/strict";
import { join } from "node:path";

async function activateChapter(page, path) {
	await page.evaluate(path => {
		const { workspace } = globalThis.app;
		const leaf = workspace.getLeavesOfType("markdown").find(item => item.view.file?.path === path);
		workspace.setActiveLeaf(leaf, { focus: true });
	}, path);
	await page.waitForFunction(path => globalThis.app.workspace.getLeavesOfType("pfpdfdian-preview")[0].view.getBoundFile()?.path === path, path);
}

export async function checkFolderDocument(page, root, browserPath, selectZoom) {
	const folder = "Shared report";
	const templates = "Shared report theme";
	const files = ["A.md", "B.md", "C.md"].map(name => folder + "/" + name);
	const imagePath = folder + "/diagram.svg";
	const diagram = width => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="10"><rect width="100%" height="10" fill="navy"/></svg>`;
	const command = `"${process.execPath}" "${join(root, "node_modules/@pfnet-research/pfpdf/dist/launcher.js")}"`;
	await page.evaluate(async ({ folder, templates, files, command, browserPath, imagePath, image }) => {
		const { vault, workspace, plugins } = globalThis.app;
		const plugin = plugins.plugins.pfpdfdian;
		Object.assign(plugin.settings, { pfpdfCommand: command, browserPath, extraArgs: "", customTemplatePath: "",
			defaultBuildScope: "file", pdfOutputMode: "temp", enableSyncScroll: false });
		await plugin.saveSettings();
		await vault.createFolder(folder);
		await vault.createFolder(templates);
		await vault.create(templates + "/template.html",
			'<!doctype html><html><head><title></title></head><body><header data-pfpdf-slot="cover">' +
			'<p>FolderThemeCover</p><img id="folder-brand" src="brand.svg"><img id="note-logo" data-pfpdf-slot="logo" src="brand.svg"><h1 data-pfpdf-slot="title"></h1></header>' +
			'<main data-pfpdf-slot="content"></main></body></html>');
		await vault.create(templates + "/style.css", 'header { break-after: page; } img { width: 20px; }');
		await vault.create(templates + "/vivliostyle.css", "@page { margin: 16mm; }");
		await vault.create(templates + "/brand.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="12"><rect width="20" height="12" fill="teal"/></svg>');
		await vault.create(folder + "/brand.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="37" height="11"><rect width="37" height="11" fill="purple"/></svg>');
		await vault.create(imagePath, image);
		const chapters = [
			'---\ntitle: Shared report\nlogo: brand.svg\ntoc: false\n---\n\n# Alpha\n\nChapterAlphaToken\n\n<input id="shared-input" value="initial">\n',
			'# Beta\n\nChapterBetaToken\n',
			'# Gamma\n\nChapterGammaToken\n\n![Folder diagram](diagram.svg)\n',
		];
		const existingPreview = workspace.getLeavesOfType("pfpdfdian-preview")[0];
		const sourceGroup = workspace.getLeavesOfType("markdown").find(leaf => leaf.parent !== existingPreview?.parent);
		workspace.setActiveLeaf(sourceGroup, { focus: true });
		for (const [i, name] of files.entries()) {
			const file = await vault.create(name, chapters[i]);
			await workspace.getLeaf("tab").openFile(file, { state: { mode: "source", source: true } });
		}
		const first = workspace.getLeavesOfType("markdown").find(leaf => leaf.view.file?.path === files[0]);
		workspace.setActiveLeaf(first, { focus: true });
		globalThis.app.commands.executeCommandById("pfpdfdian:open-preview");
	}, { folder, templates, files, command, browserPath, imagePath, image: diagram(24) });

	const preview = page.locator(".pfpdfdian-preview-container").first();
	const frame = preview.frameLocator("iframe.pfpdf-live-iframe");
	const template = preview.getByRole("combobox", { name: "Template", exact: true });
	const target = preview.locator(".pfpdfdian-status-target");
	await target.filter({ hasText: "File · " + files[0] }).waitFor();
	await template.selectOption("book");
	await preview.getByRole("button", { name: "Create folder document", exact: true }).click();
	await target.filter({ hasText: "Folder · " + folder }).waitFor();
	await frame.getByText("ChapterGammaToken", { exact: true }).waitFor({ state: "attached" });
	assert.equal(await template.inputValue(), "");
	await selectZoom(preview, 85);
	const input = frame.locator("#shared-input");
	const initialScroll = await input.evaluate(async element => {
		await document.fonts.ready;
		element.value = "retained input";
		window.__folderInput = element;
		scrollTo(0, 48);
		await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
		return scrollY;
	});
	assert.ok(initialScroll > 0, "The folder fixture must have a scrollable preview");
	await page.evaluate(() => {
		const view = globalThis.app.workspace.getLeavesOfType("pfpdfdian-preview")[0].view;
		const counts = { collections: 0, updates: 0, reloads: 0 };
		globalThis.__folderCounts = counts;
		const renderer = view.renderer;
		const collect = renderer.collectSourceInputs.bind(renderer);
		renderer.collectSourceInputs = (...args) => { counts.collections++; return collect(...args); };
		const update = view.liveHost.update.bind(view.liveHost);
		view.liveHost.update = (...args) => { counts.updates++; return update(...args); };
		view.liveHost.getIframe().addEventListener("load", () => { counts.reloads++; });
	});
	for (const file of [files[1], files[2], files[0], files[1]]) {
		await activateChapter(page, file);
	}
	const switches = await page.evaluate(() => ({ ...globalThis.__folderCounts }));
	assert.deepEqual(switches, { collections: 0, updates: 0, reloads: 0 }, "Clean chapter switches reprocessed the shared document");
	assert.equal(await preview.getByRole("button", { name: "Zoom and pages" }).innerText(), "85%");
	assert.deepEqual(await input.evaluate(el => [el === window.__folderInput, el.value, scrollY]), [true, "retained input", initialScroll]);

	await preview.getByRole("button", { name: "Preview options" }).click();
	await preview.getByRole("checkbox", { name: "Sync scrolling" }).check();
	await page.keyboard.press("Escape");
	await activateChapter(page, files[2]);
	await frame.locator(".pfpdf-sync-active", { hasText: "Gamma" }).waitFor({ state: "attached" });
	await frame.getByText("ChapterBetaToken", { exact: true }).dblclick();
	await page.waitForFunction(path => {
		const { activeLeaf } = globalThis.app.workspace;
		return activeLeaf.view.file?.path === path && activeLeaf.view.editor.getCursor().line === 2;
	}, files[1]);

	await page.evaluate(path => {
		const view = globalThis.app.workspace.getLeavesOfType("markdown").find(leaf => leaf.view.file?.path === path).view;
		view.editor.replaceRange("ChapterBetaEditedToken", { line: 2, ch: 0 }, { line: 2, ch: "ChapterBetaToken".length });
	}, files[1]);
	await frame.getByText("ChapterBetaEditedToken", { exact: true }).waitFor({ state: "attached" });
	const edit = await page.evaluate(() => ({ ...globalThis.__folderCounts }));
	assert.ok(edit.collections > 0 && edit.updates > 0, "Editing chapter B must refresh the folder document");
	assert.equal(edit.reloads, 0, "A prose edit should patch chapter B in place");
	assert.ok(await input.evaluate(el => el === window.__folderInput && el.value === "retained input"));

	await template.selectOption("choose-local");
	const search = page.getByRole("textbox", { name: "Template directory" });
	await search.fill(templates);
	await page.locator(".suggestion-item").filter({ hasText: templates }).first().click();
	await frame.getByText("FolderThemeCover", { exact: true }).waitFor({ state: "attached" });
	const logo = frame.locator("#folder-brand");
	await logo.evaluate(img => img.decode());
	assert.equal(await logo.evaluate(img => img.naturalWidth), 20);
	const noteLogo = frame.locator("#note-logo");
	await noteLogo.evaluate(img => img.decode());
	assert.equal(await noteLogo.evaluate(img => img.naturalWidth), 37, "The note's logo must resolve in the chapter folder");
	await page.evaluate(() => globalThis.app.plugins.plugins.pfpdfdian.pendingSave);
	assert.equal(await page.evaluate(async folder =>
		(await globalThis.app.plugins.plugins.pfpdfdian.loadData()).documentTemplates.folder[folder]?.path, folder), templates);
	await preview.getByRole("button", { name: "Release folder document", exact: true }).click();
	await target.filter({ hasText: "File · " + files[1] }).waitFor();
	assert.equal(await template.inputValue(), "");
	await preview.getByRole("button", { name: "Create folder document", exact: true }).click();
	await frame.getByText("FolderThemeCover", { exact: true }).waitFor({ state: "attached" });

	await preview.getByRole("button", { name: "Build PDF", exact: true }).click();
	const pdfPane = preview.locator(".pfpdfdian-pdf-pane");
	const pageTwo = pdfPane.locator('[data-page-number="2"] canvas');
	await pdfPane.waitFor({ state: "visible", timeout: 90_000 });
	await selectZoom(preview, 110);
	await preview.getByRole("button", { name: "Zoom and pages" }).click();
	const pageField = preview.getByRole("spinbutton", { name: "Page number" });
	await pageField.fill("2");
	await pageField.press("Enter");
	await pageField.press("Escape");
	await pageTwo.waitFor({ state: "visible" });
	await page.waitForFunction(() => {
		const view = globalThis.app.workspace.getLeavesOfType("pfpdfdian-preview")[0].view.pdfViewer;
		return view.getCurrentPage() === 2 && !view.activeRenderTask;
	});
	const pdfState = () => page.evaluate(() => {
		const view = globalThis.app.workspace.getLeavesOfType("pfpdfdian-preview")[0].view.pdfViewer;
		const canvas = document.querySelector('.pfpdfdian-pdf-pane [data-page-number="2"] canvas');
		return { page: view.getCurrentPage(), zoom: view.getZoom(), hash: view.getRenderedSourceHash(),
			path: view.getCurrentPdfPath(), paints: globalThis.__folderPaints, sameCanvas: canvas === globalThis.__folderCanvas };
	});
	await page.evaluate(() => {
		const view = globalThis.app.workspace.getLeavesOfType("pfpdfdian-preview")[0].view.pdfViewer;
		globalThis.__folderCanvas = document.querySelector('.pfpdfdian-pdf-pane [data-page-number="2"] canvas');
		globalThis.__folderPaints = 0;
		for (const pageView of view.pages) {
			const original = pageView.proxy.render.bind(pageView.proxy);
			pageView.proxy.render = params => { globalThis.__folderPaints++; return original(params); };
		}
	});
	const before = await pdfState();
	assert.equal(before.zoom, 1.1);
	assert.ok(before.path && before.hash && before.sameCanvas);
	for (const file of [files[0], files[2], files[1]]) await activateChapter(page, file);
	assert.equal(await pdfPane.isVisible(), true);
	assert.deepEqual(await pdfState(), before, "Chapter switches must preserve the built PDF, page, zoom and painted canvas");

	const outdated = pdfPane.locator(".pfpdfdian-pdf-outdated-banner");
	assert.equal(await outdated.isVisible(), false);
	const writeDiagram = image => page.evaluate(async ({ path, image }) => {
		const { vault } = globalThis.app;
		await vault.modify(vault.getAbstractFileByPath(path), image);
	}, { path: imagePath, image });
	const replacement = diagram(42);
	await writeDiagram(replacement);
	await outdated.waitFor({ state: "visible" });
	assert.deepEqual(await pdfState(), before, "An image edit must preserve the last built PDF");
	await preview.getByRole("button", { name: "Live", exact: true }).click();
	const replacementSrc = "data:image/svg+xml;base64," + Buffer.from(replacement).toString("base64");
	const changedImage = frame.locator(`img[alt="Folder diagram"][src="${replacementSrc}"]`);
	assert.equal(await changedImage.evaluate(async img => { await img.decode(); return img.naturalWidth; }), 42);
	await preview.getByRole("button", { name: "PDF", exact: true }).click();
	await outdated.waitFor({ state: "visible" });
	await writeDiagram(diagram(24));
	await outdated.waitFor({ state: "hidden" });

	await page.reload();
	await page.waitForFunction(() => Boolean(globalThis.app?.workspace?.layoutReady && globalThis.app?.plugins?.plugins?.pfpdfdian));
	await page.evaluate(async file => {
		const { vault, workspace, commands } = globalThis.app;
		const leaf = workspace.getLeavesOfType("markdown").find(item => item.view.file?.path === file) || workspace.getLeaf("tab");
		await leaf.openFile(vault.getAbstractFileByPath(file), { state: { mode: "source", source: true } });
		workspace.setActiveLeaf(leaf, { focus: true });
		commands.executeCommandById("pfpdfdian:open-preview");
	}, files[0]);
	await target.filter({ hasText: "Folder · " + folder }).waitFor();
	await frame.getByText("FolderThemeCover", { exact: true }).waitFor({ state: "attached" });
	assert.equal(await template.inputValue(), "saved-local");
	const persistedFile = await page.evaluate(async name => (await globalThis.app.plugins.plugins.pfpdfdian.loadData()).documentTemplates.file[name], files[0]);
	assert.deepEqual(persistedFile, { kind: "preset", name: "book" });

	const pdfPath = folder + "/" + folder + ".pdf";
	assert.equal(await page.evaluate(path => globalThis.app.vault.adapter.exists(path), pdfPath), false,
		"The permanent output must first be created by the closed-preview export");
	await page.evaluate(async file => {
		const { workspace, commands, vault } = globalThis.app;
		const previews = workspace.getLeavesOfType("pfpdfdian-preview");
		globalThis.__folderPdfJs = previews[0].view.pdfViewer.ensurePdfJs();
		for (const leaf of previews) leaf.detach();
		const chapter = workspace.getLeavesOfType("markdown").find(leaf => leaf.view.file?.path === file) || workspace.getLeaf("tab");
		await chapter.openFile(vault.getAbstractFileByPath(file), { state: { mode: "source" } });
		workspace.setActiveLeaf(chapter, { focus: true });
		if (!commands.executeCommandById("pfpdfdian:export-pdf")) throw new Error("Export command unavailable");
	}, files[1]);
	const result = page.locator(".notice").filter({ hasText: /Exported PDF:|pfpdf export failed:/ }).first();
	await result.waitFor({ state: "visible", timeout: 90_000 });
	assert.match(await result.innerText(), /Exported PDF:.*Shared report\.pdf/);
	assert.equal(await preview.count(), 0);
	const { pages, coverPixels } = await page.evaluate(async path => {
		const pdfJs = await globalThis.__folderPdfJs;
		const data = await globalThis.app.vault.adapter.readBinary(path);
		const pdf = await pdfJs.getDocument({ data: new Uint8Array(data) }).promise;
		try {
			const pages = [];
			for (let i = 1; i <= pdf.numPages; i++) {
				const content = await (await pdf.getPage(i)).getTextContent();
				pages.push(content.items.map(item => item.str || "").join(""));
			}
			const cover = await pdf.getPage(1);
			const viewport = cover.getViewport({ scale: 1 });
			const canvas = document.createElement("canvas");
			canvas.width = Math.ceil(viewport.width);
			canvas.height = Math.ceil(viewport.height);
			const ctx = canvas.getContext("2d");
			await cover.render({ canvasContext: ctx, viewport }).promise;
			const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
			const coverPixels = { teal: 0, purple: 0 };
			for (let i = 0; i < pixels.length; i += 4) {
				if (pixels[i] === 0 && pixels[i + 1] === 128 && pixels[i + 2] === 128) coverPixels.teal++;
				if (pixels[i] === 128 && pixels[i + 1] === 0 && pixels[i + 2] === 128) coverPixels.purple++;
			}
			return { pages, coverPixels };
		} finally { await pdf.destroy(); }
	}, pdfPath);
	assert.ok(pages[0].includes("FolderThemeCover") && pages[0].includes("Shared report"), "The exported PDF must use the saved custom cover: " + pages[0]);
	assert.match(pages.slice(1).join(""), /ChapterAlphaToken.*ChapterBetaEditedToken.*ChapterGammaToken/s);
	assert.ok(coverPixels.teal > 10 && coverPixels.purple > 10, "The PDF cover must paint both the template image and the chapter's logo");
	return { switches, edit, builtPdf: { page: before.page, zoom: before.zoom, paintsOnSwitch: before.paints },
		logoWidths: { custom: 20, chapter: 37 }, coverPixels, pdfPages: pages.length, export: pdfPath };
}
