// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { collectDocument } from "../../src/core/collector";
import { compileDocumentToPreview } from "../../src/preview/markdownCompiler";
import { installedPreset, templateSource } from "./templateFixture";

describe("compileDocumentToPreview", () => {
	it("keeps the same preview shell when implicit presets are written explicitly", async () => {
		const path = "sample.md";
		const compile = (properties: string) => {
			const content = "---\ntitle: Report\n" + properties + "---\n# Intro";
			return compileDocumentToPreview(collectDocument([{ path, content }], path, "file"), { templateSource });
		};
		const implicit = await compile("");
		const explicit = await compile("template: default\npage_size: A4\ndir: auto\n");
		expect(implicit.shellHash).toBe(explicit.shellHash);
	});

	it("recognizes pfpdf page breaks and preserves ordinary thematic rules", async () => {
		const path = "sample.md";
		const doc = collectDocument([{ path, content: "Before\n\n____\n\nAfter\n\n***\n\n_ _ _" }], path, "file");
		const { blocks } = await compileDocumentToPreview(doc, { templateSource });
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
		const compiled = await compileDocumentToPreview(collected, { templateSource });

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
		const compiled = await compileDocumentToPreview(collected, { templateSource });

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

	it("hydrates the installed pfn cover and compact header with metadata, TOC and confidentiality", async () => {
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

		const pfnCompiled = await compileDocumentToPreview(baseDoc("pfn"), { templateSource: await installedPreset("pfn") });
		expect(pfnCompiled.headerHtml).toContain('class="pfn-cover-center"');
		expect(pfnCompiled.headerHtml).toContain("System Design<br>Specification");
		expect(pfnCompiled.headerHtml).toContain("Jane Doe");
		expect(pfnCompiled.headerHtml).toContain("2026-04-01");
		expect(pfnCompiled.headerHtml).toContain("Engineering Memo");
		expect(pfnCompiled.headerHtml).toContain('src="./logo.png"');
		expect(pfnCompiled.headerHtml).toContain('class="pfn-confidential">Confidential</p>');
		expect(pfnCompiled.headerHtml).toContain('class="pfpdf-toc"');
		expect(pfnCompiled.headerHtml).toContain("Architecture");
		expect(pfnCompiled.headerHtml).toContain("Components");
		expect(pfnCompiled.pageSize).toBe("JIS-B5");

		const compactCompiled = await compileDocumentToPreview(baseDoc("compact"), { templateSource: await installedPreset("compact") });
		expect(compactCompiled.headerHtml).toContain('class="compact-header"');
		expect(compactCompiled.headerHtml).toContain('class="compact-header-confidential">Confidential</p>');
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

		const base = await compileDocumentToPreview(makeDoc({}), { templateSource });
		const paraEdited = await compileDocumentToPreview(
			makeDoc({ para: "Updated plain paragraph text." }),
			{ templateSource },
		);
		expect(paraEdited.shellHash).toBe(base.shellHash);

		const paraInserted = await compileDocumentToPreview(
			makeDoc({ para: "First paragraph.\n\nAnother paragraph." }),
			{ templateSource },
		);
		expect(paraInserted.shellHash).toBe(base.shellHash);

		const scriptEdited = await compileDocumentToPreview(
			makeDoc({ script: "console.log(2);" }),
			{ templateSource },
		);
		expect(scriptEdited.shellHash).not.toBe(base.shellHash);

		const titleEdited = await compileDocumentToPreview(
			makeDoc({ title: "New Title" }),
			{ templateSource },
		);
		expect(titleEdited.shellHash).not.toBe(base.shellHash);

		const templateEdited = await compileDocumentToPreview(
			makeDoc({ template: "academic" }),
			{ templateSource },
		);
		expect(templateEdited.shellHash).not.toBe(base.shellHash);
	});
});
