// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { collectDocument } from "../../src/core/collector";
import { compileDocumentToPreview } from "../../src/preview/markdownCompiler";
import { createPreviewRenderCache } from "../../src/preview/previewRenderCache";
import { templateSource } from "./templateFixture";

describe("compileDocumentToPreview", () => {
	it("renders MathJax and Mermaid via injectable async renderers with LRU memoization", async () => {
		const markdown = [
			"Inline $E = mc^2$ formula.",
			"",
			"$$",
			"\\sum_{i=1}^n i = \\frac{n(n+1)}{2}",
			"$$",
			"",
			"```mermaid",
			"graph LR",
			"  A --> B",
			"```",
			"",
			"Trailing paragraph line.",
		].join("\n");

		const collected = collectDocument(
			[{ path: "math.md", content: markdown }],
			"math.md",
			"file",
		);

		const renderMath = vi.fn(async (tex: string, display: boolean) => {
			return `<mjx-container display="${display}">${tex}</mjx-container>`;
		});
		const renderMermaid = vi.fn(async (code: string, id: string) => {
			return `<svg data-mermaid-id="${id}">${code.trim()}</svg>`;
		});

		const cache = createPreviewRenderCache(16);
		const first = await compileDocumentToPreview(collected, {
			templateSource,
			renderMath,
			renderMermaid,
			cache,
		});

		const trailing = first.blocks[first.blocks.length - 1];
		expect(trailing.startLine).toBe(12);
		expect(trailing.html).toContain("Trailing paragraph line.");

		expect(renderMath).toHaveBeenCalledTimes(2);
		expect(renderMath).toHaveBeenCalledWith("E = mc^2", false);
		expect(renderMath).toHaveBeenCalledWith(
			"\\sum_{i=1}^n i = \\frac{n(n+1)}{2}",
			true,
		);
		expect(renderMermaid).toHaveBeenCalledTimes(1);

		const allHtml = first.blocks.map((b) => b.html).join("\n");
		expect(allHtml).toContain('<mjx-container display="false">E = mc^2</mjx-container>');
		expect(allHtml).toContain('<mjx-container display="true">\\sum_{i=1}^n i = \\frac{n(n+1)}{2}</mjx-container>');
		expect(allHtml).toContain("<svg data-mermaid-id=");

		// Second compile with identical content must hit LRU cache
		await compileDocumentToPreview(collected, {
			templateSource,
			renderMath,
			renderMermaid,
			cache,
		});
		expect(renderMath).toHaveBeenCalledTimes(2);
		expect(renderMermaid).toHaveBeenCalledTimes(1);

		// Also verify implicit per-renderer LRU cache when no explicit cache object is passed
		const renderMathImplicit = vi.fn(async (tex: string) => `<math>${tex}</math>`);
		await compileDocumentToPreview(collected, { templateSource, renderMath: renderMathImplicit });
		await compileDocumentToPreview(collected, { templateSource, renderMath: renderMathImplicit });
		expect(renderMathImplicit).toHaveBeenCalledTimes(2);
	});
});
