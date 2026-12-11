import { describe, expect, it } from "vitest";
import { diagnoseMarkdownDocument } from "../../src/editor/htmlDiagnostics";

describe("htmlDiagnostics — HTML, JS, frontmatter & Obsidian hints", () => {
	describe("Preview-bound HTML tag diagnostics", () => {
		it("detects unclosed HTML tags", () => {
			const doc = "---\ntitle: Doc\n---\nHello\n<div>\n  <p>inside</p>\n";
			const diags = diagnoseMarkdownDocument(doc, {
				filePath: "note.md",
				isPreviewBound: true,
			});
			expect(diags).toHaveLength(1);
			expect(diags[0].severity).toBe("error");
			expect(diags[0].source).toBe("html");
			expect(diags[0].message).toMatch(/unclosed.*div/i);
			expect(diags[0].line).toBe(5);
		});

		it("detects mismatched closing tags (<div></span>)", () => {
			const doc = "---\ntitle: Doc\n---\n<div>hello</span>";
			const diags = diagnoseMarkdownDocument(doc, {
				filePath: "note.md",
				isPreviewBound: true,
			});
			expect(
				diags.some((d) => d.source === "html" && /mismatch/i.test(d.message)),
			).toBe(true);
			expect(diags[0].severity).toBe("error");
		});

		it("detects stray closing tags (</section>)", () => {
			const doc = "---\ntitle: Doc\n---\nParagraph\n</section>\n";
			const diags = diagnoseMarkdownDocument(doc, {
				filePath: "note.md",
				isPreviewBound: true,
			});
			expect(diags).toHaveLength(1);
			expect(diags[0].severity).toBe("error");
			expect(diags[0].source).toBe("html");
			expect(diags[0].message).toMatch(/unexpected.*section|stray/i);
			expect(diags[0].line).toBe(5);
		});

		it("produces zero HTML errors for Review Focus #1 non-HTML constructs", () => {
			const doc = [
				"---",
				"title: Ordinary",
				"---",
				"Math: $a < b$ and block:",
				"$$",
				"x < y",
				"$$",
				"Inline code `<div>` and autolink <https://example.com>.",
				"<!-- <unclosed> -->",
				"```html",
				"<div><span>",
				"```",
				"~~~",
				"<section>",
				"~~~",
				"<script>",
				'for (let i = 0; i < 10; i++) { const s = "<div>"; }',
				"</script>",
			].join("\n");

			const diags = diagnoseMarkdownDocument(doc, {
				filePath: "ordinary.md",
				isPreviewBound: true,
			});
			expect(diags).toEqual([]);
		});
	});

	describe("Preview-bound non-executing <script> JS syntax diagnostics", () => {
		it("reports the exact Markdown position of a script error across CRLF lines", () => {
			const doc = "---\r\ntitle: Chart\r\n---\r\n<script>const x = 3;\r\n  const y = ;\r\n</script>";
			const diags = diagnoseMarkdownDocument(doc, {
				filePath: "chart.md",
				isPreviewBound: true,
			});
			const from = doc.lastIndexOf(";");
			expect(diags).toMatchObject([{
				source: "script", severity: "error", line: 5, column: 13,
				from, to: from + 1, filePath: "chart.md",
			}]);
		});

		it.each(["return 1;", "import value from './local.js';", "await read();"])(
			"rejects syntax outside a classic script's top-level grammar: %s", (code) => {
				const doc = `---\ntitle: Classic\n---\n<script>${code}</script>`;
				const diags = diagnoseMarkdownDocument(doc, { isPreviewBound: true });
				expect(diags).toMatchObject([{ source: "script", severity: "error" }]);
			},
		);

		it("NEVER executes script code or side effects during syntax validation", () => {
			const g = globalThis as Record<string, unknown>;
			delete g.__pfpdf_diag_side_effect;

			const doc = [
				"---",
				"title: Safe",
				"---",
				"<script>",
				"globalThis.__pfpdf_diag_side_effect = 'EXECUTED';",
				"throw new Error('SHOULD NOT RUN');",
				"</script>",
				'<script type="module">',
				'import x from "./x.js";',
				"globalThis.__pfpdf_diag_side_effect = 'MODULE_EXECUTED';",
				"export const y = x;",
				"</script>",
			].join("\n");

			const diags = diagnoseMarkdownDocument(doc, {
				filePath: "safe.md",
				isPreviewBound: true,
			});
			expect(g.__pfpdf_diag_side_effect).toBeUndefined();
			expect(diags).toEqual([]);
		});

		it('handles <script type="module"> import/export/top-level await without false positives', () => {
			const doc = [
				"---",
				"title: Module",
				"---",
				'<script type="module">',
				'import { render } from "./helper.js";',
				'import * as util from "./util.js";',
				'import "./side-effect.js";',
				"const data = await Promise.resolve([1, 2, 3]);",
				"export const result = render(data, util);",
				"export default function main() { return result; }",
				"</script>",
			].join("\n");

			const diags = diagnoseMarkdownDocument(doc, {
				filePath: "mod.md",
				isPreviewBound: true,
			});
			expect(diags).toEqual([]);
		});

		it('still catches real syntax errors inside <script type="module">', () => {
			const doc = [
				"---",
				"title: Module Err",
				"---",
				'<script type="module">',
				'import { render } from "./helper.js";',
				"export const broken = [1, 2, ;",
				"</script>",
			].join("\n");

			const diags = diagnoseMarkdownDocument(doc, {
				filePath: "mod-err.md",
				isPreviewBound: true,
			});
			const from = doc.lastIndexOf(";");
			expect(diags).toMatchObject([{ source: "script", severity: "error", from, to: from + 1, line: 6 }]);
		});

		it("points to the end of an unfinished script without consuming its closing tag", () => {
			const doc = "---\ntitle: End\n---\n<script>const x =</script>";
			const end = doc.indexOf("</script>");
			expect(diagnoseMarkdownDocument(doc, { isPreviewBound: true }))
				.toMatchObject([{ source: "script", from: end, to: end }]);
		});

		it("skips non-JS script types such as application/json and importmap", () => {
			const doc = [
				"---",
				"title: Json",
				"---",
				'<script type="application/json">',
				'{"key": "value"}',
				"</script>",
			].join("\n");
			expect(
				diagnoseMarkdownDocument(doc, {
					filePath: "json.md",
					isPreviewBound: true,
				}),
			).toEqual([]);
		});
	});

	describe("Preview-only activation (no pfpdf frontmatter auto-detection)", () => {
		it("emits ZERO diagnostics when preview is not bound, even with pfpdf keys, invalid HTML, broken JS, and ![[embed]]", () => {
			const doc = [
				"---",
				"template: academic",
				"page_size: INVALID_SIZE",
				"---",
				"",
				"<div>unclosed",
				"<script>const x = ;</script>",
				"See ![[diagram.png]].",
			].join("\n");

			expect(
				diagnoseMarkdownDocument(doc, {
					filePath: "paper/main.md",
					isPreviewBound: false,
				}),
			).toEqual([]);
			expect(diagnoseMarkdownDocument(doc, { filePath: "paper/main.md" })).toEqual(
				[],
			);
		});

		it("emits frontmatter warnings/errors and ![[...]] info hints only while preview is bound", () => {
			const doc = [
				"---",
				"template: academic",
				"page_size: INVALID_SIZE",
				"---",
				"",
				"See ![[diagram.png]] and `![[ignored-in-code.png]]`.",
			].join("\n");

			const diags = diagnoseMarkdownDocument(doc, {
				filePath: "paper/main.md",
				isPreviewBound: true,
			});

			// Missing title warning
			expect(
				diags.some(
					(d) =>
						d.source === "frontmatter" &&
						d.severity === "warning" &&
						/title/i.test(d.message),
				),
			).toBe(true);
			// Invalid page_size error
			expect(
				diags.some(
					(d) =>
						d.source === "frontmatter" &&
						d.severity === "error" &&
						/page_size/i.test(d.message),
				),
			).toBe(true);
			// Exactly one Obsidian ![[...]] hint (the inline-code one must be ignored)
			const obsidianHints = diags.filter((d) => d.source === "obsidian");
			expect(obsidianHints).toHaveLength(1);
			expect(obsidianHints[0].severity).toBe("info");
			expect(obsidianHints[0].message).toContain("![[diagram.png]]");
		});

		it("emits pfpdf diagnostics when preview-bound even without pfpdf-specific keys", () => {
			const doc = "# Hello\n\n![[fig.png]]\n";
			const diags = diagnoseMarkdownDocument(doc, {
				filePath: "report.md",
				isPreviewBound: true,
			});
			expect(
				diags.some((d) => d.source === "frontmatter" && /title/i.test(d.message)),
			).toBe(true);
			expect(
				diags.some((d) => d.source === "obsidian" && d.severity === "info"),
			).toBe(true);
		});
	});
});
