import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { pfpdfCommand } from "./pfpdf-fixture.mjs";
import { installedBrowserPath } from "./policy-checks.mjs";

const execute = promisify(execFile);
const presets = ["default", "academic", "book", "compact", "notebook", "pfn", "technical"];
const cssPerMm = 96 / 25.4;

// First generate references with this script and the host pfpdf launcher. After
// pnpm build, run node scripts/e2e/ci.mjs --print-geometry <reference directory>.
// Set PFPDF_BROWSER_PATH for both commands when choosing a specific Chromium.
function makeSample(preset, cover) {
	const frontmatter = ["---", "page_size: A4", "lang: en", "toc: false", "template: " + preset];
	if (cover) frontmatter.push("title: Geometry sample", "author: Test");
	frontmatter.push("---", "");
	const body = [1, 2, 3].map(number => [
		'<div data-probe="' + number + '" style="display:block;width:100%;height:4px;margin:0;padding:0;background-color:rgb(240,0,180)"></div>',
		"",
		"Body " + number + ". " + Array.from({ length: 160 }, (_, i) => "word" + i).join(" "),
	].join("\n")).join("\n\n___\n\n");
	// A naturally fragmented block exposes the bottom of a full body page,
	// independently of the template's font ascent or ordinary paragraph spacing.
	const fill = '<div data-bottom-probe style="background:rgb(24,128,224);font-size:1mm;line-height:1mm;' +
		'margin:0;padding:0;break-inside:auto;widows:1;orphans:1;">' + Array(520).fill("x").join("<br>") + "</div>";
	const corner = '<style>@page { @bottom-left-corner { content:"x"; background:rgb(26,220,102) !important;' +
		'color:rgb(26,220,102) !important; border:0 !important; margin:0 !important; padding:0 !important; } }</style>';
	return frontmatter.join("\n") + "\n" + body + "\n\n___\n\n" + fill + "\n\n" + corner + "\n";
}

// Find the colored body marker directly in the actual A4 PDF raster at 96 dpi.
// Unlike text metrics the rectangle has no font ascent, sidebearing or trailing spaces.
function findMarker(ppm) {
	const header = /^P6\s+(\d+)\s+(\d+)\s+255\r?\n/.exec(ppm.subarray(0, 100).toString("ascii"));
	assert.ok(header, "Invalid Poppler PPM output");
	const width = Number(header[1]);
	const height = Number(header[2]);
	const start = header[0].length;
	let left = width, right = -1, top = height, cornerTop = height, hasFill = false;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const k = start + (width * y + x) * 3;
			if (Math.abs(ppm[k] - 24) < 4 && Math.abs(ppm[k + 1] - 128) < 4 &&
				Math.abs(ppm[k + 2] - 224) < 4) hasFill = true;
			if (Math.abs(ppm[k] - 26) < 4 && Math.abs(ppm[k + 1] - 220) < 4 &&
				Math.abs(ppm[k + 2] - 102) < 4) cornerTop = Math.min(cornerTop, y);
			if (ppm[k] > 230 && ppm[k + 1] < 10 && ppm[k + 2] >= 169 && ppm[k + 2] < 190) {
				left = Math.min(left, x);
				right = Math.max(right, x);
				top = Math.min(top, y);
			}
		}
	}
	return { marker: right >= left ? { left, right: width - 1 - right, top } : null,
		bottom: hasFill && cornerTop < height ? height - cornerTop : null };
}

async function buildSample(output, preset, cover, cli) {
	const name = preset + (cover ? "-cover" : "");
	const dir = join(output, name);
	await mkdir(dir, { recursive: true });
	const markdown = makeSample(preset, cover);
	await writeFile(join(dir, "Sample.md"), markdown);
	const args = [cli, "--input", "Sample.md", "--output", "Sample.pdf", "--template-preset", preset,
		"--no-toc", cover ? "--cover" : "--no-cover", "--log-level", "warn"];
	if (process.env.PFPDF_BROWSER_PATH) args.push("--browser-path", process.env.PFPDF_BROWSER_PATH);
	await execute(process.execPath, args, { cwd: dir, timeout: 180_000, windowsHide: true });
	const sample = { name, preset, cover, ...await inspectPdf(join(dir, "Sample.pdf"), dir) };
	console.log(JSON.stringify(sample));
	return sample;
}

async function inspectPdf(pdfPath, dir, expectedMarkers = 3) {
	const rasterDir = await mkdtemp(join(dir, "raster-"));
	await execute("pdftoppm", ["-r", "96", pdfPath, join(rasterDir, "paper")], { cwd: dir, windowsHide: true });
	const files = (await readdir(rasterDir)).filter(f => /^paper-\d+\.ppm$/.test(f)).sort((a,b) => a.localeCompare(b, "en", {numeric:true}));
	const markers = [];
	const bottoms = [];
	for (const [index, f] of files.entries()) {
		const image = join(rasterDir, f);
		const { marker, bottom } = findMarker(await readFile(image));
		await unlink(image);
		if (marker) markers.push({ page: index + 1, ...marker });
		if (bottom !== null) bottoms.push({ page: index + 1, bottom });
	}
	await rmdir(rasterDir);
	assert.equal(markers.length, expectedMarkers, pdfPath + " printed marker count");
	assert.ok(bottoms.length >= 2, pdfPath + " should have a naturally fragmented body");
	return { pages: files.length, markers, bottoms:bottoms.slice(0,-1) };
}

export async function buildPrintGeometrySamples(output, cli) {
	await mkdir(output, { recursive: true });
	const jobs = [false, true].flatMap(cover => presets.map(preset => [preset, cover]));
	const results = [];
	const version = (await execute(process.execPath, [cli, "--version"])).stdout.trim();
	async function worker() {
		for (let next; (next = jobs.shift()); ) results.push(await buildSample(output, ...next, cli));
	}
	await Promise.all([worker(), worker()]);
	await writeFile(join(output, "reference.json"), JSON.stringify({ version, results }, null, 2));
}

async function openSample(page, filename, markdown, cover = false, customTemplate = "") {
	await page.evaluate(async ({ filename, markdown, cover, customTemplate, browserPath }) => {
		const app = globalThis.app;
		const settings = app.plugins.plugins.pfpdfdian.settings;
		settings.extraArgs = (cover ? "--cover" : "--no-cover") + " --no-toc";
		settings.browserPath = browserPath;
		settings.customTemplatePath = customTemplate;
		const file = await app.vault.create(filename, markdown);
		const leaf = app.workspace.getLeavesOfType("markdown")[0] || app.workspace.getLeaf("tab");
		await leaf.openFile(file, { state: { mode: "source" } });
		app.workspace.setActiveLeaf(leaf, { focus: true });
		// Route each sample through the same Obsidian command used to open the preview.
		app.commands.executeCommandById("pfpdfdian:open-preview");
	}, {filename, markdown, cover, customTemplate, browserPath: installedBrowserPath()});
	const frame = page.frameLocator("iframe.pfpdf-live-iframe").first();
	await frame.locator('[data-source-file="' + filename + '"] [data-probe="3"]').waitFor({state:"attached"});
	await frame.locator("#pfpdf-papers [data-page-number]").first().waitFor({state:"attached"});
	await frame.locator("body").evaluate(async () => {
		await document.fonts.ready;
		await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
	});
	return frame;
}

async function measureLive(frame) {
	return frame.locator("body").evaluate(() => {
		const papers = Array.from(document.querySelectorAll("#pfpdf-papers [data-page-number]"), node => node.getBoundingClientRect());
		const scale = papers[0].width / (210 * 96 / 25.4);
		const bottoms = [];
		const areaBottom = parseFloat(getComputedStyle(document.getElementById("pfpdf-document-root"))
			.getPropertyValue("--pfpdf-body-bottom"));
		for (const probe of document.querySelectorAll("#pfpdf-blocks [data-bottom-probe]")) {
			for (const rect of probe.getClientRects()) {
				const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
				const i = papers.findIndex(p => x >= p.left && x <= p.right && y >= p.top && y <= p.bottom);
				if (i >= 0 && rect.height > 0) bottoms.push({page:i+1, bottom:(papers[i].bottom-rect.bottom)/scale,
					areaBottom:Number.isFinite(areaBottom) ? areaBottom : undefined});
			}
		}
		const markers = Array.from(document.querySelectorAll("#pfpdf-blocks [data-probe]"), node => {
			const r = node.getBoundingClientRect();
			const i = papers.findIndex(p => r.left + r.width / 2 >= p.left && r.left + r.width / 2 <= p.right &&
				r.top + r.height / 2 >= p.top && r.top + r.height / 2 <= p.bottom);
			if (i < 0) throw new Error("Body marker falls outside all sheets: " + node.dataset.probe);
			const paper = papers[i];
			return { page: i + 1, left: (r.left - paper.left) / scale,
				right: (paper.right - r.right) / scale, top: (r.top - paper.top) / scale };
		});
		// The actual words at each line start are independent of the selected display scale.
		const lineStarts = [];
		for (const paragraph of document.querySelectorAll("#pfpdf-blocks p")) {
			const node = paragraph.firstChild;
			if (node?.nodeType !== Node.TEXT_NODE) continue;
			let previous;
			const range = document.createRange();
			for (const match of node.textContent.matchAll(/\bword\d+\b/g)) {
				range.setStart(node, match.index);
				range.setEnd(node, match.index + match[0].length);
				const y = range.getBoundingClientRect().top;
				if (previous === undefined || Math.abs(y - previous) > 1) lineStarts.push(match[0]);
				previous = y;
			}
		}
		return {pages: papers.length, markers, bottoms:bottoms.slice(0,-1), lineStarts};
	});
}

async function checkCoverTitle(frame, name) {
	const title = frame.locator('[data-pfpdf-slot="cover"] [data-pfpdf-slot="title"]');
	await title.waitFor({ state: "visible" });
	const result = await title.evaluate(el => {
		const range = document.createRange();
		range.selectNodeContents(el);
		const text = range.getBoundingClientRect();
		const paper = document.querySelector('#pfpdf-papers [data-page-number="1"]').getBoundingClientRect();
		const onFirstPage = text.width > 0 && text.height > 0 && text.left >= paper.left - 1 &&
			text.right <= paper.right + 1 && text.top >= paper.top - 1 && text.bottom <= paper.bottom + 1;
		return { text: el.textContent.trim(), onFirstPage };
	});
	assert.deepEqual(result, { text: "Geometry sample", onFirstPage: true }, name + " cover title on page one");
	return result;
}

function compareMarkers(actual, expected, name, mismatches) {
	if (actual.pages !== expected.pages) mismatches.push(name + " page count: " + actual.pages + " vs PDF " + expected.pages);
	assert.equal(actual.markers.length, expected.markers.length, name + " body marker count");
	for (const [i, marker] of actual.markers.entries()) {
		const ref = expected.markers[i];
		if (marker.page !== ref.page) mismatches.push(name + " body " + (i + 1) + " is on p." + marker.page + " vs PDF p." + ref.page);
		for (const side of ["left", "right", "top"]) {
			if (Math.abs(marker[side] - ref[side]) > cssPerMm) {
				mismatches.push(name + " body " + (i+1) + " " + side + ": " + marker[side].toFixed(1) + "px vs PDF " + ref[side].toFixed(1) + "px");
			}
		}
	}
	if (expected.bottoms) {
		for (const ref of expected.bottoms) {
			const found = actual.bottoms.find(b => b.page === ref.page);
			const edge = found?.areaBottom ?? found?.bottom;
			if (edge === undefined || Math.abs(edge - (ref.areaBottom ?? ref.bottom)) > cssPerMm) {
				mismatches.push(name + " p." + ref.page + " body area bottom: " + (edge?.toFixed(1) ?? "missing") +
					" vs " + (ref.areaBottom ?? ref.bottom).toFixed(1) + "px");
			}
			// The final whole 1 mm line fits inside the page area; PDF and browser
			// can round both its line box and the last painted pixel differently.
			if (!found || Math.abs(found.bottom - ref.bottom) > cssPerMm + 2) {
				mismatches.push(name + " p." + ref.page + " bottom: " + (found?.bottom.toFixed(1) ?? "missing fragment") +
					" vs " + ref.bottom.toFixed(1) + "px");
			}
		}
	}
}

async function setZoom(root, mode) {
	await root.getByRole("button", { name: "Zoom and pages", exact: true }).click();
	const field = root.getByRole("spinbutton", {name: "Zoom percent"});
	if (typeof mode === "number") {
		await field.fill(String(mode));
		await field.press("Enter");
	} else {
		await root.getByRole("button", {name: mode, exact: true}).click();
	}
	if (await field.isVisible()) await field.press("Escape");
}

async function checkZoom(page, root, frame) {
	await setZoom(root, 100);
	const baseline = await measureLive(frame);
	assert.ok(baseline.lineStarts.length > 15, "The zoom fixture should wrap onto multiple lines");
	const marker = frame.locator('[data-probe="2"]');
	await marker.evaluate(el => {
		const input = document.createElement("input");
		input.type = "text";
		input.style.position = "absolute";
		el.append(input);
		input.value = "unsaved input";
		window.__printGeometryInput = input;
	});
	await root.getByRole("button", {name:"Zoom and pages",exact:true}).click();
	const number = root.getByRole("spinbutton", {name:"Page number"});
	await number.fill("2");
	await number.press("Enter");
	if (await number.isVisible()) await number.press("Escape");
	const paper = frame.locator('#pfpdf-papers [data-page-number="2"]');
	await paper.evaluate(async el => {
		const rect = el.getBoundingClientRect();
		window.scrollTo(window.scrollX, window.scrollY + rect.top + rect.height * 0.2 - 8);
		await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
	});
	const relativePosition = () => paper.evaluate(el => {
		const rect = el.getBoundingClientRect();
		return (8 - rect.top) / rect.height;
	});
	const anchor = await relativePosition();
	assert.ok(Math.abs(anchor - 0.2) < 0.02, "Expected to start reading inside page 2");
	const original = await page.evaluate(() => ({width:innerWidth, height:innerHeight}));
	for (const mode of [125, 50, 33, "Fit width", "Fit content width", 100]) {
		await setZoom(root, mode);
		await marker.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
		const actual = await measureLive(frame);
		assert.deepEqual(actual.lineStarts, baseline.lineStarts, "Zoom changed line wrapping at " + mode);
		if (mode === 125) assert.ok(Math.abs(await relativePosition() - anchor) < 0.02,
			"Zoom must preserve the vertical reading position inside page 2");
		const mismatches = [];
		compareMarkers(actual, baseline, String(mode), mismatches);
		assert.deepEqual(mismatches, [], "Zoom changed physical page geometry");
		assert.equal(await marker.evaluate(el => el.firstElementChild === window.__printGeometryInput &&
			el.firstElementChild.value === "unsaved input"), true, "Zoom replaced the interactive input");
		if (mode === "Fit content width") {
			const edges = await marker.evaluate(el => {
				const rect = el.getBoundingClientRect();
				return [rect.left, document.documentElement.clientWidth - rect.right];
			});
			assert.ok(edges.every(x => x >= -2 && x <= 20),
				"Fit content must align both body edges with the viewport: " + edges.join(", "));
		}
		await root.getByRole("button", {name:"Zoom and pages",exact:true}).click();
		assert.equal(await number.inputValue(), "2", "Page 2 should remain selected at " + mode);
		await number.press("Escape");
		if (mode === 125 || mode === 33) {
			const paneWidth = await frame.locator("body").evaluate(() => innerWidth);
			const beforeY = await relativePosition();
			const wide = {width:original.width + 1200, height:original.height};
			for (const size of [wide, original]) {
				await page.setViewportSize(size);
				await marker.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
				if (size === wide) assert.ok(await frame.locator("body").evaluate(() => innerWidth) > paneWidth + 100,
					"Resizing the window must resize the same Live pane");
				const resized = await measureLive(frame);
				assert.deepEqual(resized.lineStarts, baseline.lineStarts, "Pane resize changed line wrapping");
				const resizeIssues = [];
				compareMarkers(resized, baseline, "resize", resizeIssues);
				assert.deepEqual(resizeIssues, [], "Pane resize changed physical page geometry");
				if (mode === 125) assert.ok(Math.abs(await relativePosition() - beforeY) < 0.02,
					"Pane resize changed the reading position inside the selected page");
				assert.ok(await marker.evaluate(el => el.firstElementChild === window.__printGeometryInput &&
					el.firstElementChild.value === "unsaved input"), "Pane resize lost interactive state");
				await root.getByRole("button", {name:"Zoom and pages",exact:true}).click();
				assert.equal(await number.inputValue(), "2", "Pane resize changed the selected page");
				await number.press("Escape");
			}
		}
	}
}

async function buildPdf(page, root) {
	const build = root.getByRole("button", {name:"Build PDF", exact:true});
	const firstBuild = await page.evaluate(() => !globalThis.app.plugins.plugins.pfpdfdian.settings.hasSeenPdfRendererNotice);
	await build.click();
	if (firstBuild) {
		await page.locator(".modal").filter({hasText:"Before your first PDF"})
			.getByRole("button", {name:"Build PDF", exact:true}).click();
	}
	await root.getByRole("button", {name:"Cancel", exact:true}).waitFor({state:"visible"});
	await build.waitFor({state:"visible", timeout:150_000});
	await root.locator(".pfpdfdian-pdf-pane canvas").first().waitFor({state:"visible"});
	return page.evaluate(() =>
		globalThis.app.workspace.getLeavesOfType("pfpdfdian-preview")[0].view.pdfViewer.getCurrentPdfPath());
}

async function measurePdfCrop(viewportLocator, expected) {
	const geometry = await viewportLocator.evaluate((viewport, marker) => {
		const paper = viewport.querySelector("canvas").getBoundingClientRect();
		const scale = paper.width / (210 * 96 / 25.4);
		const left = paper.left + marker.left * scale - viewport.getBoundingClientRect().left;
		const right = viewport.clientWidth - (paper.right - marker.right * scale - viewport.getBoundingClientRect().left);
		return { paperWidth:paper.width, left, right, width:viewport.clientWidth };
	}, expected);
	assert.ok(geometry.left >= -2 && geometry.left <= 20 && geometry.right >= -2 && geometry.right <= 20,
		"Printed body edges must align with viewport edges and its padding: " + JSON.stringify(geometry));
	return geometry;
}

async function checkPdfFit(page, root, expected, compact) {
	const pdfPath = await buildPdf(page, root);
	const pane = root.locator(".pfpdfdian-pdf-pane");
	const viewport = pane.locator(".pfpdfdian-pdf-viewport");
	const source = await readFile(pdfPath);
	await setZoom(root, "Fit width");
	const fitWidth = await viewport.evaluate(el => el.querySelector("canvas").getBoundingClientRect().width);
	await setZoom(root, "Fit content width");
	const geometry = await measurePdfCrop(viewport, expected);
	assert.ok(geometry.paperWidth > fitWidth * 1.1, "Fit content should enlarge the PDF to its body width");
	await root.getByRole("button", {name:"Live", exact:true}).click();
	await page.evaluate(() => {
		const view = globalThis.app.workspace.getLeavesOfType("markdown")[0].view;
		const n = view.editor.getValue().split("\n").indexOf("template: default");
		if (n < 0) throw new Error("Missing default template in the active sample");
		view.editor.replaceRange("template: compact", {line:n, ch:0}, {line:n, ch:17});
	});
	const frame = page.frameLocator("iframe.pfpdf-live-iframe").first();
	const deadline = Date.now() + 8000;
	let live;
	do {
		live = await measureLive(frame).catch(() => undefined);
		if (live?.markers[0] && Math.abs(live.markers[0].left - compact.left) < cssPerMm) break;
		await new Promise(done => setTimeout(done, 100));
	} while (Date.now() < deadline);
	assert.ok(live?.markers[0] && Math.abs(live.markers[0].left - compact.left) < cssPerMm, "Live should adopt the edit");
	await root.getByRole("button", {name:"PDF", exact:true}).click();
	await pane.locator(".pfpdfdian-pdf-outdated-banner.is-visible").waitFor({state:"visible"});
	assert.ok(Math.abs(await viewport.evaluate(el => el.querySelector("canvas").getBoundingClientRect().width) - geometry.paperWidth) < 2,
		"The displayed PDF must retain the geometry of its own build after changing the live template");
	assert.ok((await readFile(pdfPath)).equals(source), "Zoom changed the generated PDF bytes");
	return geometry;
}

async function checkCustomMargins(page, resultsDir) {
	const source = makeSample("default", false);
	const getCss = ([top, right, bottom, left]) => "@page { margin: " + [top,right,bottom,left].map(v => v + "mm").join(" ") + "; }";
	const first = [13, 29, 17, 7];
	const edited = [21, 9, 24, 26];
	await page.evaluate(async css => {
		const { vault } = globalThis.app;
		await vault.createFolder("GeometryTemplate");
		await vault.create("GeometryTemplate/template.html",
			'<!doctype html><html><head><title></title></head><body><header class="geometry-cover" data-pfpdf-slot="cover">' +
			'<h1 data-pfpdf-slot="title"></h1></header><main data-pfpdf-slot="content"></main></body></html>');
		await vault.create("GeometryTemplate/style.css", "body { margin: 0; } .geometry-cover { break-after: page; } " +
			".geometry-cover h1 { color: rgb(240,0,180); font: bold 24px sans-serif; }");
		await vault.create("GeometryTemplate/vivliostyle.css", css);
	}, getCss(first));
	const frame = await openSample(page, "Geometry-custom.md", source, false, "./GeometryTemplate");
	const root = page.locator(".pfpdfdian-preview-container").first();
	const viewport = root.locator(".pfpdfdian-pdf-viewport");
	const reports = [];
	let originalPath, originalBytes;
	for (const [i, margins] of [first, edited].entries()) {
		if (i > 0) {
			await page.evaluate(async css => {
				const { vault } = globalThis.app;
				await vault.adapter.write("GeometryTemplate/vivliostyle.css", css);
			}, getCss(margins));
		}
		const expected = margins.map(mm => mm * cssPerMm);
		let geometry;
		const deadline = Date.now() + 8000;
		do {
			// Resolving the FrameLocator again also covers a reload after the CSS edit.
			geometry = await measureLive(frame).catch(() => undefined);
			if (geometry?.markers.length === 3 && Math.abs(geometry.markers[0].left - expected[3]) < 3) break;
			await new Promise(done => setTimeout(done, 80));
		} while (Date.now() < deadline);
		assert.ok(geometry, "The custom template should keep a live preview after edits");
		const mismatches = [];
		const fullPages = Math.ceil(520 / (297 - margins[0] - margins[2]));
		compareMarkers(geometry, {pages:3 + fullPages, markers:[1,2,3].map(n => ({page:n, left:expected[3], right:expected[1], top:expected[0]})),
			bottoms:Array.from({length:fullPages - 1}, (_, i) => ({page:4+i, bottom:expected[2]}))},
			"custom-" + i, mismatches);
		if (i > 0) {
			await root.getByRole("button", {name:"PDF", exact:true}).click();
			await measurePdfCrop(viewport, reports[0].pdf.markers[0]);
			assert.ok((await readFile(originalPath)).equals(originalBytes), "Template CSS edit rewrote the original PDF");
		}
		const pdfPath = await buildPdf(page, root);
		const pdf = await inspectPdf(pdfPath, resultsDir);
		compareMarkers(geometry, pdf, "custom-pdf-" + i, mismatches);
		if (i === 0) {
			originalPath = pdfPath;
			originalBytes = await readFile(pdfPath);
		}
		await setZoom(root, "Fit content width");
		const crop = await measurePdfCrop(viewport, pdf.markers[0]);
		reports.push({margins, markers:geometry.markers, bottoms:geometry.bottoms, pdf, crop, mismatches});
		await root.getByRole("button", {name:"Live", exact:true}).click();
	}
	return reports;
}

async function checkCustomCover(page, resultsDir) {
	const frame = await openSample(page, "Geometry-custom-cover.md", makeSample("default", true), true, "./GeometryTemplate");
	const title = await checkCoverTitle(frame, "custom");
	const live = await measureLive(frame);
	assert.equal(live.markers[0].page, 2, "Custom Live body must start on page two");
	const root = page.locator(".pfpdfdian-preview-container").first();
	const pdf = await inspectPdf(await buildPdf(page, root), resultsDir, 4);
	// Only the title's glyphs and the three body probes use the marker color.
	const [printedTitle, firstBody] = pdf.markers;
	assert.equal(printedTitle.page, 1, "Custom PDF must paint the cover title on page one");
	assert.equal(firstBody.page, 2, "Custom PDF body must start on page two");
	await root.getByRole("button", { name: "Live", exact: true }).click();
	return { title, liveBodyPage: live.markers[0].page, pdfCoverPage: printedTitle.page, pdfBodyPage: firstBody.page };
}

export async function verifyPrintGeometry(page, referenceDir, resultsDir, runtime) {
	await page.evaluate(command => {
		const plugin = globalThis.app.plugins.plugins.pfpdfdian;
		plugin.settings.pfpdfCommand = command;
		plugin.notifySettingsChanged();
	}, pfpdfCommand());
	const reference = JSON.parse(await readFile(join(referenceDir, "reference.json"), "utf8"));
	const report = { hostVersion:reference.version, runtime, templates:[], mismatches:[] };
	const save = () => writeFile(join(resultsDir, "print-geometry.json"), JSON.stringify(report, null, 2));
	for (const sample of reference.results) {
		const markdown = await readFile(join(referenceDir, sample.name, "Sample.md"), "utf8");
		const frame = await openSample(page, "Geometry-" + sample.name + ".md", markdown, sample.cover);
		const actual = await measureLive(frame);
		const coverTitle = sample.cover ? await checkCoverTitle(frame, sample.name) : undefined;
		const mismatches = [];
		compareMarkers(actual, sample, sample.name, mismatches);
		report.templates.push({name:sample.name, actual:actual.markers, expected:sample.markers, bottoms:actual.bottoms,
			expectedBottoms:sample.bottoms, pages:actual.pages, coverTitle, mismatches});
		report.mismatches.push(...mismatches);
		console.log(sample.name, mismatches.length ? mismatches.join("; ") : "matches host PDF");
		await save();
	}
	report.custom = await checkCustomMargins(page, resultsDir);
	for (const result of report.custom) report.mismatches.push(...result.mismatches);
	await save();
	report.customCover = await checkCustomCover(page, resultsDir);
	await save();
	const ordered = reference.results.find(s => s.name === "default");
	const source = await readFile(join(referenceDir, ordered.name, "Sample.md"), "utf8");
	const frame = await openSample(page, "Geometry-zoom.md", source);
	await checkZoom(page, page.locator(".pfpdfdian-preview-container").first(), frame);
	report.zoomPassed = true;
	report.pdfFit = await checkPdfFit(page, page.locator(".pfpdfdian-preview-container").first(), ordered.markers[0],
		reference.results.find(s => s.name === "compact").markers[0]);
	report.completedAt = new Date().toISOString();
	await save();
	assert.deepEqual(report.mismatches, [], "Live margins differ from host PDF or custom CSS");
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const [output, cli] = process.argv.slice(2);
	assert.ok(output && cli, "Usage: node scripts/e2e/print-geometry.mjs <output directory> <host pfpdf launcher.js>");
	await buildPrintGeometrySamples(resolve(output), resolve(cli));
}
