import { describe, expect, it } from "vitest";
import type { BibEntry } from "../../src/core/bibtex";
import { PFPDF_DIRECTIONS, PFPDF_PAGE_SIZES, PFPDF_TEMPLATE_PRESETS } from "../../src/core/frontmatterPresets";
import { analyzeCursorContext } from "../../src/editor/htmlContext";
import { setLanguage } from "../../src/i18n";
import {
	buildSuggestionsForContext,
	resolveSnippetInsertion,
} from "../../src/editor/suggestProvider";

const SAMPLE_BIB: BibEntry[] = [
	{
		key: "smith2024",
		type: "article",
		fields: {
			title: "Programmable Documents in Practice",
			author: "Alice Smith",
			year: "2024",
		},
		title: "Programmable Documents in Practice",
		author: "Alice Smith",
		year: "2024",
		line: 1,
	},
	{
		key: "smyth2023",
		type: "inproceedings",
		fields: {
			title: "Fast Incremental Preview Systems",
			author: "Bob Smyth",
			year: "2023",
		},
		title: "Fast Incremental Preview Systems",
		author: "Bob Smyth",
		year: "2023",
		line: 8,
	},
	{
		key: "tanaka2025",
		type: "book",
		fields: {
			title: "日本語組版の基礎",
			author: "Taro Tanaka",
			year: "2025",
		},
		title: "日本語組版の基礎",
		author: "Taro Tanaka",
		year: "2025",
		line: 15,
	},
];

describe("suggestProvider — buildSuggestionsForContext", () => {
	it("localizes completion help while retaining the HTML inserted into the note", () => {
		setLanguage("ja-JP");
		try {
			const items = buildSuggestionsForContext(analyzeCursorContext("<scr", 4));
			expect(items.find(item => item.id === "tag:script")).toMatchObject({
				label: "<script>",
				detail: "インラインまたは外部の JavaScript",
				insertText: "<script>$0</script>",
			});
			expect(items.find(item => item.id === "snippet:snippet-script-inline")).toMatchObject({
				label: "<script>…</script>（インライン JavaScript）",
				insertText: "<script>\n  $0\n</script>",
			});
		} finally {
			setLanguage("en");
		}
	});

	it("ranks <script>, <script> Docs as Code snippet, and <section> for <sc", () => {
		const doc = "<sc";
		const ctx = analyzeCursorContext(doc, doc.length);
		const items = buildSuggestionsForContext(ctx);

		const scriptTagIdx = items.findIndex(
			(i) => i.kind === "html-tag" && i.label === "<script>",
		);
		const scriptSnippetIdx = items.findIndex(
			(i) => i.kind === "html-snippet" && i.insertText.includes("<script>"),
		);
		const sectionTagIdx = items.findIndex(
			(i) => i.kind === "html-tag" && i.label === "<section>",
		);

		expect(scriptTagIdx).toBeGreaterThanOrEqual(0);
		expect(scriptSnippetIdx).toBeGreaterThanOrEqual(0);
		expect(sectionTagIdx).toBeGreaterThanOrEqual(0);
		// Prefix matches (<script> and its snippet) must rank before subsequence match (<section>)
		expect(scriptTagIdx).toBeLessThan(sectionTagIdx);
		expect(scriptSnippetIdx).toBeLessThan(sectionTagIdx);
	});

	it("suggests innermost closing tag first for </ inside <div><section>", () => {
		const doc = "<div><section></";
		const ctx = analyzeCursorContext(doc, doc.length);
		const items = buildSuggestionsForContext(ctx);

		expect(items.length).toBeGreaterThanOrEqual(2);
		expect(items[0].label).toBe("</section>");
		expect(items[1].label).toBe("</div>");
	});

	it("suggests tag-specific attribute `width` before generic attributes inside <canvas w", () => {
		const doc = "<canvas w";
		const ctx = analyzeCursorContext(doc, doc.length);
		const items = buildSuggestionsForContext(ctx);

		expect(items.length).toBeGreaterThan(0);
		expect(items[0].label).toBe("width");
	});

	it("suggests attribute values inside <script type=\"mod", () => {
		const doc = '<script type="mod';
		const ctx = analyzeCursorContext(doc, doc.length);
		const items = buildSuggestionsForContext(ctx);

		expect(items[0]?.label).toBe("module");
	});

	it("suggests pfpdf frontmatter keys and enum values inside raw YAML", () => {
		const docKey = "---\ntitle: Doc\ntemp\n---\n";
		const ctxKey = analyzeCursorContext(docKey, docKey.indexOf("temp") + 4);
		const keyItems = buildSuggestionsForContext(ctxKey);
		expect(keyItems[0]?.label).toBe("template");

		const docSize = "---\npage_size: JIS\n---\n";
		const ctxSize = analyzeCursorContext(docSize, docSize.indexOf("JIS") + 3);
		const sizeItems = buildSuggestionsForContext(ctxSize);
		expect(sizeItems.map((i) => i.label)).toEqual(
			expect.arrayContaining(["JIS-B4", "JIS-B5"]),
		);
	});

	it.each([
		["template", PFPDF_TEMPLATE_PRESETS, "default"],
		["page_size", PFPDF_PAGE_SIZES, "A4"],
		["dir", PFPDF_DIRECTIONS, "auto"],
	] as const)("suggests all %s presets once with the default first", (key, presets, first) => {
		const doc = "---\n" + key + ": \n---\n";
		const ctx = analyzeCursorContext(doc, doc.indexOf(": ") + 2);
		const labels = buildSuggestionsForContext(ctx).map(item => item.label);
		expect(labels[0]).toBe(first);
		expect(labels.sort()).toEqual([...presets].sort());
	});

	it("suggests matching BibTeX entries with title/author details inside \\cite{sm", () => {
		const doc = "According to \\cite{sm";
		const ctx = analyzeCursorContext(doc, doc.length);
		const items = buildSuggestionsForContext(ctx, { bibEntries: SAMPLE_BIB });

		expect(items.map((i) => i.label)).toEqual(["smith2024", "smyth2023"]);
		expect(items[0].detail).toContain("Alice Smith");
		expect(items[0].detail).toContain("Programmable Documents in Practice");
	});

	it("returns [] outside valid trigger contexts (code fence, math, plain prose)", () => {
		const fence = "```html\n<div\n```";
		expect(
			buildSuggestionsForContext(
				analyzeCursorContext(fence, fence.indexOf("<div") + 4),
			),
		).toEqual([]);

		const math = "$a < b$";
		expect(
			buildSuggestionsForContext(analyzeCursorContext(math, 4)),
		).toEqual([]);

		const prose = "Just plain markdown text";
		expect(
			buildSuggestionsForContext(analyzeCursorContext(prose, prose.length)),
		).toEqual([]);
	});

	it("resolves $0 cursor placeholder cleanly", () => {
		const resolved = resolveSnippetInsertion("<script>\n  $0\n</script>");
		expect(resolved.text).toBe("<script>\n  \n</script>");
		expect(resolved.cursorOffset).toBe("<script>\n  ".length);
	});
});
