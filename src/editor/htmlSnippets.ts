import { t } from "../i18n";

export interface SnippetSpec {
	id: string;
	label: string;
	triggerPrefix: string;
	description: () => string;
	/** Insertion text using `$0` to mark the final cursor position. */
	insertText: string;
}

export const DOCS_AS_CODE_SNIPPETS: readonly SnippetSpec[] = [
	{
		id: "snippet-script-inline",
		get label() { return t("<script>…</script> (inline JS)", "<script>…</script>（インライン JavaScript）"); },
		triggerPrefix: "script",
		description: () => t("Insert inline JavaScript block for programmable document rendering", "文書の描画に使うインライン JavaScript を挿入します"),
		insertText: "<script>\n  $0\n</script>",
	},
	{
		id: "snippet-script-module",
		label: '<script type="module">…</script>',
		triggerPrefix: "script",
		description: () => t("Insert ES module <script> block", "ES モジュールの <script> ブロックを挿入します"),
		insertText: '<script type="module">\n  $0\n</script>',
	},
	{
		id: "snippet-script-local",
		label: '<script src="./..."></script>',
		triggerPrefix: "script",
		description: () => t("Include a Vault-relative local JavaScript file", "保管庫内の JavaScript ファイルを相対パスで読み込みます"),
		insertText: '<script src="./$0"></script>',
	},
	{
		id: "snippet-style-inline",
		get label() { return t("<style>…</style> (inline CSS)", "<style>…</style>（インライン CSS）"); },
		triggerPrefix: "style",
		description: () => t("Insert inline CSS stylesheet block", "インラインの CSS スタイルシートを挿入します"),
		insertText: "<style>\n  $0\n</style>",
	},
	{
		id: "snippet-style-print",
		label: '<style media="print">…</style>',
		triggerPrefix: "style",
		description: () => t("Insert print / PDF specific CSS rules", "印刷や PDF 用の CSS ルールを挿入します"),
		insertText: '<style media="print">\n  $0\n</style>',
	},
	{
		id: "snippet-canvas-chart",
		get label() { return t("<canvas> + <script> (2D graphics)", "<canvas> + <script>（2D グラフィックス）"); },
		triggerPrefix: "canvas",
		description: () => t("Insert a <canvas> element paired with an inline 2D drawing script", "<canvas> と、そこに 2D 図形を描くスクリプトを挿入します"),
		insertText:
			'<canvas id="chart" width="600" height="320"></canvas>\n<script>\n  const canvas = document.getElementById("chart");\n  const ctx = canvas.getContext("2d");\n  $0\n</script>',
	},
	{
		id: "snippet-svg-diagram",
		get label() { return t("<svg>…</svg> (responsive diagram)", "<svg>…</svg>（表示幅に応じて伸縮する図）"); },
		triggerPrefix: "svg",
		description: () => t("Insert responsive SVG diagram container", "表示幅に合わせて伸縮する SVG の枠を挿入します"),
		insertText:
			'<svg viewBox="0 0 400 200" width="100%" xmlns="http://www.w3.org/2000/svg">\n  $0\n</svg>',
	},
	{
		id: "snippet-figure-caption",
		label: "<figure> + <figcaption>",
		triggerPrefix: "figure",
		description: () => t("Insert figure container with caption", "キャプション付きの図を挿入します"),
		insertText: "<figure>\n  $0\n  <figcaption></figcaption>\n</figure>",
	},
	{
		id: "snippet-page-break",
		get label() { return t('<div style="break-after: page;"> (page break)', '<div style="break-after: page;">（改ページ）'); },
		triggerPrefix: "div",
		description: () => t("Insert an explicit CSS Paged Media page break", "CSS Paged Media の指定で改ページを挿入します"),
		insertText: '<div style="break-after: page;"></div>$0',
	},
	{
		id: "snippet-two-columns",
		get label() { return t('<div class="columns"> (2-column grid)', '<div class="columns">（2 列のグリッド）'); },
		triggerPrefix: "div",
		description: () => t("Insert a two-column CSS Grid container", "CSS Grid を使った 2 列の枠を挿入します"),
		insertText:
			'<div style="display: grid; grid-template-columns: 1fr 1fr; gap: 1rem;">\n  <div>$0</div>\n  <div></div>\n</div>',
	},
	{
		id: "snippet-details",
		label: "<details> + <summary>",
		triggerPrefix: "details",
		description: () => t("Insert collapsible callout block", "折りたためる補足欄を挿入します"),
		insertText: "<details open>\n  <summary>$0</summary>\n  \n</details>",
	},
	{
		id: "snippet-link-css",
		label: '<link rel="stylesheet" href="./...">',
		triggerPrefix: "link",
		description: () => t("Link a Vault-relative local CSS stylesheet", "保管庫内の CSS スタイルシートを相対パスで読み込みます"),
		insertText: '<link rel="stylesheet" href="./$0">',
	},
];
