import { describe, expect, it, vi } from "vitest";
import { parseBibtex } from "../../src/core/bibtex";
import { collectDocument } from "../../src/core/collector";
import { PFPDF_TEMPLATE_PRESETS } from "../../src/core/frontmatter";
import {
	compileDocumentToPreview,
	createPreviewRenderCache,
} from "../../src/preview/markdownCompiler";
import {
	getTemplatePresetCss,
	resolvePageDimensions,
} from "../../src/preview/templateStyles";

describe("templateStyles", () => {
	it("resolves all standard pfpdf page sizes, landscape mode, and custom CSS dimensions", () => {
		expect(resolvePageDimensions("A3")).toMatchObject({ width: "297mm", height: "420mm" });
		expect(resolvePageDimensions("A4")).toMatchObject({ width: "210mm", height: "297mm" });
		expect(resolvePageDimensions("A5")).toMatchObject({ width: "148mm", height: "210mm" });
		expect(resolvePageDimensions("JIS-B4")).toMatchObject({ width: "257mm", height: "364mm" });
		expect(resolvePageDimensions("JIS-B5")).toMatchObject({ width: "182mm", height: "257mm" });
		expect(resolvePageDimensions("ISO-B4")).toMatchObject({ width: "250mm", height: "353mm" });
		expect(resolvePageDimensions("ISO-B5")).toMatchObject({ width: "176mm", height: "250mm" });
		expect(resolvePageDimensions("Letter")).toMatchObject({ width: "8.5in", height: "11in" });
		expect(resolvePageDimensions("Legal")).toMatchObject({ width: "8.5in", height: "14in" });
		expect(resolvePageDimensions("A4 landscape")).toMatchObject({
			width: "297mm",
			height: "210mm",
		});
		expect(resolvePageDimensions("180mm 240mm")).toMatchObject({
			width: "180mm",
			height: "240mm",
			widthMm: 180,
			heightMm: 240,
		});
	});

	it("returns distinct CSS presets for all 7 pfpdf templates honoring page_size", () => {
		const rendered = new Set<string>();
		for (const preset of PFPDF_TEMPLATE_PRESETS) {
			const css = getTemplatePresetCss(preset, "JIS-B5");
			expect(css).toContain("--pfpdf-page-width: 182mm;");
			expect(css).toContain("--pfpdf-page-height: 257mm;");
			expect(css).toContain(`pfpdf template: ${preset}`);
			rendered.add(css);
		}
		expect(rendered.size).toBe(7);
	});
});

describe("compileDocumentToPreview", () => {
	it("keeps the same preview shell when implicit presets are written explicitly", async () => {
		const path = "sample.md";
		const compile = (properties: string) => {
			const content = "---\ntitle: Report\n" + properties + "---\n# Intro";
			return compileDocumentToPreview(collectDocument([{ path, content }], path, "file"));
		};
		const implicit = await compile("");
		const explicit = await compile("template: default\npage_size: A4\ndir: auto\n");
		expect(implicit.shellHash).toBe(explicit.shellHash);
	});

	it("recognizes pfpdf page breaks and preserves ordinary thematic rules", async () => {
		const path = "sample.md";
		const doc = collectDocument([{ path, content: "Before\n\n____\n\nAfter\n\n***\n\n_ _ _" }], path, "file");
		const { blocks } = await compileDocumentToPreview(doc);
		expect(blocks.filter(block => block.html.includes("data-pfpdf-page-break"))).toHaveLength(1);
		expect(blocks.filter(block => block.html.includes("<hr"))).toHaveLength(2);
	});

	it("renders GFM tables, lists, code blocks, raw HTML, style, and script into block-indexed entries with accurate source lines", async () => {
		const markdown = [
			"---",
			"title: Report",
			"toc: false",
			"---",
			"# Intro",
			"",
			"これは**「重要」**な段落です。",
			"",
			"| Key | Value |",
			"| --- | --- |",
			"| A | 1 |",
			"",
			"- item 1",
			"- item 2",
			"",
			"```ts",
			"const x = 1;",
			"```",
			"",
			"<style>.custom { color: red; }</style>",
			"",
			'<div id="box"></div>',
			"<script>document.getElementById('box').textContent = 'ok';</script>",
		].join("\n");

		const collected = collectDocument(
			[{ path: "docs/report.md", content: markdown }],
			"docs/report.md",
			"file",
		);
		const compiled = await compileDocumentToPreview(collected, {});

		expect(compiled.blocks.length).toBeGreaterThanOrEqual(7);
		expect(compiled.hasScripts).toBe(true);

		const heading = compiled.blocks[0];
		expect(heading.sourceFile).toBe("docs/report.md");
		expect(heading.startLine).toBe(5);
		expect(heading.html).toContain('data-pfpdf-block-id="');
		expect(heading.html).toContain('data-source-file="docs/report.md"');
		expect(heading.html).toContain('data-source-line="5"');

		const jaPara = compiled.blocks[1];
		expect(jaPara.startLine).toBe(7);
		expect(jaPara.html).toContain("<strong>「重要」</strong>");
		expect(jaPara.hasScriptOrStyle).toBe(false);

		const tableBlock = compiled.blocks[2];
		expect(tableBlock.startLine).toBe(9);
		expect(tableBlock.endLine).toBe(11);
		expect(tableBlock.html).toContain("<table>");

		const styleBlock = compiled.blocks.find((b) => b.html.includes("<style>"));
		expect(styleBlock).toBeDefined();
		expect(styleBlock!.hasScriptOrStyle).toBe(true);

		const scriptBlock = compiled.blocks.find((b) => b.html.includes("<script>"));
		expect(scriptBlock).toBeDefined();
		expect(scriptBlock!.hasScriptOrStyle).toBe(true);
		expect(scriptBlock!.html).toContain("document.getElementById('box').textContent = 'ok';");
	});

	it("preserves Obsidian ![[...]] syntax without expanding embeds and maps folder-merge lines accurately", async () => {
		const f1 = [
			"---",
			"title: Multi Chapter",
			"toc: false",
			"---",
			"# Chapter 1",
			"",
			"Keep ![[obsidian-embed.png]] raw.",
		].join("\r\n");
		const f2 = ["# Chapter 2", "", "Second chapter body."].join("\r\n");

		const collected = collectDocument(
			[
				{ path: "book/01_ch1.md", content: f1 },
				{ path: "book/02_ch2.md", content: f2 },
			],
			"book/02_ch2.md",
			"folder",
		);
		const compiled = await compileDocumentToPreview(collected, {});

		const embedBlock = compiled.blocks.find((b) =>
			b.html.includes("![[obsidian-embed.png]]"),
		);
		expect(embedBlock).toBeDefined();
		expect(embedBlock!.sourceFile).toBe("book/01_ch1.md");
		expect(embedBlock!.startLine).toBe(7);

		const ch2Heading = compiled.blocks.find((b) => b.html.includes("Chapter 2"));
		expect(ch2Heading).toBeDefined();
		expect(ch2Heading!.sourceFile).toBe("book/02_ch2.md");
		expect(ch2Heading!.startLine).toBe(1);
	});

	it("renders MathJax and Mermaid via injectable async renderers with LRU memoization", async () => {
		const markdown = [
			"Inline $E = mc^2$ formula.",
			"",
			"$$",
			"\\sum_{i=1}^n i = \\frac{n(n+1)}{2}",
			"$$",
			"",
			"```mermaid",
			"graph LR",
			"  A --> B",
			"```",
			"",
			"Trailing paragraph line.",
		].join("\n");

		const collected = collectDocument(
			[{ path: "math.md", content: markdown }],
			"math.md",
			"file",
		);

		const renderMath = vi.fn(async (tex: string, display: boolean) => {
			return `<mjx-container display="${display}">${tex}</mjx-container>`;
		});
		const renderMermaid = vi.fn(async (code: string, id: string) => {
			return `<svg data-mermaid-id="${id}">${code.trim()}</svg>`;
		});

		const cache = createPreviewRenderCache(16);
		const first = await compileDocumentToPreview(collected, {
			renderMath,
			renderMermaid,
			cache,
		});

		const trailing = first.blocks[first.blocks.length - 1];
		expect(trailing.startLine).toBe(12);
		expect(trailing.html).toContain("Trailing paragraph line.");

		expect(renderMath).toHaveBeenCalledTimes(2);
		expect(renderMath).toHaveBeenCalledWith("E = mc^2", false);
		expect(renderMath).toHaveBeenCalledWith(
			"\\sum_{i=1}^n i = \\frac{n(n+1)}{2}",
			true,
		);
		expect(renderMermaid).toHaveBeenCalledTimes(1);

		const allHtml = first.blocks.map((b) => b.html).join("\n");
		expect(allHtml).toContain('<mjx-container display="false">E = mc^2</mjx-container>');
		expect(allHtml).toContain('<mjx-container display="true">\\sum_{i=1}^n i = \\frac{n(n+1)}{2}</mjx-container>');
		expect(allHtml).toContain("<svg data-mermaid-id=");

		// Second compile with identical content must hit LRU cache
		await compileDocumentToPreview(collected, {
			renderMath,
			renderMermaid,
			cache,
		});
		expect(renderMath).toHaveBeenCalledTimes(2);
		expect(renderMermaid).toHaveBeenCalledTimes(1);

		// Also verify implicit per-renderer LRU cache when no explicit cache object is passed
		const renderMathImplicit = vi.fn(async (tex: string) => `<math>${tex}</math>`);
		await compileDocumentToPreview(collected, { renderMath: renderMathImplicit });
		await compileDocumentToPreview(collected, { renderMath: renderMathImplicit });
		expect(renderMathImplicit).toHaveBeenCalledTimes(2);
	});

	it("resolves \\cite{k1, k2} into numbered links and appends References HTML in footerHtml", async () => {
		const bib = parseBibtex(`
@article{smith2024,
  author = {Alice Smith},
  title = {Fast Previews},
  journal = {Docs Journal},
  year = {2024}
}
@book{tanaka2025,
  author = {Taro Tanaka},
  title = {日本語組版入門},
  publisher = {Tech Press},
  year = {2025}
}
`);
		const markdown = [
			"See \\cite{smith2024, tanaka2025} and again \\cite{smith2024}.",
			"",
			"Missing \\cite{unknown999} and raw `\\cite{smith2024}`.",
		].join("\n");

		const collected = collectDocument(
			[{ path: "paper.md", content: markdown }],
			"paper.md",
			"file",
		);
		const compiled = await compileDocumentToPreview(collected, { bibEntries: bib });

		expect(compiled.blocks[0].html).toContain('href="#pfpdf-ref-smith2024">1</a>');
		expect(compiled.blocks[0].html).toContain('href="#pfpdf-ref-tanaka2025">2</a>');
		expect(compiled.blocks[0].html).toContain("[<a");
		expect(compiled.blocks[1].html).toContain("pfpdf-citation-missing");
		expect(compiled.blocks[1].html).toContain("<code>\\cite{smith2024}</code>");

		expect(compiled.footerHtml).toContain("References");
		expect(compiled.footerHtml).toContain('id="pfpdf-ref-smith2024"');
		expect(compiled.footerHtml).toContain("Fast Previews");
		expect(compiled.footerHtml).toContain('id="pfpdf-ref-tanaka2025"');
		expect(compiled.footerHtml).toContain("日本語組版入門");
		expect(
			compiled.diagnostics.some(
				(d) => d.source === "citation" && d.message.includes("unknown999"),
			),
		).toBe(true);
	});

	it("generates cover (with <br> in title), TOC, and confidential badge, and omits cover for compact template", async () => {
		const baseDoc = (template: string) =>
			collectDocument(
				[
					{
						path: "report.md",
						content: [
							"---",
							'title: "System Design<br>Specification"',
							"author: Jane Doe",
							"date: 2026-04-01",
							"series: Engineering Memo",
							"logo: ./logo.png",
							`template: ${template}`,
							"toc: true",
							"confidential: true",
							"page_size: JIS-B5",
							"---",
							"# Architecture",
							"",
							"## Components",
							"",
							"Body text.",
						].join("\n"),
					},
				],
				"report.md",
				"file",
			);

		const pfnCompiled = await compileDocumentToPreview(baseDoc("pfn"), {});
		expect(pfnCompiled.headerHtml).toContain('class="pfpdf-cover"');
		expect(pfnCompiled.headerHtml).toContain("System Design<br>Specification");
		expect(pfnCompiled.headerHtml).toContain("Jane Doe");
		expect(pfnCompiled.headerHtml).toContain("2026-04-01");
		expect(pfnCompiled.headerHtml).toContain("Engineering Memo");
		expect(pfnCompiled.headerHtml).toContain('src="./logo.png"');
		expect(pfnCompiled.headerHtml).toContain('class="pfpdf-confidential-badge"');
		expect(pfnCompiled.headerHtml).toContain('class="pfpdf-toc"');
		expect(pfnCompiled.headerHtml).toContain("Architecture");
		expect(pfnCompiled.headerHtml).toContain("Components");
		expect(pfnCompiled.pageSize).toBe("JIS-B5");

		const compactCompiled = await compileDocumentToPreview(baseDoc("compact"), {});
		expect(compactCompiled.headerHtml).not.toContain('class="pfpdf-cover"');
		expect(compactCompiled.headerHtml).toContain('class="pfpdf-confidential-badge"');
		expect(compactCompiled.headerHtml).toContain('class="pfpdf-toc"');
	});

	it("keeps shellHash stable on plain paragraph edits and changes it when script, style, front matter, or template change", async () => {
		const makeDoc = (opts: {
			title?: string;
			template?: string;
			para?: string;
			script?: string;
		}) =>
			collectDocument(
				[
					{
						path: "doc.md",
						content: [
							"---",
							`title: ${opts.title ?? "Doc"}`,
							`template: ${opts.template ?? "default"}`,
							"toc: false",
							"---",
							opts.para ?? "First paragraph.",
							"",
							`<script>${opts.script ?? "console.log(1);"}</script>`,
						].join("\n"),
					},
				],
				"doc.md",
				"file",
			);

		const base = await compileDocumentToPreview(makeDoc({}), {});
		const paraEdited = await compileDocumentToPreview(
			makeDoc({ para: "Updated plain paragraph text." }),
			{},
		);
		expect(paraEdited.shellHash).toBe(base.shellHash);

		const paraInserted = await compileDocumentToPreview(
			makeDoc({ para: "First paragraph.\n\nAnother paragraph." }),
		);
		expect(paraInserted.shellHash).toBe(base.shellHash);

		const scriptEdited = await compileDocumentToPreview(
			makeDoc({ script: "console.log(2);" }),
			{},
		);
		expect(scriptEdited.shellHash).not.toBe(base.shellHash);

		const titleEdited = await compileDocumentToPreview(
			makeDoc({ title: "New Title" }),
			{},
		);
		expect(titleEdited.shellHash).not.toBe(base.shellHash);

		const templateEdited = await compileDocumentToPreview(
			makeDoc({ template: "academic" }),
			{},
		);
		expect(templateEdited.shellHash).not.toBe(base.shellHash);
	});
});
