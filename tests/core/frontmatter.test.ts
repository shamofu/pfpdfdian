import { describe, expect, it } from "vitest";
import { fnv1aHash } from "../../src/core/hash";
import {
	PFPDF_ALLOWED_KEYS,
	PFPDF_DIRECTIONS,
	PFPDF_FRONTMATTER_KEYS,
	PFPDF_PAGE_SIZES,
	PFPDF_TEMPLATE_PRESETS,
	parseFrontMatter,
	validateFrontMatter,
} from "../../src/core/frontmatter";

describe("fnv1aHash", () => {
	it("produces deterministic 64-bit hex hashes sensitive to small changes and Unicode", () => {
		const a1 = fnv1aHash("hello world");
		const a2 = fnv1aHash("hello world");
		const b = fnv1aHash("hello world!");
		const ja1 = fnv1aHash("日本語のドキュメント");
		const ja2 = fnv1aHash("日本語のドキュメン卜");

		expect(a1).toBe(a2);
		expect(a1).toMatch(/^[0-9a-f]{16}$/);
		expect(a1).not.toBe(b);
		expect(ja1).toMatch(/^[0-9a-f]{16}$/);
		expect(ja1).not.toBe(ja2);
	});
});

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

describe("validateFrontMatter", () => {
	it("returns zero diagnostics for ordinary Obsidian notes when isEligible is false", () => {
		const md = [
			"---",
			"tags:",
			"  - daily",
			"  - project",
			"aliases:",
			"  - My Note",
			"cssclasses: wide",
			"---",
			"Just a regular Obsidian note.",
		].join("\n");

		const parsed = parseFrontMatter(md);

		const diags = validateFrontMatter(parsed, {
			filePath: "notes/daily.md",
			isEligible: false,
			isNonFirstInFolder: false,
		});
		expect(diags).toEqual([]);
	});

	it("silently allows unknown Obsidian keys even on eligible pfpdf documents", () => {
		const md = [
			"---",
			"title: Research Spec",
			"template: technical",
			"tags: [spec, pfpdf]",
			"aliases: [Spec]",
			"cssclasses: [clean]",
			"custom_prop: 123",
			"---",
			"# Overview",
		].join("\n");

		const parsed = parseFrontMatter(md);
		const diags = validateFrontMatter(parsed, {
			filePath: "docs/spec.md",
			isEligible: true,
			isNonFirstInFolder: false,
		});
		expect(diags).toEqual([]);
	});

	it("flags missing title, invalid page_size, invalid dir, non-boolean toc/confidential, and unresolved bibliography", () => {
		const md = [
			"---",
			"template: default",
			"page_size: A99",
			"dir: sideways",
			"toc: \"yes\"",
			"confidential: 1",
			"bibliography:",
			"  - ./existing.bib",
			"  - ./missing.bib",
			"---",
			"# Content",
		].join("\n");

		const parsed = parseFrontMatter(md);
		const diags = validateFrontMatter(parsed, {
			filePath: "paper/main.md",
			isEligible: true,
			isNonFirstInFolder: false,
			bibliographyExists: (rel) => rel === "./existing.bib",
		});

		expect(
			diags.some((d) => d.severity === "warning" && /title/i.test(d.message)),
		).toBe(true);
		expect(
			diags.some(
				(d) =>
					d.severity === "error" &&
					/page_size/i.test(d.message) &&
					d.line === 3,
			),
		).toBe(true);
		expect(
			diags.some(
				(d) =>
					d.severity === "error" && /dir/i.test(d.message) && d.line === 4,
			),
		).toBe(true);
		expect(
			diags.some(
				(d) =>
					d.severity === "error" && /toc/i.test(d.message) && d.line === 5,
			),
		).toBe(true);
		expect(
			diags.some(
				(d) =>
					d.severity === "error" &&
					/confidential/i.test(d.message) &&
					d.line === 6,
			),
		).toBe(true);
		expect(
			diags.some(
				(d) =>
					d.severity === "warning" &&
					d.message.includes("./missing.bib"),
			),
		).toBe(true);
		expect(
			diags.some((d) => d.message.includes("./existing.bib")),
		).toBe(false);
	});

	it("accepts template presets, logo=false, and explicit CSS page_size dimensions", () => {
		const cases = [
			{
				template: "technical",
				page_size: "210mm 297mm",
				logo: "false",
			},
			{
				template: "pfn",
				page_size: "8.5in 11in",
				logo: "./assets/logo.svg",
			},
			{
				template: "book",
				page_size: "A4 landscape",
				logo: "false",
			},
		];

		for (const c of cases) {
			const md = [
				"---",
				"title: Valid Doc",
				`template: ${c.template}`,
				`page_size: ${c.page_size}`,
				`logo: ${c.logo}`,
				"---",
				"Body",
			].join("\n");
			const parsed = parseFrontMatter(md);
			const diags = validateFrontMatter(parsed, {
				filePath: "doc.md",
				isEligible: true,
				isNonFirstInFolder: false,
			});
			expect(diags).toEqual([]);
		}

		const badTemplateMd = "---\ntitle: X\ntemplate: nonexistent_preset\n---\nBody";
		const badDiags = validateFrontMatter(parseFrontMatter(badTemplateMd), {
			filePath: "doc.md",
			isEligible: true,
			isNonFirstInFolder: false,
		});
		expect(
			badDiags.some(
				(d) => d.severity === "error" && /template/i.test(d.message),
			),
		).toBe(true);
	});

	it.each(["./theme", "git::https://example.com/theme.git"])("directs document template %s to the plugin controls", (value) => {
		const diagnostics = validateFrontMatter(parseFrontMatter("---\ntemplate: " + value + "\n---\nBody"), {
			filePath: "book/02_ch.md", isEligible: true, isNonFirstInFolder: true,
		});
		expect(diagnostics).toMatchObject([{ severity: "error", line: 2, message: expect.stringContaining("preview header") }]);
	});

	it("accepts chapter front matter and suppresses a missing title warning on later chapters", () => {
		const withFm = "---\ntitle: Chapter 2\n---\n## Chapter 2";
		const diagsWithFm = validateFrontMatter(parseFrontMatter(withFm), {
			filePath: "book/02_ch.md",
			isEligible: true,
			isNonFirstInFolder: true,
		});

		expect(diagsWithFm).toEqual([]);

		const withoutFm = "## Chapter 2\nPlain markdown body.";
		const diagsWithoutFm = validateFrontMatter(parseFrontMatter(withoutFm), {
			filePath: "book/02_ch.md",
			isEligible: true,
			isNonFirstInFolder: true,
		});
		expect(diagsWithoutFm).toEqual([]);
	});

	it("reports YAML parse errors when eligible and handles empty or unclosed fences cleanly", () => {
		const brokenYaml = "---\ntitle: [unclosed\n---\nBody";
		const parsedBroken = parseFrontMatter(brokenYaml);
		expect(parsedBroken.hasFrontMatter).toBe(true);
		expect(parsedBroken.parseError).not.toBeNull();
		expect(parsedBroken.parseError?.line).toBe(2);

		expect(
			validateFrontMatter(parsedBroken, {
				filePath: "broken.md",
				isEligible: false,
				isNonFirstInFolder: false,
			}),
		).toEqual([]);

		const eligibleBroken = validateFrontMatter(parsedBroken, {
			filePath: "broken.md",
			isEligible: true,
			isNonFirstInFolder: false,
		});
		expect(eligibleBroken).toHaveLength(1);
		expect(eligibleBroken[0]?.severity).toBe("error");

		const unclosed = "---\nJust a thematic break followed by text";
		const parsedUnclosed = parseFrontMatter(unclosed);
		expect(parsedUnclosed.hasFrontMatter).toBe(false);
		expect(parsedUnclosed.body).toBe(unclosed);

		const emptyFm = "---\r\n---\r\nBody";
		const parsedEmpty = parseFrontMatter(emptyFm);
		expect(parsedEmpty.hasFrontMatter).toBe(true);
		expect(parsedEmpty.bodyStartLine).toBe(3);
		expect(parsedEmpty.body).toBe("Body");

		const badLogoAndBib = "---\ntitle: Doc\nlogo: true\nbibliography: []\n---\nBody";
		const diags = validateFrontMatter(parseFrontMatter(badLogoAndBib), {
			filePath: "doc.md",
			isEligible: true,
			isNonFirstInFolder: false,
		});
		expect(diags.some((d) => d.severity === "error" && /logo/i.test(d.message))).toBe(true);
		expect(
			diags.some((d) => d.severity === "error" && /bibliography/i.test(d.message)),
		).toBe(true);
	});

	it("treats empty-string and null pfpdf front matter values as unset without false errors", () => {
		const md = [
			"---",
			'title: "Valid Title"',
			'author: ""',
			"date:",
			'series: "   "',
			'template: ""',
			"page_size:",
			'lang: ""',
			'dir: ""',
			"toc:",
			'confidential: ""',
			'logo: ""',
			'bibliography: ""',
			"---",
			"# Content",
		].join("\n");

		const parsed = parseFrontMatter(md);
		const diags = validateFrontMatter(parsed, {
			filePath: "docs/blank-values.md",
			isEligible: true,
			isNonFirstInFolder: false,
			bibliographyExists: () => false,
		});
		expect(diags).toEqual([]);

		// Mixed bibliography array ignores blank entries while still validating real ones
		const mixedBib = [
			"---",
			"title: Mixed Bib",
			"bibliography:",
			"  - ./existing.bib",
			'  - ""',
			"---",
			"Body",
		].join("\n");
		const mixedDiags = validateFrontMatter(parseFrontMatter(mixedBib), {
			filePath: "docs/mixed.md",
			isEligible: true,
			isNonFirstInFolder: false,
			bibliographyExists: (rel) => rel === "./existing.bib",
		});
		expect(mixedDiags).toEqual([]);
	});
});
