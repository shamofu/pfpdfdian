import { describe, expect, it } from "vitest";
import { parseFrontMatter } from "../../src/core/frontmatter";
import { buildPfpdfCliArgs, getBrowserPathSources } from "../../src/pdf/pfpdfRunner";
import { selectPreviewTemplate } from "../../src/preview/templateSource";

describe("pfpdf options in settings, Live Preview and PDF builds", () => {
	const note = parseFrontMatter("---\ntemplate: academic\ncover: false\ntoc: true\n---\nText");
	const request = { inputPath: "note.md", outputPath: "note.pdf", browserPath: process.execPath };
	const required = ["--input", "note.md", "--output", "note.pdf", "--browser-path", process.execPath];

	it.each([
		"--input", "--output", "--template", "--title", "--logo", "--font-dir", "--render-timeout-ms", "--log-level",
	])("treats flag names following %s as values", option => {
		const extraArgs = option + ' "--browser-path" --no-toc';
		expect(getBrowserPathSources("pfpdf", extraArgs)).toEqual([]);
		expect(buildPfpdfCliArgs({ ...request, extraArgs })).toEqual([
			...required, option, "--browser-path", "--no-toc",
		]);
		const preview = selectPreviewTemplate("pfpdf", ".", note, undefined, option + ' "--cover" --no-toc');
		expect(preview.invalidReason).toBeUndefined();
		expect(preview.cover).toBe(false);
		expect(preview.toc).toBe(false);
	});

	it("preserves repeated font directories and the order of command, generated and extra arguments", () => {
		const command = 'node "local cli.js" --font-dir "First folder" --title "--log-level"';
		const extraArgs = '--font-dir "日本語 書体" --no-toc';
		expect(selectPreviewTemplate(command, ".", note, "book", extraArgs)).toMatchObject({
			template: "book", title: "--log-level", toc: false,
		});
		expect(buildPfpdfCliArgs({ ...request, template: "book", showProgress: true, extraArgs },
			["--font-dir", "First folder", "--title", "--log-level"])).toEqual([
			...required, "--font-dir", "First folder", "--title", "--log-level",
			"--template", "book", "--log-level", "info", "--font-dir", "日本語 書体", "--no-toc",
		]);
	});

	it("distinguishes an empty title from a missing value and passes both through to the CLI", () => {
		expect(selectPreviewTemplate("pfpdf", ".", note, undefined, '--title ""')).toMatchObject({
			template: "academic", title: "",
		});
		expect(selectPreviewTemplate("pfpdf", ".", note, undefined, "--title").invalidReason).toBeTruthy();
		expect(buildPfpdfCliArgs({ ...request, extraArgs: '--title ""' })).toEqual([...required, "--title", ""]);
		expect(buildPfpdfCliArgs({ ...request, extraArgs: "--title" })).toEqual([...required, "--title"]);
	});

	it("reports conflicting preview options while keeping the first title", () => {
		const selection = selectPreviewTemplate("pfpdf --title First", ".", note, undefined, "--title Last");
		expect(selection).toMatchObject({ template: "", title: "First" });
		expect(selection.invalidReason).toBeTruthy();
	});

	it("tracks the actual browser option separately from a title that looks like one", () => {
		const command = 'pfpdf --title "--browser-path=literal"';
		const extraArgs = '--browser-path "' + process.execPath + '" --template-preset compact';
		expect(getBrowserPathSources(command, extraArgs)).toEqual(["Extra CLI arguments"]);
		expect(selectPreviewTemplate(command, ".", note, undefined, extraArgs)).toMatchObject({
			title: "--browser-path=literal", template: "compact",
		});
		expect(buildPfpdfCliArgs({ ...request, browserPath: "", extraArgs }, ["--title", "--browser-path=literal"]))
			.toEqual([...required, "--title", "--browser-path=literal", "--template-preset", "compact"]);
	});
});
