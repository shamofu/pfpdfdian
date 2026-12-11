import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

// Runs in the Obsidian host, with actual Chromium screenshots of the opaque preview frame.
async function measurePaint({ screenshot, withoutTitle, paper, title, gutter }) {
	async function decode(png) {
		const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
		const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
		const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
		context.drawImage(image, 0, 0);
		image.close();
		return context.getImageData(0, 0, context.canvas.width, context.canvas.height);
	}
	const [visible, hidden] = await Promise.all([decode(screenshot), decode(withoutTitle)]);
	function count(region, matches) {
		let hits = 0, total = 0;
		for (let y = Math.ceil(region.top); y < Math.floor(region.bottom); y++) {
			for (let x = Math.ceil(region.left); x < Math.floor(region.right); x++) {
				if (x < 0 || y < 0 || x >= visible.width || y >= visible.height) continue;
				total++;
				if (matches(4 * (y * visible.width + x))) hits++;
			}
		}
		return { hits, total };
	}
	const isBlue = (data, i) => data[i + 2] > data[i] + 40 && data[i + 2] > data[i + 1] + 20;
	return {
		paper: count(paper, i => isBlue(visible.data, i)),
		gutter: count(gutter, i => isBlue(visible.data, i)),
		title: count(title, i => visible.data[i] > 225 && visible.data[i + 1] > 225 &&
			visible.data[i + 2] > 225 && isBlue(hidden.data, i)),
	};
}

export async function checkPfnCoverPaint(page, screenshotPath, selectZoom) {
	const launcher = fileURLToPath(new URL("../../node_modules/@pfnet-research/pfpdf/dist/launcher.js", import.meta.url));
	const original = await page.evaluate(() => globalThis.app.plugins.plugins.pfpdfdian.settings.pfpdfCommand);
	try {
		await page.evaluate(async command => {
			const app = globalThis.app;
			app.plugins.plugins.pfpdfdian.settings.pfpdfCommand = command;
			const file = await app.vault.create("PFN cover.md",
				"---\ntemplate: pfn\ntitle: PFN Cover\ncover: true\ntoc: false\npage_size: A4\n---\n\n# Body\n\nSecond page.\n");
			const leaf = app.workspace.getLeaf("tab");
			await leaf.openFile(file, { state: { mode: "source" } });
			app.workspace.setActiveLeaf(leaf, { focus: true });
			app.commands.executeCommandById("pfpdfdian:open-preview");
		}, `"${process.execPath}" "${launcher}"`);

		const preview = page.locator(".pfpdfdian-preview-container").first();
		const iframe = preview.locator("iframe.pfpdf-live-iframe");
		const frame = await (await iframe.elementHandle()).contentFrame();
		const titleSlot = '[data-pfpdf-slot="cover"] [data-pfpdf-slot="title"]';
		await frame.locator(titleSlot, { hasText: "PFN Cover" }).waitFor({ state: "attached" });
		await frame.locator('#pfpdf-papers [data-page-number="2"]').waitFor({ state: "attached" });
		// Leave space around the entire first sheet and the gap to the second sheet.
		const percent = await frame.evaluate(() => Math.floor(100 * Math.min(
			(innerWidth - 40) / (210 * 96 / 25.4), (innerHeight - 40) / (297 * 96 / 25.4),
		)));
		await selectZoom(preview, percent);
		await frame.waitForFunction(scale =>
			Math.abs(document.querySelector(".pfpdf-page-canvas").getBoundingClientRect().width - scale * 210 * 96 / 25.4) < 1,
		percent / 100);
		const regions = await frame.evaluate(async selector => {
			scrollTo(0, 0);
			await document.fonts.ready;
			await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
			const [first, second] = Array.from(document.querySelectorAll(".pfpdf-page-canvas"), el => el.getBoundingClientRect());
			const range = document.createRange();
			range.selectNodeContents(document.querySelector(selector));
			const gutter = Math.abs(first.top - second.top) < 2
				? { top: first.top + 2, bottom: first.bottom - 2, left: first.right + 2, right: second.left - 2 }
				: { top: first.bottom + 2, bottom: second.top - 2, left: first.left + 2, right: first.right - 2 };
			return { paper: first.toJSON(), title: range.getBoundingClientRect().toJSON(), gutter };
		}, titleSlot);
		const screenshot = await iframe.screenshot({ path: screenshotPath, scale: "css" });
		const withoutTitle = await iframe.screenshot({ scale: "css", style: titleSlot + " { visibility: hidden !important; }" });
		const counts = await page.evaluate(measurePaint, {
			...regions, screenshot: screenshot.toString("base64"), withoutTitle: withoutTitle.toString("base64"),
		});
		const detail = JSON.stringify(counts);
		assert.ok(counts.paper.hits > counts.paper.total * 0.75, "PFN cover should paint its blue artwork: " + detail);
		assert.ok(counts.title.hits >= 12 && regions.title.top >= regions.paper.top && regions.title.bottom <= regions.paper.bottom &&
			regions.title.left >= regions.paper.left && regions.title.right <= regions.paper.right,
		"White title glyphs should be painted on the blue first page: " + detail);
		assert.ok(counts.gutter.total > 0 && counts.gutter.hits === 0, "PFN cover artwork spilled between pages: " + detail);
		return "PFN first page, white title glyphs, and gutter screenshot pixels: " + detail;
	} finally {
		await page.evaluate(command => { globalThis.app.plugins.plugins.pfpdfdian.settings.pfpdfCommand = command; }, original);
	}
}
