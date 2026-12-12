import { describe, expect, it } from "vitest";
import { parseFrontMatter } from "../../src/core/frontmatter";
import { validateFrontMatter } from "../../src/core/frontmatterValidation";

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
