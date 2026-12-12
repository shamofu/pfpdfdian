import { describe, expect, it } from "vitest";
import { analyzeCursorContext } from "../../src/editor/htmlContext";
import { scanHtmlDocument } from "../../src/editor/htmlDocumentScanner";

describe("htmlContext — scanHtmlDocument & analyzeCursorContext", () => {
	describe("cursor context classification", () => {
		it("classifies html-tag-open after < and partial tag name", () => {
			const doc = "Hello <sc";
			const ctx = analyzeCursorContext(doc, doc.length);
			expect(ctx.kind).toBe("html-tag-open");
			if (ctx.kind === "html-tag-open") {
				expect(ctx.prefix).toBe("sc");
				expect(ctx.replaceFrom).toBe(6);
				expect(ctx.replaceTo).toBe(9);
			}

			const bare = "<";
			const bareCtx = analyzeCursorContext(bare, 1);
			expect(bareCtx.kind).toBe("html-tag-open");
			if (bareCtx.kind === "html-tag-open") {
				expect(bareCtx.prefix).toBe("");
				expect(bareCtx.replaceFrom).toBe(0);
			}
		});

		it("classifies html-tag-attr inside an opening tag", () => {
			const doc = "<canvas id=\"c\" w";
			const ctx = analyzeCursorContext(doc, doc.length);
			expect(ctx.kind).toBe("html-tag-attr");
			if (ctx.kind === "html-tag-attr") {
				expect(ctx.tagName).toBe("canvas");
				expect(ctx.prefix).toBe("w");
				expect(ctx.existingAttrs).toContain("id");
				expect(ctx.replaceFrom).toBe(doc.length - 1);
				expect(ctx.replaceTo).toBe(doc.length);
			}
		});

		it("classifies html-attr-value inside quoted attribute values", () => {
			const doc = '<script type="mod';
			const ctx = analyzeCursorContext(doc, doc.length);
			expect(ctx.kind).toBe("html-attr-value");
			if (ctx.kind === "html-attr-value") {
				expect(ctx.tagName).toBe("script");
				expect(ctx.attrName).toBe("type");
				expect(ctx.prefix).toBe("mod");
				expect(ctx.quote).toBe('"');
			}
		});

		it("classifies html-tag-close with innermost-first open tag stack", () => {
			const doc = "<div>\n  <section>\n    </se";
			const ctx = analyzeCursorContext(doc, doc.length);
			expect(ctx.kind).toBe("html-tag-close");
			if (ctx.kind === "html-tag-close") {
				expect(ctx.prefix).toBe("se");
				expect(ctx.openTagStack).toEqual(["section", "div"]);
				expect(ctx.replaceFrom).toBe(doc.lastIndexOf("</"));
			}
		});

		it("classifies script-block and style-block and extracts embedded offsets & attrs", () => {
			const doc = [
				"# Title",
				'<script type="module" src="./chart.js">',
				"const x = 1;",
				"</script>",
				'<style media="print">',
				".box { color: red; }",
				"</style>",
			].join("\n");

			const scan = scanHtmlDocument(doc);
			expect(scan.embeddedBlocks).toHaveLength(2);

			const scriptBlock = scan.embeddedBlocks[0];
			expect(scriptBlock.kind).toBe("script");
			expect(scriptBlock.attrs).toEqual({
				type: "module",
				src: "./chart.js",
			});
			expect(doc.slice(scriptBlock.contentFrom, scriptBlock.contentTo)).toBe(
				"\nconst x = 1;\n",
			);

			const styleBlock = scan.embeddedBlocks[1];
			expect(styleBlock.kind).toBe("style");
			expect(styleBlock.attrs).toEqual({ media: "print" });
			expect(doc.slice(styleBlock.contentFrom, styleBlock.contentTo)).toBe(
				"\n.box { color: red; }\n",
			);

			const scriptCtx = analyzeCursorContext(doc, doc.indexOf("const x") + 5);
			expect(scriptCtx.kind).toBe("script-block");

			const styleCtx = analyzeCursorContext(doc, doc.indexOf("color: red") + 2);
			expect(styleCtx.kind).toBe("style-block");
		});

		it("classifies frontmatter-key and frontmatter-value", () => {
			const doc = "---\ntitle: Hello\ntemp\n---\nBody";
			const keyOffset = doc.indexOf("temp") + 4;
			const keyCtx = analyzeCursorContext(doc, keyOffset);
			expect(keyCtx.kind).toBe("frontmatter-key");
			if (keyCtx.kind === "frontmatter-key") {
				expect(keyCtx.prefix).toBe("temp");
				expect(keyCtx.existingKeys).toContain("title");
			}

			const docVal = "---\ntemplate: aca\n---\nBody";
			const valOffset = docVal.indexOf("aca") + 3;
			const valCtx = analyzeCursorContext(docVal, valOffset);
			expect(valCtx.kind).toBe("frontmatter-value");
			if (valCtx.kind === "frontmatter-value") {
				expect(valCtx.key).toBe("template");
				expect(valCtx.prefix).toBe("aca");
			}
		});

		it("classifies citation inside \\cite{...} including comma-separated keys", () => {
			const doc = "See \\cite{smith2024, jo";
			const ctx = analyzeCursorContext(doc, doc.length);
			expect(ctx.kind).toBe("citation");
			if (ctx.kind === "citation") {
				expect(ctx.prefix).toBe("jo");
				expect(ctx.existingKeys).toEqual(["smith2024"]);
				expect(doc.slice(ctx.replaceFrom, ctx.replaceTo)).toBe("jo");
			}
		});

		it("classifies plain prose as markdown", () => {
			const doc = "Normal prose with a < b comparison.";
			expect(analyzeCursorContext(doc, doc.indexOf("<") + 2).kind).toBe(
				"markdown",
			);
			expect(analyzeCursorContext(doc, doc.length).kind).toBe("markdown");
		});
	});

	describe("Review Focus #1: ignores < in non-HTML Markdown & JS regions", () => {
		it("ignores < inside backtick and tilde fenced code blocks", () => {
			const backtickDoc = "```html\n<div\n```\n";
			const btOffset = backtickDoc.indexOf("<div") + 4;
			expect(analyzeCursorContext(backtickDoc, btOffset).kind).toBe("markdown");
			expect(scanHtmlDocument(backtickDoc).tags).toHaveLength(0);

			const tildeDoc = "~~~\n<section>\n~~~\n";
			const tOffset = tildeDoc.indexOf("<section") + 8;
			expect(analyzeCursorContext(tildeDoc, tOffset).kind).toBe("markdown");
			expect(scanHtmlDocument(tildeDoc).tags).toHaveLength(0);
		});

		it("ignores < inside inline code spans", () => {
			const doc = "Use `<div>` and ``<span>`` in docs.";
			expect(scanHtmlDocument(doc).tags).toHaveLength(0);
			const offset = doc.indexOf("<div") + 4;
			expect(analyzeCursorContext(doc, offset).kind).toBe("markdown");
		});

		it("ignores < inside inline math ($a < b$) and block math ($$x < y$$)", () => {
			const doc = "Inline $a < b$ and block:\n$$\nx < y\n<div\n$$\n";
			expect(scanHtmlDocument(doc).tags).toHaveLength(0);
			expect(
				analyzeCursorContext(doc, doc.indexOf("< b") + 1).kind,
			).toBe("markdown");
			expect(
				analyzeCursorContext(doc, doc.indexOf("<div") + 4).kind,
			).toBe("markdown");
		});

		it("does not let currency $5 suppress subsequent HTML tags", () => {
			const doc = "Price is $5 and $10 then <div>ok</div>";
			const scan = scanHtmlDocument(doc);
			expect(scan.tagPairs).toHaveLength(1);
			expect(scan.tagPairs[0].lowerTagName).toBe("div");
		});

		it("ignores autolinks (<https://...>, <user@example.com>)", () => {
			const doc = "Visit <https://example.com> or <mailto:test@example.com> or <user@example.com>.";
			const scan = scanHtmlDocument(doc);
			expect(scan.tags).toHaveLength(0);
			expect(scan.mismatches).toHaveLength(0);

			const typingAutolink = "Visit <https://ex";
			expect(
				analyzeCursorContext(typingAutolink, typingAutolink.length).kind,
			).toBe("markdown");
		});

		it("ignores tags inside HTML comments", () => {
			const doc = "<!-- <div> <unclosed -->\n<p>real</p>";
			const scan = scanHtmlDocument(doc);
			expect(scan.tagPairs).toHaveLength(1);
			expect(scan.tagPairs[0].lowerTagName).toBe("p");
			expect(scan.mismatches).toHaveLength(0);

			const inComment = doc.indexOf("<div") + 4;
			expect(analyzeCursorContext(doc, inComment).kind).toBe("markdown");
		});

		it("ignores JS comparisons and HTML strings inside <script>", () => {
			const doc = [
				"<script>",
				'for (let i = 0; i < 10; i++) const s = "<div>";',
				"</script>",
			].join("\n");

			const scan = scanHtmlDocument(doc);
			expect(scan.mismatches).toHaveLength(0);
			expect(scan.tagPairs).toHaveLength(1);
			expect(scan.tagPairs[0].lowerTagName).toBe("script");

			const ltOffset = doc.indexOf("i < 10") + 3;
			expect(analyzeCursorContext(doc, ltOffset).kind).toBe("script-block");

			const divInStrOffset = doc.indexOf("<div") + 4;
			expect(analyzeCursorContext(doc, divInStrOffset).kind).toBe("script-block");
		});

		it("handles CRLF (\\r\\n) line endings accurately", () => {
			const doc = "---\r\ntemplate: pfn\r\n---\r\n<div>\r\n<script>\r\nconst a = 1;\r\n</script>\r\n</div>";
			const scan = scanHtmlDocument(doc);
			expect(scan.frontMatter).not.toBeNull();
			expect(scan.embeddedBlocks).toHaveLength(1);
			expect(scan.mismatches).toHaveLength(0);
			expect(scan.tagPairs).toHaveLength(2);
		});
	});
});
