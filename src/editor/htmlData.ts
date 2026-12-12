import { t } from "../i18n";
import {
	DEFAULT_PFPDF_DIRECTION,
	DEFAULT_PFPDF_PAGE_SIZE,
	DEFAULT_PFPDF_TEMPLATE,
	PFPDF_DIRECTIONS,
	PFPDF_PAGE_SIZES,
	PFPDF_TEMPLATE_PRESETS,
} from "../core/frontmatterPresets";

export interface HtmlTagSpec {
	name: string;
	description: () => string;
	void?: boolean;
	defaultAttrs?: readonly string[];
}

export interface HtmlAttrSpec {
	name: string;
	description: () => string;
	values?: readonly string[];
	boolean?: boolean;
}

export interface SnippetSpec {
	id: string;
	label: string;
	triggerPrefix: string;
	description: () => string;
	/** Insertion text using `$0` to mark the final cursor position. */
	insertText: string;
}

export type PfpdfFrontMatterKeyType =
	| "string"
	| "boolean"
	| "enum"
	| "string-or-array"
	| "string-or-false";

export interface PfpdfFrontMatterKeySpec {
	key: string;
	description: () => string;
	type: PfpdfFrontMatterKeyType;
	enumValues?: readonly string[];
	defaultValue?: string;
}

function defaultFirst<T>(values: readonly T[], defaultValue: NoInfer<T>): readonly T[] {
	return [defaultValue, ...values.filter(value => value !== defaultValue)];
}

export const PFPDF_TEMPLATE_OPTIONS = PFPDF_TEMPLATE_PRESETS;
export const PFPDF_PAGE_SIZE_OPTIONS = defaultFirst(PFPDF_PAGE_SIZES, DEFAULT_PFPDF_PAGE_SIZE);
export const PFPDF_DIR_OPTIONS = defaultFirst(PFPDF_DIRECTIONS, DEFAULT_PFPDF_DIRECTION);

export const VOID_HTML_TAGS: ReadonlySet<string> = new Set([
	"area",
	"base",
	"br",
	"col",
	"embed",
	"hr",
	"img",
	"input",
	"link",
	"meta",
	"param",
	"source",
	"track",
	"wbr",
]);

export const HTML_TAG_SPECS: readonly HtmlTagSpec[] = [
	// Document & layout structure
	{ name: "div", description: () => t("Generic block container", "汎用のブロックコンテナー") },
	{ name: "span", description: () => t("Generic inline container", "汎用のインラインコンテナー") },
	{ name: "section", description: () => t("Thematic document section", "テーマごとに分けた文書の節") },
	{ name: "article", description: () => t("Self-contained composition", "単独で読める記事") },
	{ name: "header", description: () => t("Introductory content / header", "導入部分やヘッダー") },
	{ name: "footer", description: () => t("Footer for section or document", "節または文書のフッター") },
	{ name: "nav", description: () => t("Navigation links section", "ナビゲーションリンクをまとめる領域") },
	{ name: "aside", description: () => t("Sidebar or callout content", "補足情報やサイドバー") },
	{ name: "main", description: () => t("Dominant main content", "文書の主要な内容") },
	{ name: "figure", description: () => t("Self-contained figure with caption", "キャプションを付けられる図") },
	{ name: "figcaption", description: () => t("Caption for a <figure>", "<figure> のキャプション") },
	{ name: "details", description: () => t("Disclosure widget", "内容を開閉できる要素") },
	{ name: "summary", description: () => t("Summary heading for <details>", "<details> の見出し") },

	// Programmable Docs as Code elements
	{ name: "script", description: () => t("Inline or external JavaScript block", "インラインまたは外部の JavaScript") },
	{ name: "style", description: () => t("Inline CSS stylesheet block", "インラインの CSS スタイルシート") },
	{ name: "link", description: () => t("External stylesheet or resource link", "外部のスタイルシートやリソースへのリンク"), void: true },
	{ name: "canvas", description: () => t("2D/WebGL programmable graphics canvas", "2D や WebGL で描画するキャンバス") },
	{ name: "svg", description: () => t("Scalable Vector Graphics container", "SVG のコンテナー") },
	{ name: "template", description: () => t("Inert HTML template fragment", "そのままでは表示されない HTML テンプレート") },

	// SVG primitives
	{ name: "g", description: () => t("SVG group container", "SVG の要素をまとめるグループ") },
	{ name: "path", description: () => t("SVG vector path", "SVG のパス") },
	{ name: "rect", description: () => t("SVG rectangle", "SVG の長方形") },
	{ name: "circle", description: () => t("SVG circle", "SVG の円") },
	{ name: "ellipse", description: () => t("SVG ellipse", "SVG の楕円") },
	{ name: "line", description: () => t("SVG straight line", "SVG の直線") },
	{ name: "polyline", description: () => t("SVG open polyline", "SVG の開いた折れ線") },
	{ name: "polygon", description: () => t("SVG closed polygon", "SVG の閉じた多角形") },
	{ name: "text", description: () => t("SVG text element", "SVG のテキスト") },
	{ name: "tspan", description: () => t("SVG text span", "SVG テキストの一部分") },
	{ name: "defs", description: () => t("SVG reusable definitions", "再利用する SVG 要素の定義") },
	{ name: "linearGradient", description: () => t("SVG linear gradient definition", "SVG の線形グラデーション") },
	{ name: "radialGradient", description: () => t("SVG radial gradient definition", "SVG の放射状グラデーション") },
	{ name: "stop", description: () => t("SVG gradient color stop", "SVG グラデーションの色の変化点") },
	{ name: "marker", description: () => t("SVG line/path marker", "SVG の線やパスに付けるマーカー") },
	{ name: "use", description: () => t("SVG reusable element reference", "再利用する SVG 要素への参照") },

	// Text & headings
	{ name: "p", description: () => t("Paragraph", "段落") },
	{ name: "h1", description: () => t("Level 1 heading", "レベル 1 の見出し") },
	{ name: "h2", description: () => t("Level 2 heading", "レベル 2 の見出し") },
	{ name: "h3", description: () => t("Level 3 heading", "レベル 3 の見出し") },
	{ name: "h4", description: () => t("Level 4 heading", "レベル 4 の見出し") },
	{ name: "h5", description: () => t("Level 5 heading", "レベル 5 の見出し") },
	{ name: "h6", description: () => t("Level 6 heading", "レベル 6 の見出し") },
	{ name: "a", description: () => t("Hyperlink anchor", "ハイパーリンク") },
	{ name: "br", description: () => t("Line break", "改行"), void: true },
	{ name: "hr", description: () => t("Thematic break / horizontal rule", "話題の区切りや水平線"), void: true },
	{ name: "blockquote", description: () => t("Extended quotation", "長い引用") },
	{ name: "pre", description: () => t("Preformatted text block", "整形済みテキスト") },
	{ name: "code", description: () => t("Inline code fragment", "文中のコード") },
	{ name: "strong", description: () => t("Strong importance (bold)", "重要な箇所（太字）") },
	{ name: "em", description: () => t("Stress emphasis (italic)", "強調する箇所（斜体）") },
	{ name: "mark", description: () => t("Highlighted reference text", "ハイライトする箇所") },
	{ name: "small", description: () => t("Side-comment / small print", "注釈や細則") },
	{ name: "sub", description: () => t("Subscript text", "下付き文字") },
	{ name: "sup", description: () => t("Superscript text", "上付き文字") },
	{ name: "kbd", description: () => t("Keyboard input", "キーボード入力") },
	{ name: "abbr", description: () => t("Abbreviation or acronym", "略語や頭字語") },
	{ name: "time", description: () => t("Machine-readable date/time", "機械が読み取れる日付や時刻") },
	{ name: "ruby", description: () => t("Ruby annotation (furigana)", "ルビ（ふりがな）") },
	{ name: "rt", description: () => t("Ruby text component", "ルビの注釈文字") },
	{ name: "rp", description: () => t("Ruby fallback parenthesis", "ルビを表示できない場合に使う括弧") },

	// Lists
	{ name: "ul", description: () => t("Unordered list", "順序なしリスト") },
	{ name: "ol", description: () => t("Ordered list", "順序付きリスト") },
	{ name: "li", description: () => t("List item", "リストの項目") },
	{ name: "dl", description: () => t("Description list", "説明リスト") },
	{ name: "dt", description: () => t("Description term", "説明する用語") },
	{ name: "dd", description: () => t("Description details", "用語の説明") },

	// Tables
	{ name: "table", description: () => t("Tabular data", "表形式のデータ") },
	{ name: "caption", description: () => t("Table caption", "表のキャプション") },
	{ name: "thead", description: () => t("Table header group", "表の見出し行") },
	{ name: "tbody", description: () => t("Table body group", "表の本体") },
	{ name: "tfoot", description: () => t("Table footer group", "表のフッター行") },
	{ name: "tr", description: () => t("Table row", "表の行") },
	{ name: "th", description: () => t("Table header cell", "表の見出しセル") },
	{ name: "td", description: () => t("Table data cell", "表のデータセル") },
	{ name: "colgroup", description: () => t("Table column group", "表の列グループ") },
	{ name: "col", description: () => t("Table column properties", "表の列の属性"), void: true },

	// Media & interactive
	{ name: "img", description: () => t("Embedded image", "埋め込み画像"), void: true },
	{ name: "picture", description: () => t("Responsive image container", "表示環境に応じて画像を切り替えるコンテナー") },
	{ name: "source", description: () => t("Media resource source", "メディアの読み込み元"), void: true },
	{ name: "iframe", description: () => t("Nested browsing context", "別の文書を埋め込むフレーム") },
	{ name: "form", description: () => t("Interactive form", "入力フォーム") },
	{ name: "input", description: () => t("Form input control", "フォームの入力欄"), void: true },
	{ name: "button", description: () => t("Clickable button", "ボタン") },
	{ name: "label", description: () => t("Form control caption", "フォームの入力欄に付けるラベル") },
	{ name: "select", description: () => t("Drop-down option list", "ドロップダウンリスト") },
	{ name: "option", description: () => t("Option inside <select>", "<select> の選択肢") },
	{ name: "textarea", description: () => t("Multi-line text input", "複数行のテキスト入力欄") },
	{ name: "meter", description: () => t("Scalar measurement gauge", "測定値を示すゲージ") },
	{ name: "progress", description: () => t("Task completion progress bar", "作業の進捗バー") },
];

export const GLOBAL_HTML_ATTRS: readonly HtmlAttrSpec[] = [
	{ name: "id", description: () => t("Unique element identifier", "要素に固有の識別子") },
	{ name: "class", description: () => t("Space-separated CSS class list", "空白で区切った CSS クラス名") },
	{ name: "style", description: () => t("Inline CSS style declarations", "インラインの CSS 宣言") },
	{ name: "title", description: () => t("Advisory tooltip text", "ツールチップに表示する説明") },
	{ name: "lang", description: () => t("BCP 47 language tag", "BCP 47 の言語タグ"), values: ["ja", "en", "en-US"] },
	{ name: "dir", description: () => t("Text directionality", "テキストの書字方向"), values: ["auto", "ltr", "rtl"] },
	{ name: "hidden", description: () => t("Hide element from rendering", "要素を非表示にする"), boolean: true },
	{ name: "role", description: () => t("ARIA landmark or widget role", "ARIA のランドマークやウィジェットの役割") },
	{ name: "aria-label", description: () => t("Accessible element label", "支援技術に伝える要素名") },
	{ name: "aria-hidden", description: () => t("Hide from accessibility tree", "アクセシビリティツリーから除外する"), values: ["true", "false"] },
	{ name: "data-", description: () => t("Custom data attribute prefix", "独自のデータ属性に付ける接頭辞") },
];

export const TAG_SPECIFIC_ATTRS: Readonly<Record<string, readonly HtmlAttrSpec[]>> = {
	script: [
		{
			name: "type",
			description: () => t("Script MIME type or module mode", "スクリプトの MIME タイプまたはモジュール指定"),
			values: ["module", "text/javascript", "importmap", "application/json"],
		},
		{ name: "src", description: () => t("Relative or HTTPS script URL", "スクリプトの相対 URL または HTTPS URL") },
		{ name: "defer", description: () => t("Execute script after document parsing", "文書の解析後にスクリプトを実行する"), boolean: true },
		{ name: "async", description: () => t("Execute script asynchronously", "スクリプトを非同期で実行する"), boolean: true },
		{ name: "nomodule", description: () => t("Skip execution in ES module browsers", "ES モジュール対応ブラウザーでは実行しない"), boolean: true },
		{
			name: "crossorigin",
			description: () => t("CORS settings attribute", "CORS の設定"),
			values: ["anonymous", "use-credentials"],
		},
		{ name: "integrity", description: () => t("Subresource Integrity hash", "Subresource Integrity のハッシュ値") },
	],
	style: [
		{
			name: "media",
			description: () => t("Media query restricting stylesheet application", "スタイルシートの適用条件を指定するメディアクエリ"),
			values: ["print", "screen", "all"],
		},
		{ name: "type", description: () => t("Stylesheet MIME type", "スタイルシートの MIME タイプ"), values: ["text/css"] },
	],
	link: [
		{
			name: "rel",
			description: () => t("Relationship to linked resource", "リンク先のリソースとの関係"),
			values: ["stylesheet", "preconnect", "icon"],
		},
		{ name: "href", description: () => t("Relative or HTTPS stylesheet URL", "スタイルシートの相対 URL または HTTPS URL") },
		{
			name: "media",
			description: () => t("Media query for linked stylesheet", "リンク先のスタイルシートに適用するメディアクエリ"),
			values: ["print", "screen", "all"],
		},
		{ name: "type", description: () => t("Linked resource MIME type", "リンク先の MIME タイプ"), values: ["text/css"] },
	],
	canvas: [
		{ name: "width", description: () => t("Canvas bitmap width in CSS pixels", "キャンバスのビットマップの幅（CSS ピクセル）") },
		{ name: "height", description: () => t("Canvas bitmap height in CSS pixels", "キャンバスのビットマップの高さ（CSS ピクセル）") },
	],
	svg: [
		{ name: "viewBox", description: () => t("SVG coordinate system (min-x min-y width height)", "SVG の座標系（min-x min-y width height）") },
		{ name: "width", description: () => t("Rendered SVG width", "SVG の表示幅") },
		{ name: "height", description: () => t("Rendered SVG height", "SVG の表示高さ") },
		{
			name: "xmlns",
			description: () => t("SVG XML namespace", "SVG の XML 名前空間"),
			values: ["http://www.w3.org/2000/svg"],
		},
		{
			name: "preserveAspectRatio",
			description: () => t("Aspect ratio scaling alignment", "拡大縮小時の縦横比と配置"),
			values: ["xMidYMid meet", "xMidYMid slice", "none"],
		},
		{ name: "fill", description: () => t("Default fill paint", "既定の塗りつぶし") },
		{ name: "stroke", description: () => t("Default stroke paint", "既定の線の色や模様") },
	],
	path: [
		{ name: "d", description: () => t("SVG path commands", "SVG パスの描画命令") },
		{ name: "fill", description: () => t("Fill color or none", "塗りつぶしの色または none") },
		{ name: "stroke", description: () => t("Stroke color", "線の色") },
		{ name: "stroke-width", description: () => t("Stroke width", "線の幅") },
		{
			name: "stroke-linecap",
			description: () => t("Shape at open subpath ends", "開いたパスの端の形状"),
			values: ["butt", "round", "square"],
		},
		{
			name: "stroke-linejoin",
			description: () => t("Shape at path corners", "パスの角の形状"),
			values: ["miter", "round", "bevel"],
		},
		{ name: "transform", description: () => t("SVG coordinate transform", "SVG の座標変換") },
		{ name: "opacity", description: () => t("Element opacity (0–1)", "要素の不透明度（0～1）") },
	],
	rect: [
		{ name: "x", description: () => t("Top-left X coordinate", "左上の X 座標") },
		{ name: "y", description: () => t("Top-left Y coordinate", "左上の Y 座標") },
		{ name: "width", description: () => t("Rectangle width", "長方形の幅") },
		{ name: "height", description: () => t("Rectangle height", "長方形の高さ") },
		{ name: "rx", description: () => t("Horizontal corner radius", "角の水平方向の半径") },
		{ name: "ry", description: () => t("Vertical corner radius", "角の垂直方向の半径") },
		{ name: "fill", description: () => t("Fill paint", "塗りつぶしの色や模様") },
		{ name: "stroke", description: () => t("Stroke paint", "線の色や模様") },
		{ name: "stroke-width", description: () => t("Stroke width", "線の幅") },
	],
	circle: [
		{ name: "cx", description: () => t("Center X coordinate", "中心の X 座標") },
		{ name: "cy", description: () => t("Center Y coordinate", "中心の Y 座標") },
		{ name: "r", description: () => t("Circle radius", "円の半径") },
		{ name: "fill", description: () => t("Fill paint", "塗りつぶしの色や模様") },
		{ name: "stroke", description: () => t("Stroke paint", "線の色や模様") },
		{ name: "stroke-width", description: () => t("Stroke width", "線の幅") },
	],
	line: [
		{ name: "x1", description: () => t("Start X coordinate", "始点の X 座標") },
		{ name: "y1", description: () => t("Start Y coordinate", "始点の Y 座標") },
		{ name: "x2", description: () => t("End X coordinate", "終点の X 座標") },
		{ name: "y2", description: () => t("End Y coordinate", "終点の Y 座標") },
		{ name: "stroke", description: () => t("Stroke paint", "線の色や模様") },
		{ name: "stroke-width", description: () => t("Stroke width", "線の幅") },
	],
	text: [
		{ name: "x", description: () => t("Text X coordinate", "テキストの X 座標") },
		{ name: "y", description: () => t("Text Y coordinate", "テキストの Y 座標") },
		{ name: "dx", description: () => t("Horizontal shift", "水平方向の移動量") },
		{ name: "dy", description: () => t("Vertical shift", "垂直方向の移動量") },
		{
			name: "text-anchor",
			description: () => t("Horizontal text alignment", "テキストの水平方向の配置"),
			values: ["start", "middle", "end"],
		},
		{
			name: "dominant-baseline",
			description: () => t("Vertical baseline alignment", "ベースラインの垂直方向の配置"),
			values: ["auto", "middle", "central", "hanging"],
		},
		{ name: "font-size", description: () => t("Font size", "フォントサイズ") },
		{ name: "fill", description: () => t("Text fill color", "文字の塗りつぶし色") },
	],
	img: [
		{ name: "src", description: () => t("Image path or URL", "画像のパスまたは URL") },
		{ name: "alt", description: () => t("Alternative text description", "画像の代替テキスト") },
		{ name: "width", description: () => t("Image width", "画像の幅") },
		{ name: "height", description: () => t("Image height", "画像の高さ") },
		{ name: "loading", description: () => t("Image loading mode", "画像を読み込むタイミング"), values: ["lazy", "eager"] },
	],
	a: [
		{ name: "href", description: () => t("Target URL or anchor", "リンク先の URL またはアンカー") },
		{ name: "target", description: () => t("Browsing context", "リンク先を開く場所"), values: ["_blank", "_self"] },
		{ name: "rel", description: () => t("Link relationship", "リンク先との関係"), values: ["noopener noreferrer"] },
		{ name: "download", description: () => t("Suggest filename for download", "ダウンロード時のファイル名の候補") },
	],
	td: [
		{ name: "colspan", description: () => t("Number of columns spanned", "セルが占める列数") },
		{ name: "rowspan", description: () => t("Number of rows spanned", "セルが占める行数") },
	],
	th: [
		{ name: "colspan", description: () => t("Number of columns spanned", "セルが占める列数") },
		{ name: "rowspan", description: () => t("Number of rows spanned", "セルが占める行数") },
		{ name: "scope", description: () => t("Header cell scope", "見出しセルが適用される範囲"), values: ["col", "row", "colgroup", "rowgroup"] },
	],
	details: [
		{ name: "open", description: () => t("Whether details are expanded", "詳細を展開するかどうか"), boolean: true },
	],
	ol: [
		{ name: "start", description: () => t("Starting integer value", "番号の開始値") },
		{ name: "type", description: () => t("Numbering type", "番号の種類"), values: ["1", "a", "A", "i", "I"] },
		{ name: "reversed", description: () => t("Count list downward", "番号を降順にする"), boolean: true },
	],
	input: [
		{
			name: "type",
			description: () => t("Input control type", "入力欄の種類"),
			values: ["text", "number", "checkbox", "radio", "range", "color", "date"],
		},
		{ name: "name", description: () => t("Control name", "入力欄の名前") },
		{ name: "value", description: () => t("Control value", "入力欄の値") },
		{ name: "placeholder", description: () => t("Hint text", "入力例やヒント") },
		{ name: "checked", description: () => t("Checked state", "チェックの有無"), boolean: true },
		{ name: "disabled", description: () => t("Disable input", "入力を無効にする"), boolean: true },
	],
	iframe: [
		{ name: "src", description: () => t("Embedded document URL", "埋め込む文書の URL") },
		{ name: "width", description: () => t("Frame width", "フレームの幅") },
		{ name: "height", description: () => t("Frame height", "フレームの高さ") },
		{ name: "sandbox", description: () => t("Sandbox restrictions", "サンドボックスの制限") },
	],
};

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

export const PFPDF_FM_KEY_SPECS: readonly PfpdfFrontMatterKeySpec[] = [
	{
		key: "title",
		description: () => t("Document cover title (supports <br> line breaks)", "表紙のタイトル（<br> で改行）"),
		type: "string",
	},
	{
		key: "author",
		description: () => t("Document author name(s)", "文書の著者名"),
		type: "string",
	},
	{
		key: "date",
		description: () => t("Publication or revision date", "公開日または改訂日"),
		type: "string",
	},
	{
		key: "series",
		description: () => t("Document series or report label", "文書のシリーズ名または報告書名"),
		type: "string",
	},
	{
		key: "template",
		description: () => t("Bundled pfpdf template preset", "pfpdf に付属するテンプレート"),
		type: "enum",
		enumValues: PFPDF_TEMPLATE_OPTIONS,
		defaultValue: DEFAULT_PFPDF_TEMPLATE,
	},
	{
		key: "page_size",
		description: () => t("Page size preset or explicit CSS dimensions (e.g. 210mm 297mm)", "用紙サイズのプリセットまたは CSS で指定する寸法（例 210mm 297mm）"),
		type: "enum",
		enumValues: PFPDF_PAGE_SIZE_OPTIONS,
		defaultValue: DEFAULT_PFPDF_PAGE_SIZE,
	},
	{
		key: "lang",
		description: () => t("BCP 47 document language tag", "文書の言語を示す BCP 47 タグ"),
		type: "enum",
		enumValues: ["ja", "en", "en-US", "zh", "ko"],
		defaultValue: "ja",
	},
	{
		key: "dir",
		description: () => t("Document text direction", "文書の書字方向"),
		type: "enum",
		enumValues: PFPDF_DIR_OPTIONS,
		defaultValue: DEFAULT_PFPDF_DIRECTION,
	},
	{
		key: "toc",
		description: () => t("Generate automatic table of contents", "目次を自動生成する"),
		type: "boolean",
		enumValues: ["true", "false"],
		defaultValue: "true",
	},
	{
		key: "confidential",
		description: () => t("Display confidential watermark/badge", "機密文書を示す透かしやバッジを表示する"),
		type: "boolean",
		enumValues: ["true", "false"],
		defaultValue: "false",
	},
	{
		key: "logo",
		description: () => t("Cover logo image path or false to hide", "表紙のロゴ画像のパス（false で非表示）"),
		type: "string-or-false",
		enumValues: ["false"],
	},
	{
		key: "bibliography",
		description: () => t("BibTeX .bib file path or list of paths for \\cite{}", "\\cite{} で使う BibTeX ファイルのパスまたはパスのリスト"),
		type: "string-or-array",
	},
];
