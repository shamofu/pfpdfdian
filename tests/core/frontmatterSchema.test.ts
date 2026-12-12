import { describe, expect, it } from "vitest";
import { PFPDF_ALLOWED_KEYS, PFPDF_FRONTMATTER_KEYS } from "../../src/core/frontmatterSchema";
import { PFPDF_DIRECTIONS, PFPDF_PAGE_SIZES, PFPDF_TEMPLATE_PRESETS } from "../../src/core/frontmatterPresets";

describe("parseFrontMatter", () => {
	it("exports canonical pfpdf schema constants", () => {
		expect(PFPDF_TEMPLATE_PRESETS).toEqual([
			"default",
			"academic",
			"book",
			"compact",
			"notebook",
			"pfn",
			"technical",
		]);
		expect(PFPDF_PAGE_SIZES).toEqual([
			"A3", "A4", "A5", "JIS-B4", "JIS-B5", "ISO-B4", "ISO-B5", "Letter", "Legal",
		]);
		expect(PFPDF_DIRECTIONS).toEqual(["ltr", "rtl", "auto"]);
		expect(PFPDF_FRONTMATTER_KEYS).toContain("bibliography");
		expect(PFPDF_FRONTMATTER_KEYS).toContain("confidential");
		expect(PFPDF_ALLOWED_KEYS).toEqual([
			"title",
			"author",
			"series",
			"subtitle",
			"date",
			"page_size",
			"confidential",
			"lang",
			"dir",
			"bibliography",
			"template",
			"toc",
			"cover",
			"logo",
			"slides",
			"section_covers",
			"slide_font_size",
		]);
	});
});
