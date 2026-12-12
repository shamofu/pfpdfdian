import { EditorSelection, EditorState, Transaction } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../../src/core/settings";
import {
	computeAutoCloseTag,
	computePairedTagRename,
} from "../../src/editor/htmlCodeActions";
import {
	createPfpdfEditorExtensions,
	diagnosticsItemsField,
	diagnosticsUpdateEffect,
} from "../../src/editor/htmlEditorExtensions";

function applyRename(
	prevDoc: string,
	changeFrom: number,
	changeTo: number,
	inserted: string,
): string | null {
	const edit = computePairedTagRename(prevDoc, changeFrom, changeTo, inserted);
	if (!edit) return null;
	const nextDoc =
		prevDoc.slice(0, changeFrom) + inserted + prevDoc.slice(changeTo);
	return nextDoc.slice(0, edit.from) + edit.insert + nextDoc.slice(edit.to);
}

describe("htmlCodeActions — auto-close tag", () => {
	it("auto-closes standard container tags, <script>, and <svg> with attributes", () => {
		const divDoc = "<div>";
		expect(computeAutoCloseTag(divDoc, divDoc.length)).toEqual({
			insertText: "</div>",
			cursorOffset: divDoc.length,
			tagName: "div",
		});

		const scriptDoc = "<script>";
		expect(computeAutoCloseTag(scriptDoc, scriptDoc.length)).toEqual({
			insertText: "</script>",
			cursorOffset: scriptDoc.length,
			tagName: "script",
		});

		const svgDoc = '<svg viewBox="0 0 100 100">';
		expect(computeAutoCloseTag(svgDoc, svgDoc.length)).toEqual({
			insertText: "</svg>",
			cursorOffset: svgDoc.length,
			tagName: "svg",
		});
	});

	it("preserves tag casing for SVG elements like <linearGradient>", () => {
		const doc = '<linearGradient id="g1">';
		expect(computeAutoCloseTag(doc, doc.length)).toEqual({
			insertText: "</linearGradient>",
			cursorOffset: doc.length,
			tagName: "linearGradient",
		});
	});

	it("does NOT auto-close void HTML tags", () => {
		expect(computeAutoCloseTag("<br>", 4)).toBeNull();
		expect(computeAutoCloseTag('<img src="a.png">', 16)).toBeNull();
		expect(computeAutoCloseTag("<hr>", 4)).toBeNull();
		expect(computeAutoCloseTag('<input type="text">', 19)).toBeNull();
		expect(computeAutoCloseTag('<link rel="stylesheet">', 23)).toBeNull();
	});

	it("does NOT auto-close self-closing tags", () => {
		const doc = '<path d="M0 0 L10 10" />';
		expect(computeAutoCloseTag(doc, doc.length)).toBeNull();
	});

	it("does NOT auto-close tags inside code fences, inline code, math, comments, autolinks, or scripts", () => {
		const fence = "```html\n<div>\n```";
		expect(computeAutoCloseTag(fence, fence.indexOf(">") + 1)).toBeNull();

		const inlineCode = "`<div>`";
		expect(
			computeAutoCloseTag(inlineCode, inlineCode.indexOf(">") + 1),
		).toBeNull();

		const math = "$a < b > c$";
		expect(computeAutoCloseTag(math, math.indexOf(">") + 1)).toBeNull();

		const comment = "<!-- <div> -->";
		expect(computeAutoCloseTag(comment, comment.indexOf(">") + 1)).toBeNull();

		const autolink = "<https://example.com>";
		expect(computeAutoCloseTag(autolink, autolink.length)).toBeNull();

		const script = '<script>\nconst s = "<div>";\n</script>';
		const divEnd = script.indexOf("<div>") + 5;
		expect(computeAutoCloseTag(script, divEnd)).toBeNull();
	});

	it("does NOT auto-close when matching closing tag already immediately follows cursor", () => {
		const doc = "<div></div>";
		expect(computeAutoCloseTag(doc, 5)).toBeNull();
	});

	it("does NOT auto-close on closing tags or plain > in prose", () => {
		expect(computeAutoCloseTag("</div>", 6)).toBeNull();
		expect(computeAutoCloseTag("> blockquote", 1)).toBeNull();
		expect(computeAutoCloseTag("a -> b", 4)).toBeNull();
	});
});

describe("htmlCodeActions — paired auto-rename tag", () => {
	it("mirrors renaming from opening tag to closing tag", () => {
		const prev = "<div>hello</div>";
		const result = applyRename(prev, 1, 4, "section");
		expect(result).toBe("<section>hello</section>");
	});

	it("mirrors renaming from closing tag to opening tag", () => {
		const prev = "<div>hello</div>";
		const result = applyRename(prev, 12, 15, "section");
		expect(result).toBe("<section>hello</section>");
	});

	it("mirrors incremental character-by-character typing", () => {
		let doc = "<div>hi</div>";
		doc = applyRename(doc, 4, 4, "x")!;
		expect(doc).toBe("<divx>hi</divx>");
		doc = applyRename(doc, 4, 5, "")!;
		expect(doc).toBe("<div>hi</div>");
	});

	it("handles nested identical tags without affecting outer or inner sibling", () => {
		const prev = "<div><div>a</div></div>";
		// Rename outer open tag
		expect(applyRename(prev, 1, 4, "section")).toBe(
			"<section><div>a</div></section>",
		);
		// Rename inner open tag
		expect(applyRename(prev, 6, 9, "span")).toBe("<div><span>a</span></div>");
		// Rename inner close tag
		expect(applyRename(prev, 13, 16, "span")).toBe("<div><span>a</span></div>");
		// Rename outer close tag
		expect(applyRename(prev, 19, 22, "section")).toBe(
			"<section><div>a</div></section>",
		);
	});

	it("does not break sibling tags", () => {
		const prev = "<div>first</div><div>second</div>";
		expect(applyRename(prev, 1, 4, "p")).toBe("<p>first</p><div>second</div>");
	});

	it("returns null when typing space after tag name to add an attribute", () => {
		const prev = "<div>hi</div>";
		expect(applyRename(prev, 4, 4, " ")).toBeNull();
	});

	it("returns null when editing attributes or content inside <script>", () => {
		const prev = '<div class="a">hi</div>';
		expect(applyRename(prev, 12, 13, "b")).toBeNull();

		const scriptDoc = '<script>const s = "<div>a</div>";</script>';
		const idx = scriptDoc.indexOf("div");
		expect(applyRename(scriptDoc, idx, idx + 3, "span")).toBeNull();
	});
});

describe("htmlEditorExtensions — CodeMirror 6 transactionFilter & diagnostics state", () => {
	it("atomically mirrors paired tag rename and preserves cursor in CM6 EditorState when preview is bound", () => {
		const extensions = createPfpdfEditorExtensions({
			getSettings: () => ({ ...DEFAULT_SETTINGS }),
			getFilePath: () => "Sample.md",
			isPreviewBound: (fp) => fp === "Sample.md",
		});
		const state = EditorState.create({
			doc: "<div>hello</div>",
			selection: EditorSelection.cursor(4),
			extensions,
		});

		// Replace opening "div" -> "section"
		const trOpen = state.update({
			changes: { from: 1, to: 4, insert: "section" },
			selection: EditorSelection.cursor(8),
			userEvent: "input.type",
		});
		expect(trOpen.state.doc.toString()).toBe("<section>hello</section>");
		expect(trOpen.state.selection.main.head).toBe(8);

		// Replace closing "section" -> "article" and confirm cursor shifts accurately
		const trClose = trOpen.state.update({
			changes: { from: 16, to: 23, insert: "article" },
			selection: EditorSelection.cursor(23),
			userEvent: "input.type",
		});
		expect(trClose.state.doc.toString()).toBe("<article>hello</article>");
		expect(trClose.state.selection.main.head).toBe(23);

		const shorter = trClose.state.update({
			changes: { from: 16, to: 23, insert: "p" },
			selection: EditorSelection.cursor(17),
			userEvent: "input.type",
		});
		expect(shorter.state.doc.toString()).toBe("<p>hello</p>");
		expect(shorter.state.selection.main.head).toBe(11);
	});

	it("disables paired tag rename when preview is not bound or file is not .md", () => {
		const unboundExt = createPfpdfEditorExtensions({
			getSettings: () => ({ ...DEFAULT_SETTINGS }),
			getFilePath: () => "Other.md",
			isPreviewBound: (fp) => fp === "Sample.md",
		});
		const unboundState = EditorState.create({
			doc: "<div>hello</div>",
			extensions: unboundExt,
		});
		const trUnbound = unboundState.update({
			changes: { from: 1, to: 4, insert: "section" },
			userEvent: "input.type",
		});
		expect(trUnbound.state.doc.toString()).toBe("<section>hello</div>");

		const nonMdExt = createPfpdfEditorExtensions({
			getSettings: () => ({ ...DEFAULT_SETTINGS }),
			getFilePath: () => "Sample.txt",
			isPreviewBound: () => true,
		});
		const nonMdState = EditorState.create({
			doc: "<div>hello</div>",
			extensions: nonMdExt,
		});
		const trNonMd = nonMdState.update({
			changes: { from: 1, to: 4, insert: "section" },
			userEvent: "input.type",
		});
		expect(trNonMd.state.doc.toString()).toBe("<section>hello</div>");
	});

	it("ignores undo and remote transactions in paired auto-rename filter", () => {
		const extensions = createPfpdfEditorExtensions({
			getSettings: () => ({ ...DEFAULT_SETTINGS }),
			getFilePath: () => "Sample.md",
			isPreviewBound: () => true,
		});
		const state = EditorState.create({
			doc: "<div>hello</div>",
			extensions,
		});

		const trUndo = state.update({
			changes: { from: 1, to: 4, insert: "span" },
			userEvent: "undo",
		});
		expect(trUndo.state.doc.toString()).toBe("<span>hello</div>");

		const trRemote = state.update({
			changes: { from: 1, to: 4, insert: "span" },
			annotations: Transaction.remote.of(true),
		});
		expect(trRemote.state.doc.toString()).toBe("<span>hello</div>");
	});

	it("stores diagnostics dispatched via diagnosticsUpdateEffect", () => {
		const extensions = createPfpdfEditorExtensions({
			getSettings: () => ({ ...DEFAULT_SETTINGS }),
			getFilePath: () => "Sample.md",
			isPreviewBound: () => true,
		});
		const state = EditorState.create({
			doc: "<div>unclosed",
			extensions,
		});

		const next = state.update({
			effects: diagnosticsUpdateEffect.of([
				{
					severity: "error",
					source: "html",
					message: "Unclosed HTML tag <div>.",
					line: 1,
					from: 0,
					to: 5,
				},
			]),
		}).state;

		expect(next.field(diagnosticsItemsField)).toHaveLength(1);
		expect(next.field(diagnosticsItemsField)[0].source).toBe("html");
	});
});
