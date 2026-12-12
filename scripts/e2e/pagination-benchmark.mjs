import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildMinimalPdfBuffer } from "./stub-pfpdf.mjs";

function markdown(pages) {
	const paragraphs = Array.from({ length: 6 }, (_, n) => "Paragraph " + n + ". " +
		"Typesetting the same paragraph makes the fixtures comparable. ".repeat(4));
	const sections = Array.from({ length: pages }, (_, i) => ["# Section " + (i + 1), ...paragraphs].join("\n\n"));
	return ["A", "B", "C"].map((_, i) => {
		const group = sections.slice(Math.floor(pages * i / 3), Math.floor(pages * (i + 1) / 3));
		return (i ? "___\n\n" : "---\ntemplate: default\ncover: false\ntoc: false\n---\n\n") +
			group.join("\n\n___\n\n") + (i === 0 ? "\n\nEdit marker.\n" : "\n");
	});
}

async function switchChapters(page, folder) {
	return page.evaluate(async folder => {
		const { workspace } = globalThis.app;
		const counts = window.benchmarkCounts;
		const before = { ...counts };
		const switchMs = [];
		for (const chapter of ["B", "A"]) {
			const leaf = workspace.getLeavesOfType("markdown").find(leaf => leaf.view.file?.path === folder + "/" + chapter + ".md");
			const start = performance.now();
			workspace.setActiveLeaf(leaf, { focus: true });
			await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
			switchMs.push(performance.now() - start);
			if (workspace.getActiveFile()?.path !== leaf.view.file.path) throw Error("Did not activate chapter " + chapter);
			await new Promise(done => setTimeout(done, 220)); // Include delayed preview updates in the work counters.
		}
		return { switchMs, collections: counts.collections - before.collections, layouts: counts.layouts - before.layouts,
			pdfRasters: counts.pdfRasters - before.pdfRasters };
	}, folder);
}

async function measureLive(page, folder, pages) {
	await page.evaluate(async ({ folder, chapters }) => {
		const app = globalThis.app;
		for (const leaf of app.workspace.getLeavesOfType("pfpdfdian-preview")) leaf.detach();
		const plugin = app.plugins.plugins.pfpdfdian;
		plugin.settings.folderScopes[folder] = "folder";
		await plugin.saveSettings();
		await app.vault.createFolder(folder);
		const leaves = [];
		for (const [i, chapter] of chapters.entries()) {
			const path = folder + "/" + ["A", "B", "C"][i] + ".md";
			const file = await app.vault.create(path, chapter);
			const leaf = app.workspace.getLeaf("tab");
			await leaf.openFile(file, { state: { mode: "source" } });
			leaves.push(leaf);
		}
		app.workspace.setActiveLeaf(leaves[0], { focus: true });
	}, { folder, chapters: markdown(pages) });
	const priorLayouts = await page.evaluate(() => window.benchmarkCounts.layouts);
	const started = performance.now();
	await page.evaluate(() => globalThis.app.commands.executeCommandById("pfpdfdian:open-preview"));
	const iframe = page.frameLocator("iframe.pfpdf-live-iframe");
	const paper = iframe.locator(".pfpdf-page-canvas");
	await iframe.getByText("Edit marker.", { exact: true }).waitFor({ state: "attached" });
	await paper.first().waitFor({ state: "attached" });
	const count = await paper.count();
	assert.ok(count >= pages, "Missing benchmark pages: " + count);
	const firstMs = performance.now() - started;
	const initialLayouts = await page.evaluate(() => window.benchmarkCounts.layouts) - priorLayouts;
	assert.ok(initialLayouts > 0, "Live pagination instrumentation must observe the first render");
	await page.evaluate(() => {
		const view = globalThis.app.workspace.getLeavesOfType("pfpdfdian-preview")[0].view;
		const renderer = view.renderer ?? view;
		const collect = renderer.collectSourceInputs.bind(renderer);
		renderer.collectSourceInputs = (...args) => { window.benchmarkCounts.collections++; return collect(...args); };
	});
	await iframe.locator('[data-source-file="' + folder + '/C.md"]').first().waitFor({ state: "attached" });
	const switches = await switchChapters(page, folder);
	const priorCollections = await page.evaluate(() => window.benchmarkCounts.collections);
	const editStart = performance.now();
	await page.evaluate(folder => {
		const editor = globalThis.app.workspace.getLeavesOfType("markdown").find(leaf => leaf.view.file?.path === folder + "/A.md").view.editor;
		const line = editor.lastLine() - 1;
		editor.replaceRange("Updated marker.", { line, ch: 0 }, { line, ch: editor.getLine(line).length });
	}, folder);
	await iframe.getByText("Updated marker.", { exact: true }).waitFor({ state: "attached" });
	const editMs = performance.now() - editStart;
	assert.ok(await page.evaluate(() => window.benchmarkCounts.collections) > priorCollections,
		"Source collection instrumentation must observe the edited chapter");
	const scroll = await iframe.locator("body").evaluate(async () => {
		const heights = [], scrollEnd = document.documentElement.scrollHeight - innerHeight;
		const tick = () => new Promise(done => requestAnimationFrame(done));
		let previous = await tick();
		for (let step = 1; step <= 20; step++) {
			scrollTo(0, step / 20 * scrollEnd);
			const now = await tick();
			heights.push(now - previous);
			previous = now;
		}
		const last = document.querySelector("#pfpdf-papers").lastElementChild.getBoundingClientRect();
		return { framesMs: heights, reachedLast: last.top < innerHeight && last.bottom > 0,
			scrollEnd, blocks: document.querySelector("#pfpdf-blocks").children.length };
	});
	assert.ok(scroll.reachedLast);
	const startJump = performance.now();
	await page.evaluate(() => globalThis.app.workspace.getLeavesOfType("pfpdfdian-preview")[0].view.liveHost.jumpToPage(1));
	await paper.first().evaluate(async el => {
		const deadline = performance.now() + 10000;
		while (el.getBoundingClientRect().bottom <= 0) {
			await new Promise(done => requestAnimationFrame(done));
			if (performance.now() > deadline) throw Error("Live jump did not reach page 1");
		}
	});
	const farMs = performance.now() - startJump;
	// Settle the edited chapter's save before attributing later work to PDF-mode tab switches.
	await page.evaluate(async folder => {
		const chapter = globalThis.app.workspace.getLeavesOfType("markdown").find(leaf => leaf.view.file?.path === folder + "/A.md");
		await chapter.view.save();
		await new Promise(done => setTimeout(done, 250));
	}, folder);
	return { firstMs, editMs, farMs, switches, initialLayouts, count, ...scroll };
}

async function measurePdf(page, path, pages) {
	return page.evaluate(async ({ path, pages }) => {
		const view = globalThis.app.workspace.getLeavesOfType("pfpdfdian-preview")[0].view;
		view.setMode("pdf");
		const viewer = view.pdfViewer;
		await viewer.clear();
		const pane = view.containerEl.querySelector(".pfpdfdian-pdf-viewport");
		const tick = () => new Promise(done => requestAnimationFrame(done));
		async function waitPaint(number) {
			const deadline = performance.now() + 45000;
			do {
				await tick();
				const canvas = pane.querySelector('[data-page-number="' + number + '"] canvas');
				if (canvas?.width && canvas.getBoundingClientRect().bottom > pane.getBoundingClientRect().top &&
					canvas.getBoundingClientRect().top < pane.getBoundingClientRect().bottom) return;
			} while (performance.now() < deadline);
			throw Error("PDF page " + number + " was not painted in the viewport");
		}
		function memory() {
			const canvases = Array.from(pane.querySelectorAll("canvas"));
			return { canvases: canvases.length, bytes: canvases.reduce((sum, c) => sum + 4 * c.width * c.height, 0) };
		}
		const previousRasters = window.benchmarkCounts.pdfRasters;
		const started = performance.now();
		const rendering = viewer.renderPdfFile(path, path);
		await waitPaint(1);
		const firstMs = performance.now() - started;
		await rendering;
		const initial = { ...memory(), rasters: window.benchmarkCounts.pdfRasters - previousRasters };
		const farStart = performance.now();
		viewer.jumpToPage(pages);
		await waitPaint(pages);
		const farMs = performance.now() - farStart;
		const backStart = performance.now();
		pane.scrollTop = 0;
		await waitPaint(1);
		const backMs = performance.now() - backStart;
		return { firstMs, farMs, backMs, initial, final: memory(), pageCount: viewer.getPageCount(),
			width: pane.clientWidth, height: pane.clientHeight, dpr: devicePixelRatio };
	}, { path, pages });
}

export async function benchmarkPagination(page, runtime, resultsDir, sha256, verifyCurrentBundle) {
	const launcher = fileURLToPath(new URL("../../node_modules/@pfnet-research/pfpdf/dist/launcher.js", import.meta.url));
	await page.evaluate(command => {
		const settings = globalThis.app.plugins.plugins.pfpdfdian.settings;
		settings.pfpdfCommand = command;
		settings.enableSyncScroll = false;
		window.benchmarkCounts = { collections: 0, layouts: 0, pdfRasters: 0 };
		addEventListener("message", e => {
			if (e.source === document.querySelector("iframe.pfpdf-live-iframe")?.contentWindow && e.data === "benchmark:layout")
				window.benchmarkCounts.layouts++;
		});
		const context = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function(...args) {
			if (this.classList.contains("pfpdfdian-pdf-canvas")) window.benchmarkCounts.pdfRasters++;
			return context.apply(this, args);
		};
	}, `"${process.execPath}" "${launcher}"`);
	await page.addInitScript(() => {
		if (window === parent) return;
		const computed = window.getComputedStyle;
		window.getComputedStyle = function(el, ...args) {
			// createPageLayout.layout samples the paper measuring element once per pass.
			if (el.id === "pfpdf-paper-measure") parent.postMessage("benchmark:layout", "*");
			return computed.call(this, el, ...args);
		};
	});
	const runs = [];
	for (const [iteration, pages] of [3, 3, 40, 40, 3, 3, 40].entries()) {
		const pdfPath = join(runtime, "pages-" + pages + ".pdf");
		await writeFile(pdfPath, buildMinimalPdfBuffer("Pagination", pages));
		const folder = "Benchmark-" + iteration;
		const live = await measureLive(page, folder, pages);
		const pdf = await measurePdf(page, pdfPath, pages);
		pdf.switches = await switchChapters(page, folder);
		assert.equal(pdf.pageCount, pages);
		if (verifyCurrentBundle) {
			for (const { collections, layouts, pdfRasters } of [live.switches, pdf.switches]) {
				assert.deepEqual({ collections, layouts, pdfRasters }, { collections: 0, layouts: 0, pdfRasters: 0 },
					`Switching chapters rebuilt the ${pages}-page folder document`);
			}
			if (pages === 40) assert.ok(pdf.initial.canvases < pages, "Offscreen PDF canvases must be released");
		}
		if (iteration) runs.push({ pages, live, pdf }); // First run warms both rendering engines.
		const report = { sha256, runs };
		await writeFile(join(resultsDir, sha256 + ".json"), JSON.stringify(report, null, 2));
		console.log("Measured", pages, "pages", { live: live.firstMs, pdf: pdf.firstMs, ...pdf.initial });
	}
}
