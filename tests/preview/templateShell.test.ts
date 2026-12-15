// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { collectDocument } from "../../src/core/collector";
import { compileDocumentToPreview } from "../../src/preview/markdownCompiler";
import { inlinePreviewAssets } from "../../src/preview/assetInliner";
import { buildPreviewSrcdoc } from "../../src/preview/iframeBridge";
import { hasUnsupportedPageMargins } from "../../src/preview/templateMarginSupport";

const source = {
	key: "custom",
	html: `<!doctype html><html><head><style media="print">.folio { max-width: 150mm }</style></head>
	<body class="manual"><header data-pfpdf-slot="cover"><h1 data-pfpdf-slot="title"></h1>
	<div data-pfpdf-slot="author"></div></header><main class="folio" data-pfpdf-slot="content"></main></body></html>`,
	css: "@page { margin: 20mm 17mm } @page :left { margin-right: 23mm }",
};

describe("Live template shell", () => {
	it.each([
		"<main></main>",
		'<main data-pfpdf-slot="content"></main><aside data-pfpdf-slot="content"></aside>',
		'<header data-pfpdf-slot="cover"><main data-pfpdf-slot="content"></main></header>',
		'<nav data-pfpdf-slot="toc"><main data-pfpdf-slot="content"></main></nav>',
		'<template data-pfpdf-slot="content"></template>',
		'<textarea data-pfpdf-slot="content"></textarea>',
		'<select data-pfpdf-slot="content"></select>',
	])("rejects an unusable content slot in %s", async body => {
		const file = collectDocument([{ path: "doc.md", content: "# Doc" }], "doc.md", "file");
		const templateSource = { ...source, html: "<html><head></head><body>" + body + "</body></html>" };
		await expect(compileDocumentToPreview(file, { templateSource })).rejects.toThrow('data-pfpdf-slot="content"');
	});

	it.each([
		['<span data-pfpdf-slot="typo"></span>', /unknown.*typo/i],
		['<div data-pfpdf-slot="title"></div>', /duplicate.*title/i],
		['<div data-pfpdf-slot="logo"></div>', /logo.*img/i],
		['<nav data-pfpdf-slot="toc"></nav>', /cover.*toc/i],
	])("rejects invalid template slots in %s", async (tag, reason) => {
		const file = collectDocument([{ path: "doc.md", content: "# Doc" }], "doc.md", "file");
		const templateSource = { ...source, html: source.html.replace("</header>", tag + "</header>") };
		await expect(compileDocumentToPreview(file, { templateSource })).rejects.toThrow(reason);
	});

	it("resolves a note's logo from the note directory when it replaces the template's image", async () => {
		const file = collectDocument([{ path: "notes/doc.md", content: "---\nlogo: ./logo.svg\n---\n# Doc" }], "notes/doc.md", "file");
		const injected = { ...source, html: source.html.replace('<h1 ', '<img data-pfpdf-slot="logo" src="data:image/svg+xml;base64,dGhlbWU="><h1 ') };
		const compiled = await compileDocumentToPreview(file, { templateSource: injected });
		const inlined = await inlinePreviewAssets(compiled, {
			baseDir: file.baseDir, allowExternalResources: false,
			reader: { readText: async () => null, readBinary: async path => path === "notes/logo.svg" ? new TextEncoder().encode("note") : null },
		});
		expect(inlined.headerHtml).toContain('src="data:image/svg+xml;base64,bm90ZQ=="');
		expect(inlined.watchedLocalAssets).toContain("notes/logo.svg");
	});
	it("places patchable source blocks in the template's actual content slot and hydrates its cover", async () => {
		const file = collectDocument([{ path: "manual.md", content: "---\nauthor: [Alice, Bob]\n---\n# Field manual\n\nBody." }], "manual.md", "file");
		const doc = await compileDocumentToPreview(file, { templateSource: source, toc: false });
		const render = (input: typeof doc) => new DOMParser().parseFromString(buildPreviewSrcdoc(input, {
			instanceId: "sample", enableScripts: false, allowExternalResources: false,
		}), "text/html");
		const page = render(doc);
		expect(page.querySelector("[data-pfpdf-template-body]")?.classList.contains("manual")).toBe(true);
		expect(page.querySelector('[data-pfpdf-slot="title"]')?.textContent).toBe("Field manual");
		expect(page.querySelectorAll(".pfpdf-authors .pfpdf-author")).toHaveLength(2);
		expect(page.querySelectorAll("main.folio > #pfpdf-blocks > [data-source-line]")).toHaveLength(2);
		expect(doc.templateCss).toContain("max-width: 150mm");
		const uncovered = render(await compileDocumentToPreview(file, { templateSource: source, cover: false, toc: false }));
		expect(uncovered.querySelector('[data-pfpdf-slot="cover"]')).toBeNull();
		expect(uncovered.querySelector("main.folio #pfpdf-blocks")).toBeTruthy();
	});

	it("reports unsupported per-page geometry but accepts decorative and screen-only page rules", () => {
		expect(hasUnsupportedPageMargins("@page :nth(2n+1) { margin-left: 8mm }")).toBe(true);
		expect(hasUnsupportedPageMargins("@page :nth(2n+1) { background: blue; @bottom-left { margin: 2mm } }")).toBe(false);
		expect(hasUnsupportedPageMargins("@media screen { @page :nth(3) { margin: 12mm } }")).toBe(false);
		expect(hasUnsupportedPageMargins("@page title:first { margin:0 } @page :left { margin: 1in 2in }")).toBe(false);
	});

	it.each([true, false])("hydrates text and line breaks with an explicit TOC slot: %s", async (hasTocSlot) => {
		const markdown = [
			"---",
			"title: 'R&D<BR />A <em>study</em>'",
			"author:",
			"  - |-",
			"    Alice",
			"    Example",
			"  - '<b>Bob</b>'",
			"---",
			"## `<em>API</em>` & Guide",
		].join("\n");
		const file = collectDocument([{ path: "manual.md", content: markdown }], "manual.md", "file");
		const tocSlot = hasTocSlot ? '<aside data-pfpdf-slot="toc">placeholder</aside>' : "";
		const output = await compileDocumentToPreview(file, {
			templateSource: { ...source, html: source.html.replace("<main", tocSlot + "<main") },
		});
		const page = new DOMParser().parseFromString(output.headerHtml, "text/html");
		const title = page.querySelector('[data-pfpdf-slot="title"]');
		expect(title?.textContent).toBe("R&DA <em>study</em>");
		expect(title?.children).toHaveLength(1);
		expect(title?.firstElementChild?.localName).toBe("br");
		const author = page.querySelector('[data-pfpdf-slot="author"]');
		expect(author?.textContent).toBe("AliceExample, <b>Bob</b>");
		expect(author?.querySelectorAll(".pfpdf-author")).toHaveLength(2);
		expect(author?.querySelectorAll(".pfpdf-author > br")).toHaveLength(1);
		expect(author?.querySelector("b")).toBeNull();
		const nav = page.querySelector('nav[role="doc-toc"]');
		expect(nav?.querySelector("li > a")?.textContent).toBe("<em>API</em> & Guide");
		expect(nav?.querySelector("li > a > em")).toBeNull();
		const heading = new DOMParser().parseFromString(output.blocks[0].html, "text/html").querySelector("h2");
		expect(nav?.querySelector("a")?.getAttribute("href")).toBe(`#${heading?.id}`);
		if (hasTocSlot) expect(nav?.parentElement?.getAttribute("data-pfpdf-slot")).toBe("toc");
		else expect(nav?.nextElementSibling?.getAttribute("data-pfpdf-slot")).toBe("content");
	});
});
