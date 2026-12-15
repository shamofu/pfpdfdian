// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { collectDocument } from "../../src/core/collector";
import { transformJapaneseEmphasis } from "../../src/preview/jaEmphasis";
import { compileDocumentToPreview } from "../../src/preview/markdownCompiler";
import type { MathRenderer } from "../../src/preview/previewRenderCache";
import { templateSource } from "./templateFixture";

describe("protected Markdown in Live Preview", () => {
	const path = "book/02.md";
	const literal = "**「例」** $x$ \\cite{hidden}";

	async function compileChapter(content: string) {
		const doc = collectDocument([{ path: "book/01.md", content: "Intro" }, { path, content }], path, "folder");
		const renderMath = vi.fn<MathRenderer>(tex => "<math>" + tex + "</math>");
		const { diagnostics } = await compileDocumentToPreview(doc, { templateSource, renderMath });
		return { diagnostics, math: renderMath.mock.calls };
	}

	it.each([
		["fenced code", ["   ~~~~md", literal, "~~~", "~~~~text", literal, "  ~~~~~\t"].join("\r\n")],
		["inline code", "`` ` " + literal + " ` ``"],
		["HTML comment", "<!--\r\n" + literal + "\r\n-->"],
		["preformatted text", '<PRE class="sample">' + literal + "</pre  >"],
		["code element", "<code>" + literal + "</code>"],
		["script", "<script>" + literal + "</script>"],
		["style", "<style>" + literal + "</style>"],
	])("leaves %s untouched and resumes at the correct chapter line", async (_, region) => {
		const content = region + "\r\n\r\n本文**「強調」** $y$ \\cite{visible}";
		expect(transformJapaneseEmphasis(content)).toBe(
			region + "\r\n\r\n本文<strong>「強調」</strong> $y$ \\cite{visible}",
		);

		const { diagnostics, math } = await compileChapter(content);
		expect(math).toEqual([["y", false]]);
		expect(diagnostics).toMatchObject([
			{ source: "citation", filePath: path, line: content.split("\n").length, message: expect.stringContaining("visible") },
		]);
	});

	it("allows emphasis around inline tokens and stops it at display math", () => {
		expect(transformJapaneseEmphasis("前**「`raw`と$a$」**後")).toBe("前<strong>「`raw`と$a$」</strong>後");
		expect(transformJapaneseEmphasis("前**「例$$x$$です」**後")).toBe("前**「例$$x$$です」**後");
	});

	it("keeps display delimiters inside code from triggering math rendering", async () => {
		const content = "前**「`x$$y$$z`」**後";
		expect(transformJapaneseEmphasis(content)).toBe(content);
		expect((await compileChapter(content)).math).toEqual([]);
	});

	it("treats unmatched backtick runs as text and protects an unclosed fence to the end", async () => {
		const content = "``**「例」**` $a$\n\n```md\n" + literal;
		expect(transformJapaneseEmphasis(content)).toBe("``<strong>「例」</strong>` $a$\n\n```md\n" + literal);
		const { diagnostics, math } = await compileChapter(content);
		expect(math).toEqual([["a", false]]);
		expect(diagnostics).toEqual([]);
	});

	it("respects escapes, spaces, digits and line breaks at math delimiters", async () => {
		const content = ["\\$x$", "$ x$", "$x $", "$x$1", "$x\ny$", "$a\\$b$", "$$\nc + d\n$$", "\\cite{missing}"].join("\n");
		const { diagnostics, math } = await compileChapter(content);
		expect(math).toEqual([["a\\$b", false], ["c + d", true]]);
		expect(diagnostics).toMatchObject([{ source: "citation", filePath: path, line: 11 }]);
	});
});
