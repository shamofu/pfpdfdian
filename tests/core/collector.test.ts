import { describe, expect, it } from "vitest";
import {
	collectDocument,
	mapCombinedLineToSource,
	type SourceFileInput,
} from "../../src/core/collector";

describe("collectDocument", () => {
	const folderFiles: SourceFileInput[] = [
		{
			path: "report/02_body.md",
			content: ["## Methods", "We use \\cite{smith2025}.", "Details."].join(
				"\n",
			),
		},
		{
			path: "report/00_cover.md",
			content: [
				"---",
				"title: Annual Report",
				"template: academic",
				"bibliography: ./refs.bib",
				"---",
				"# Executive Summary",
				"Opening paragraph.",
			].join("\r\n"),
		},
		{
			path: "report/01_intro.md",
			content: [
				"---",
				"title: Stray Front Matter",
				"---",
				"## Introduction",
				"Intro line 1.",
			].join("\n"),
		},
		{
			path: "report/sub/nested.md",
			content: "# Nested file should not merge into parent folder",
		},
		{
			path: "other/unrelated.md",
			content: "# Unrelated",
		},
	];

	it("collects a single file with exact front matter and source-line offset", () => {
		const doc = collectDocument(folderFiles, "report/00_cover.md", "file");

		expect(doc.scope).toBe("file");
		expect(doc.primaryFilePath).toBe("report/00_cover.md");
		expect(doc.baseDir).toBe("report");
		expect(doc.sourceFiles).toEqual(["report/00_cover.md"]);
		expect(doc.frontMatter.fields.title).toBe("Annual Report");
		expect(doc.frontMatter.fields.bibliography).toEqual(["./refs.bib"]);
		expect(doc.diagnostics).toEqual([]);
		expect(doc.segments).toHaveLength(1);
		expect(doc.segments[0]).toMatchObject({
			filePath: "report/00_cover.md",
			combinedStartLine: 1,
			sourceStartLine: 6,
			lineOffset: 5,
		});

		expect(mapCombinedLineToSource(doc, 1)).toEqual({
			filePath: "report/00_cover.md",
			line: 6,
		});
		expect(mapCombinedLineToSource(doc, 2)).toEqual({
			filePath: "report/00_cover.md",
			line: 7,
		});
	});

	it("merges folder markdown in filename order, keeps the earliest value, and preserves per-segment provenance", () => {
		const doc = collectDocument(folderFiles, "report/02_body.md", "folder");

		expect(doc.scope).toBe("folder");
		expect(doc.activeFilePath).toBe("report/02_body.md");
		expect(doc.primaryFilePath).toBe("report/00_cover.md");
		expect(doc.baseDir).toBe("report");
		expect(doc.sourceFiles).toEqual([
			"report/00_cover.md",
			"report/01_intro.md",
			"report/02_body.md",
		]);

		expect(doc.frontMatter.fields.title).toBe("Annual Report");
		expect(doc.frontMatter.fields.template).toBe("academic");

		expect(doc.diagnostics).toEqual([]);
		expect(doc.combinedMarkdown).not.toContain("Stray Front Matter");

		const lines = doc.combinedMarkdown.split("\n");
		const summaryLine = lines.indexOf("# Executive Summary") + 1;
		const introHeadingLine = lines.indexOf("## Introduction") + 1;
		const methodsHeadingLine = lines.indexOf("## Methods") + 1;
		const detailsLine = lines.indexOf("Details.") + 1;

		expect(summaryLine).toBeGreaterThan(0);
		expect(introHeadingLine).toBeGreaterThan(summaryLine);
		expect(methodsHeadingLine).toBeGreaterThan(introHeadingLine);

		expect(mapCombinedLineToSource(doc, summaryLine)).toEqual({
			filePath: "report/00_cover.md",
			line: 6,
		});
		expect(mapCombinedLineToSource(doc, introHeadingLine)).toEqual({
			filePath: "report/01_intro.md",
			line: 4,
		});
		expect(mapCombinedLineToSource(doc, methodsHeadingLine)).toEqual({
			filePath: "report/02_body.md",
			line: 1,
		});
		expect(mapCombinedLineToSource(doc, detailsLine)).toEqual({
			filePath: "report/02_body.md",
			line: 3,
		});
	});

	it("takes each setting from its first nonblank declaration across ordered chapters", () => {
		const chapters = [
			{ path: "book/03.md", content: "---\ntemplate: technical\ntoc: false\n---\nThree" },
			{ path: "book/01.md", content: "---\ntitle: Report\ntemplate: ''\n---\nOne" },
			{ path: "book/02.md", content: "---\ntitle: Later title\ntemplate: notebook\ncover: false\n---\nTwo" },
		];
		const doc = collectDocument(chapters, "book/03.md", "folder");
		expect(doc.frontMatter.fields).toMatchObject({ title: "Report", template: "notebook", toc: false });
		expect(doc.frontMatter.data.cover).toBe(false);
	});

	it("handles front-matter-only first file and trailing CRLF newlines accurately", () => {
		const files: SourceFileInput[] = [
			{
				path: "book/00_cover.md",
				content: "---\r\ntitle: Book Title\r\ntemplate: book\r\n---\r\n",
			},
			{
				path: "book/01_ch1.md",
				content: "# Chapter 1\r\nParagraph 1.\r\n",
			},
			{
				path: "book/02_ch2.md",
				content: "# Chapter 2\r\nParagraph 2.",
			},
		];

		const doc = collectDocument(files, "book/01_ch1.md", "folder");
		expect(doc.frontMatter.fields.title).toBe("Book Title");
		expect(doc.frontMatter.fields.template).toBe("book");

		const lines = doc.combinedMarkdown.split("\n");
		const ch1Line = lines.indexOf("# Chapter 1") + 1;
		const ch2Line = lines.indexOf("# Chapter 2") + 1;

		expect(ch1Line).toBe(1);
		expect(mapCombinedLineToSource(doc, ch1Line)).toEqual({
			filePath: "book/01_ch1.md",
			line: 1,
		});
		expect(mapCombinedLineToSource(doc, ch2Line)).toEqual({
			filePath: "book/02_ch2.md",
			line: 1,
		});
	});
});
