import type { PreviewBridgeDocument } from "../../src/preview/iframeBridge";

export function createSampleDoc(): PreviewBridgeDocument {
	return {
		lang: "ja",
		dir: "auto",
		title: "Live Preview Test",
		templateCss: "body { color: #111; }",
		headerHtml: '<div data-pfpdf-template-html><div data-pfpdf-template-body>' +
			'<header data-pfpdf-slot="cover"><h1>Live Preview Test</h1></header>' +
			'<main data-pfpdf-slot="content"><!--pfpdfdian-live-content--></main></div></div>',
		blocks: [
			{
				id: "blk-0",
				sourceFile: "note.md",
				startLine: 1,
				endLine: 1,
				html: '<div class="pfpdf-block" data-pfpdf-block-id="blk-0" data-source-file="note.md" data-source-line="1" data-source-line-end="1"><p>First paragraph</p></div>',
				hash: "h0",
				hasScriptOrStyle: false,
			},
			{
				id: "blk-1",
				sourceFile: "note.md",
				startLine: 3,
				endLine: 3,
				html: '<div class="pfpdf-block" data-pfpdf-block-id="blk-1" data-source-file="note.md" data-source-line="3" data-source-line-end="3"><p>Second paragraph</p></div>',
				hash: "h1",
				hasScriptOrStyle: false,
			},
			{
				id: "blk-2",
				sourceFile: "note.md",
				startLine: 5,
				endLine: 6,
				html: '<div class="pfpdf-block" data-pfpdf-block-id="blk-2" data-source-file="note.md" data-source-line="5" data-source-line-end="6"><div id="target"></div><script>document.getElementById("target").textContent = "from-js";</script></div>',
				hash: "h2",
				hasScriptOrStyle: true,
			},
		],
		footerHtml: "",
	};
}
