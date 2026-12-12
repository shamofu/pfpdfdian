import { describe, expect, it } from "vitest";
import {
	needsPfpdfFrontMatterSanitization,
	sanitizeMarkdownForPfpdfBuild,
} from "../../src/pdf/buildInputSanitizer";
import { makeTempDir } from "./tempDirectory";

describe("buildInputSanitizer — front matter detection and rewriting", () => {
	it("detects empty front matter and blank/null pfpdf keys while skipping valid documents", () => {
		expect(needsPfpdfFrontMatterSanitization("# Plain Markdown\nBody")).toBe(
			false,
		);
		expect(
			needsPfpdfFrontMatterSanitization(
				[
					"---",
					"title: Valid Doc",
					"template: academic",
					"toc: false",
					"confidential: false",
					"logo: false",
					"tags: []",
					"---",
					"# Heading",
				].join("\n"),
			),
		).toBe(false);

		// Empty front matter variants
		expect(needsPfpdfFrontMatterSanitization("---\n---\n# Body")).toBe(true);
		expect(needsPfpdfFrontMatterSanitization("---\r\n   \r\n---\r\n# Body")).toBe(
			true,
		);
		expect(
			needsPfpdfFrontMatterSanitization("\uFEFF---\n# comment only\n---\nBody"),
		).toBe(true);
		expect(needsPfpdfFrontMatterSanitization("---\n...\nBody")).toBe(true);

		// Blank / null values on pfpdf keys
		const blankCases = [
			'---\ntitle: ""\n---\nBody',
			"---\ntitle:\n---\nBody",
			'---\ntemplate: ""\n---\nBody',
			"---\ntemplate:\n---\nBody",
			'---\npage_size: "   "\n---\nBody',
			'---\nlang: ""\n---\nBody',
			'---\ndir: ""\n---\nBody',
			'---\nlogo: ""\n---\nBody',
			'---\nbibliography: ""\n---\nBody',
			"---\nbibliography: []\n---\nBody",
			'---\nbibliography:\n  - ./refs.bib\n  - ""\n---\nBody',
			"---\nauthor:\n---\nBody",
			'---\nauthor:\n  - ""\n---\nBody',
			'---\ntoc: ""\n---\nBody',
			"---\nconfidential:\n---\nBody",
			'---\ncover: ""\n---\nBody',
			'---\nslides: ""\n---\nBody',
			"---\nsection_covers:\n---\nBody",
			'---\nsubtitle: ""\n---\nBody',
			'---\nslide_font_size: ""\n---\nBody',
			'---\nseries: ""\n---\nBody',
			'---\ndate: ""\n---\nBody',
		];

		for (const sample of blankCases) {
			expect(
				needsPfpdfFrontMatterSanitization(sample),
				`Expected sanitization needed for:\n${sample}`,
			).toBe(true);
		}
	});

	it("emits valid empty mapping {} for empty front matter even when body begins with a horizontal rule", () => {
		const originalDir = makeTempDir();
		const md = "---\n---\n---\n\n# After Rule\n";
		const res = sanitizeMarkdownForPfpdfBuild(md, { originalDir });

		expect(res.modified).toBe(true);
		expect(res.content).toBe("---\n{}\n---\n---\n\n# After Rule\n");
	});
});
