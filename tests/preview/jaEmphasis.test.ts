import { describe, expect, it } from "vitest";
import { transformJapaneseEmphasis } from "../../src/preview/jaEmphasis";

describe("transformJapaneseEmphasis", () => {
	it("converts bold emphasis adjacent to Japanese brackets and punctuation", () => {
		expect(transformJapaneseEmphasis("これは**「重要」**です")).toBe(
			"これは<strong>「重要」</strong>です",
		);
		expect(transformJapaneseEmphasis("日本語の**『引用』**と**【見出し】**")).toBe(
			"日本語の<strong>『引用』</strong>と<strong>【見出し】</strong>",
		);
		expect(transformJapaneseEmphasis("これは**重要。**次の文")).toBe(
			"これは<strong>重要。</strong>次の文",
		);
		expect(transformJapaneseEmphasis("「**太字**」の確認")).toBe(
			"「<strong>太字</strong>」の確認",
		);
	});

	it("converts italic and bold-italic emphasis adjacent to Japanese punctuation", () => {
		expect(transformJapaneseEmphasis("（*斜体*）")).toBe("（<em>斜体</em>）");
		expect(transformJapaneseEmphasis("これは*「斜体」*です")).toBe(
			"これは<em>「斜体」</em>です",
		);
		expect(transformJapaneseEmphasis("これは***「超重要」***です")).toBe(
			"これは<strong><em>「超重要」</em></strong>です",
		);
	});

	it("handles nested emphasis inside Japanese brackets", () => {
		expect(transformJapaneseEmphasis("これは**「*重要*」**です")).toBe(
			"これは<strong>「<em>重要</em>」</strong>です",
		);
	});

	it("preserves fenced code blocks (backticks and tildes)", () => {
		const input = [
			"前文**「強調」**です",
			"",
			"```markdown",
			"これは**「重要」**です",
			"（*斜体*）",
			"```",
			"",
			"~~~txt",
			"これは**「そのまま」**です",
			"~~~",
			"",
			"後文（*斜体*）",
		].join("\n");

		const output = transformJapaneseEmphasis(input);
		expect(output).toContain("前文<strong>「強調」</strong>です");
		expect(output).toContain("```markdown\nこれは**「重要」**です\n（*斜体*）\n```");
		expect(output).toContain("~~~txt\nこれは**「そのまま」**です\n~~~");
		expect(output).toContain("後文（<em>斜体</em>）");
	});

	it("preserves inline code spans including multi-backtick spans", () => {
		expect(transformJapaneseEmphasis("コード `**「raw」**` と**「強調」**")).toBe(
			"コード `**「raw」**` と<strong>「強調」</strong>",
		);
		expect(transformJapaneseEmphasis("`` `*「raw」*` `` の説明")).toBe(
			"`` `*「raw」*` `` の説明",
		);
		expect(transformJapaneseEmphasis("これは**「`code`」**です")).toBe(
			"これは<strong>「`code`」</strong>です",
		);
	});

	it("preserves inline and block math expressions", () => {
		expect(transformJapaneseEmphasis("数式 $**a**$ と $「*x*」$ と**「強調」**")).toBe(
			"数式 $**a**$ と $「*x*」$ と<strong>「強調」</strong>",
		);
		const blockMath = [
			"$$",
			"f(x) = **「重要」**",
			"$$",
			"本文**「有効」**です",
		].join("\n");
		const out = transformJapaneseEmphasis(blockMath);
		expect(out).toContain("$$\nf(x) = **「重要」**\n$$");
		expect(out).toContain("本文<strong>「有効」</strong>です");
	});

	it("preserves script, style, pre, code, and HTML comment blocks", () => {
		const input = [
			"<script>",
			'const msg = "これは**「重要」**です";',
			"</script>",
			"<style>",
			"/* （*斜体*） */",
			"</style>",
			"<!-- **「コメント」** -->",
			"<code>**「code」**</code>",
			"<pre>（*pre*）</pre>",
			"本文**「適用」**です",
		].join("\n");

		const output = transformJapaneseEmphasis(input);
		expect(output).toContain('const msg = "これは**「重要」**です";');
		expect(output).toContain("/* （*斜体*） */");
		expect(output).toContain("<!-- **「コメント」** -->");
		expect(output).toContain("<code>**「code」**</code>");
		expect(output).toContain("<pre>（*pre*）</pre>");
		expect(output).toContain("本文<strong>「適用」</strong>です");
	});

	it("preserves HTML tag attributes, escaped asterisks, and ordinary ASCII markdown", () => {
		expect(transformJapaneseEmphasis('<a title="**「attr」**">リンク</a>')).toBe(
			'<a title="**「attr」**">リンク</a>',
		);
		expect(transformJapaneseEmphasis("これは\\**「そのまま」\\**です")).toBe(
			"これは\\**「そのまま」\\**です",
		);
		expect(transformJapaneseEmphasis("Plain **bold** and *italic* text.")).toBe(
			"Plain **bold** and *italic* text.",
		);
		expect(transformJapaneseEmphasis("式（a * b * c）の計算")).toBe(
			"式（a * b * c）の計算",
		);
	});

	it("preserves CRLF line endings inside protected blocks", () => {
		const input = "これは**「重要」**です\r\n```\r\n**「raw」**\r\n```\r\n（*斜体*）";
		const output = transformJapaneseEmphasis(input);
		expect(output).toBe(
			"これは<strong>「重要」</strong>です\r\n```\r\n**「raw」**\r\n```\r\n（<em>斜体</em>）",
		);
	});
});
