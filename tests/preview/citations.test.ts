// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { parseBibtex } from "../../src/core/bibtex";
import { collectDocument } from "../../src/core/collector";
import { compileDocumentToPreview } from "../../src/preview/markdownCompiler";
import { templateSource } from "./templateFixture";

describe("compileDocumentToPreview", () => {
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
		const compiled = await compileDocumentToPreview(collected, { templateSource, bibEntries: bib });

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
});
