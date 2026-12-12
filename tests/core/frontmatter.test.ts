import { describe, expect, it } from "vitest";
import { parseFrontMatter } from "../../src/core/frontmatter";

describe("parseFrontMatter", () => {
	it("parses valid pfpdf front matter with LF line endings and exact offsets", () => {
		const md = [
			"---",
			"title: Technical Report<br>2026",
			"author: Alice",
			"template: academic",
			"page_size: A4",
			"toc: true",
			"confidential: false",
			"dir: auto",
			"bibliography: ./refs.bib",
			"---",
			"# Introduction",
			"Body text.",
		].join("\n");

		const parsed = parseFrontMatter(md);
		expect(parsed.hasFrontMatter).toBe(true);
		expect(parsed.parseError).toBeNull();
		expect(parsed.bodyStartLine).toBe(11);
		expect(md.slice(parsed.rawEndOffset)).toBe("# Introduction\nBody text.");
		expect(parsed.body).toBe("# Introduction\nBody text.");
		expect(parsed.fields.title).toBe("Technical Report<br>2026");
		expect(parsed.fields.template).toBe("academic");
		expect(parsed.fields.page_size).toBe("A4");
		expect(parsed.fields.toc).toBe(true);
		expect(parsed.fields.confidential).toBe(false);
		expect(parsed.fields.dir).toBe("auto");
		expect(parsed.fields.bibliography).toEqual(["./refs.bib"]);
		expect(parsed.keyRanges.template?.line).toBe(4);
	});

	it("handles Windows CRLF line endings with exact line numbers and offsets", () => {
		const md = [
			"---",
			"title: 日本語レポート",
			"template: pfn",
			"page_size: JIS-B5",
			"---",
			"# はじめに",
			"本文です。",
		].join("\r\n");

		const parsed = parseFrontMatter(md);
		expect(parsed.hasFrontMatter).toBe(true);
		expect(parsed.parseError).toBeNull();
		expect(parsed.bodyStartLine).toBe(6);
		expect(md.slice(parsed.rawEndOffset)).toBe("# はじめに\r\n本文です。");
		expect(parsed.keyRanges.title?.line).toBe(2);
		expect(parsed.keyRanges.template?.line).toBe(3);
		expect(parsed.keyRanges.page_size?.line).toBe(4);

		const titleRange = parsed.keyRanges.title!;
		expect(md.slice(titleRange.from, titleRange.to)).toContain("title");
	});

	it("returns hasFrontMatter=false for plain markdown without front matter", () => {
		const md = "# Plain note\nNo front matter here.";
		const parsed = parseFrontMatter(md);

		expect(parsed.hasFrontMatter).toBe(false);
		expect(parsed.bodyStartLine).toBe(1);
		expect(parsed.rawEndOffset).toBe(0);
		expect(parsed.body).toBe(md);
	});

	it("omits empty or whitespace-only string values from extracted fields", () => {
		const md = [
			"---",
			'title: ""',
			'author: "   "',
			'date: ""',
			'series: "  "',
			'template: ""',
			'lang: " "',
			'page_size: ""',
			'logo: ""',
			"---",
			"# Body",
		].join("\n");

		const parsed = parseFrontMatter(md);
		expect(parsed.hasFrontMatter).toBe(true);
		expect(parsed.parseError).toBeNull();
		expect(parsed.fields).toEqual({});
	});
});
