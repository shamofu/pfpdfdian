import { describe, expect, it } from "vitest";
import { tokenizeCss } from "../../src/editor/cssTokenizer";
import { tokenizeJavaScript } from "../../src/editor/javascriptTokenizer";

function extractTokens(
	code: string,
	tokens: { from: number; to: number; tokenClass: string }[],
	baseOffset = 0,
): Array<{ text: string; tokenClass: string; from: number; to: number }> {
	return tokens.map((t) => ({
		text: code.slice(t.from - baseOffset, t.to - baseOffset),
		tokenClass: t.tokenClass,
		from: t.from,
		to: t.to,
	}));
}

describe("embeddedTokenizer — tokenizeJavaScript", () => {
	it("tokenizes JS keywords, strings, template literals, comments, and numbers with baseOffset", () => {
		const code = [
			"// single-line comment",
			"/* block comment */",
			'const msg = "hello \\"world\\"";',
			"const tpl = `value=${42 + 1}`;",
			"function render(n) { return n * 3.14; }",
		].join("\n");
		const baseOffset = 100;
		const tokens = tokenizeJavaScript(code, baseOffset);
		const items = extractTokens(code, tokens, baseOffset);

		// Verify strict monotonic non-overlapping spans within bounds
		for (let i = 0; i < tokens.length; i++) {
			expect(tokens[i].from).toBeGreaterThanOrEqual(baseOffset);
			expect(tokens[i].to).toBeGreaterThan(tokens[i].from);
			expect(tokens[i].to).toBeLessThanOrEqual(baseOffset + code.length);
			if (i > 0) {
				expect(tokens[i].from).toBeGreaterThanOrEqual(tokens[i - 1].to);
			}
		}

		expect(items).toContainEqual(
			expect.objectContaining({
				text: "// single-line comment",
				tokenClass: "pfpdf-tok-comment",
			}),
		);
		expect(items).toContainEqual(
			expect.objectContaining({
				text: "/* block comment */",
				tokenClass: "pfpdf-tok-comment",
			}),
		);
		expect(items).toContainEqual(
			expect.objectContaining({
				text: "const",
				tokenClass: "pfpdf-tok-keyword",
			}),
		);
		expect(items).toContainEqual(
			expect.objectContaining({
				text: '"hello \\"world\\""',
				tokenClass: "pfpdf-tok-string",
			}),
		);
		expect(items).toContainEqual(
			expect.objectContaining({
				text: "42",
				tokenClass: "pfpdf-tok-number",
			}),
		);
		expect(items).toContainEqual(
			expect.objectContaining({
				text: "3.14",
				tokenClass: "pfpdf-tok-number",
			}),
		);
		expect(items).toContainEqual(
			expect.objectContaining({
				text: "function",
				tokenClass: "pfpdf-tok-keyword",
			}),
		);
		expect(items).toContainEqual(
			expect.objectContaining({
				text: "return",
				tokenClass: "pfpdf-tok-keyword",
			}),
		);
		expect(
			items.some(
				(t) => t.tokenClass === "pfpdf-tok-string" && t.text.includes("value="),
			),
		).toBe(true);
	});

	it("handles division operators without confusing them for regex literals", () => {
		const code = "const ratio = total / count / 2;";
		const tokens = tokenizeJavaScript(code, 0);
		const items = extractTokens(code, tokens);
		expect(items).toContainEqual(
			expect.objectContaining({ text: "2", tokenClass: "pfpdf-tok-number" }),
		);
	});
});

describe("embeddedTokenizer — tokenizeCss", () => {
	it("tokenizes CSS at-rules, selectors, properties, colors, numbers, strings, and comments", () => {
		const code = [
			"/* print tweaks */",
			"@media print {",
			"  .card, #hero {",
			"    color: #1e40af;",
			"    margin: 12mm 1.5rem;",
			'    content: "draft";',
			"    display: block !important;",
			"  }",
			"}",
		].join("\n");
		const baseOffset = 50;
		const tokens = tokenizeCss(code, baseOffset);
		const items = extractTokens(code, tokens, baseOffset);

		for (let i = 0; i < tokens.length; i++) {
			expect(tokens[i].from).toBeGreaterThanOrEqual(baseOffset);
			expect(tokens[i].to).toBeGreaterThan(tokens[i].from);
			expect(tokens[i].to).toBeLessThanOrEqual(baseOffset + code.length);
			if (i > 0) {
				expect(tokens[i].from).toBeGreaterThanOrEqual(tokens[i - 1].to);
			}
		}

		expect(items).toContainEqual(
			expect.objectContaining({
				text: "/* print tweaks */",
				tokenClass: "pfpdf-tok-comment",
			}),
		);
		expect(items).toContainEqual(
			expect.objectContaining({
				text: "@media",
				tokenClass: "pfpdf-tok-atrule",
			}),
		);
		expect(items).toContainEqual(
			expect.objectContaining({
				text: ".card",
				tokenClass: "pfpdf-tok-selector",
			}),
		);
		expect(items).toContainEqual(
			expect.objectContaining({
				text: "#hero",
				tokenClass: "pfpdf-tok-selector",
			}),
		);
		expect(items).toContainEqual(
			expect.objectContaining({
				text: "color",
				tokenClass: "pfpdf-tok-property",
			}),
		);
		expect(items).toContainEqual(
			expect.objectContaining({
				text: "#1e40af",
				tokenClass: "pfpdf-tok-color",
			}),
		);
		expect(items).toContainEqual(
			expect.objectContaining({
				text: "12mm",
				tokenClass: "pfpdf-tok-number",
			}),
		);
		expect(items).toContainEqual(
			expect.objectContaining({
				text: "1.5rem",
				tokenClass: "pfpdf-tok-number",
			}),
		);
		expect(items).toContainEqual(
			expect.objectContaining({
				text: '"draft"',
				tokenClass: "pfpdf-tok-string",
			}),
		);
	});
});
