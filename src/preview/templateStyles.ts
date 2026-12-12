import postcss from "postcss";
import parseValue from "postcss-value-parser";
import { createHtmlElement } from "../core/dom";
import { DEFAULT_PFPDF_PAGE_SIZE, type PfpdfPageSizePreset, type PfpdfTemplatePreset } from "../core/frontmatterPresets";
import { hasUnsupportedPageMargins } from "./templateMarginSupport";
import { measurementProbeCss } from "./templateMeasurement";

export interface PageDimensions {
	width: string;
	height: string;
	widthMm: number;
	heightMm: number;
	label: string;
}

type PresetPageSizes = {
	[Size in PfpdfPageSizePreset as Lowercase<Size>]: PageDimensions & { label: Size };
};

const STANDARD_PAGE_SIZES: Record<string, PageDimensions> = {
	a3: { label: "A3", width: "297mm", height: "420mm", widthMm: 297, heightMm: 420 },
	a4: { label: "A4", width: "210mm", height: "297mm", widthMm: 210, heightMm: 297 },
	a5: { label: "A5", width: "148mm", height: "210mm", widthMm: 148, heightMm: 210 },
	"jis-b4": { label: "JIS-B4", width: "257mm", height: "364mm", widthMm: 257, heightMm: 364 },
	"jis-b5": { label: "JIS-B5", width: "182mm", height: "257mm", widthMm: 182, heightMm: 257 },
	"iso-b4": { label: "ISO-B4", width: "250mm", height: "353mm", widthMm: 250, heightMm: 353 },
	"iso-b5": { label: "ISO-B5", width: "176mm", height: "250mm", widthMm: 176, heightMm: 250 },
	letter: { label: "Letter", width: "8.5in", height: "11in", widthMm: 215.9, heightMm: 279.4 },
	legal: { label: "Legal", width: "8.5in", height: "14in", widthMm: 215.9, heightMm: 355.6 },
} satisfies PresetPageSizes;

const DEFAULT_PAGE_DIMENSIONS = STANDARD_PAGE_SIZES[DEFAULT_PFPDF_PAGE_SIZE.toLowerCase()];

const CSS_LENGTH_RE = /^(\d+(?:\.\d+)?)(mm|cm|in|pt|px)$/i;

function toMillimeters(value: number, unit: string): number {
	switch (unit.toLowerCase()) {
		case "mm":
			return value;
		case "cm":
			return value * 10;
		case "in":
			return value * 25.4;
		case "pt":
			return (value * 25.4) / 72;
		case "px":
			return (value * 25.4) / 96;
		default:
			return value;
	}
}

export function resolvePageDimensions(pageSize: string): PageDimensions {
	const trimmed = (pageSize ?? "").trim();
	if (!trimmed) {
		return { ...DEFAULT_PAGE_DIMENSIONS };
	}

	const parts = trimmed.split(/\s+/);
	const firstLower = parts[0].toLowerCase();
	const preset = STANDARD_PAGE_SIZES[firstLower];
	if (preset) {
		const secondLower = parts[1]?.toLowerCase();
		if (secondLower === "landscape") {
			return {
				label: `${preset.label} landscape`,
				width: preset.height,
				height: preset.width,
				widthMm: preset.heightMm,
				heightMm: preset.widthMm,
			};
		}
		return { ...preset };
	}

	if (parts.length === 2) {
		const wMatch = CSS_LENGTH_RE.exec(parts[0]);
		const hMatch = CSS_LENGTH_RE.exec(parts[1]);
		if (wMatch && hMatch) {
			const wVal = Number.parseFloat(wMatch[1]);
			const hVal = Number.parseFloat(hMatch[1]);
			const wUnit = wMatch[2].toLowerCase();
			const hUnit = hMatch[2].toLowerCase();
			if (wVal > 0 && hVal > 0) {
				const width = `${wMatch[1]}${wUnit}`;
				const height = `${hMatch[1]}${hUnit}`;
				return {
					label: `${width} ${height}`,
					width,
					height,
					widthMm: Math.round(toMillimeters(wVal, wUnit) * 10) / 10,
					heightMm: Math.round(toMillimeters(hVal, hUnit) * 10) / 10,
				};
			}
		}
	}

	return { ...DEFAULT_PAGE_DIMENSIONS };
}

const LIVE_PAGE_CSS = `${measurementProbeCss}
.pfpdf-preview-viewport {
  padding: 8px;
  min-height: 100vh;
}

#pfpdf-paper-measure {
  position: fixed;
  visibility: hidden;
  pointer-events: none;
  width: var(--pfpdf-page-width);
  height: var(--pfpdf-page-height);
  inset: 0 auto auto 0;
}

#pfpdf-spread {
  position: relative;
  margin-inline: auto;
  overflow: clip;
}

#pfpdf-page-layer {
  position: absolute;
  inset: 0 auto auto 0;
  transform-origin: top left;
}

#pfpdf-document-root {
  position: absolute;
  background: transparent;
  box-shadow: none;
  border: 0;
  column-wrap: wrap;
  column-fill: auto;
  overflow-wrap: break-word;
}

#pfpdf-document-root [data-pfpdf-break-before],
#pfpdf-document-root [data-pfpdf-break-before] > :first-child { break-before: column !important; }
/* A forced print break can cancel the column break on the following block. */
#pfpdf-document-root [data-pfpdf-break-after] > :first-child { break-after: auto !important; }
#pfpdf-flow-end { height: 0; }
#pfpdf-blocks[data-pfpdf-slide] { display: contents; }
#pfpdf-document-root [data-pfpdf-toc-break] { break-after: column !important; }
#pfpdf-document-root.pfpdf-block-pagination [data-pfpdf-layout-unit] { position: absolute !important; }
#pfpdf-document-root.pfpdf-block-pagination .pfpdf-block { display: flow-root; }
#pfpdf-cover-reserve[hidden] { display: none !important; }
#pfpdf-cover-reserve:not([hidden]) { height: var(--pfpdf-body-height); break-after: column; }
:where(#pfpdf-document-root [data-pfpdf-slot="cover"]) {
  isolation: isolate;
  clip-path: var(--pfpdf-cover-paper-clip, none);
}
#pfpdf-document-root [data-pfpdf-standalone-cover] {
  position: absolute !important;
  box-sizing: border-box !important;
  left: var(--pfpdf-cover-x) !important;
  top: var(--pfpdf-cover-y) !important;
  width: var(--pfpdf-cover-width) !important;
  break-before: auto !important;
  break-after: auto !important;
}

.pfpdf-page-canvas {
  background: var(--pfpdf-paper-bg);
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.12);
  position: absolute;
}

`;

function buildBasePreviewCss(dims: PageDimensions): string {
	return `/* pfpdfdian live preview base (${dims.label}) */
:root {
  --pfpdf-page-width: ${dims.width};
  --pfpdf-page-height: ${dims.height};
  --pfpdf-bg-backdrop: transparent;
  --pfpdf-paper-bg: #ffffff;
  --pfpdf-text: #1f2328;
  --pfpdf-muted: #59636e;
  --pfpdf-accent: #1d4ed8;
  --pfpdf-accent-soft: #eff6ff;
  --pfpdf-border: #d8dee4;
  --pfpdf-code-bg: #f6f8fa;
  --pfpdf-code-text: #1f2328;
  --pfpdf-font-body: "Noto Sans JP", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Meiryo", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --pfpdf-font-heading: var(--pfpdf-font-body);
  --pfpdf-font-mono: "JetBrains Mono", "Cascadia Code", "Noto Sans Mono", "Consolas", monospace;
  --pfpdf-font-size: 14px;
  --pfpdf-line-height: 1.75;
  --pfpdf-page-padding-y: 18px;
  --pfpdf-page-padding-x: 18px;
}

*, *::before, *::after {
  box-sizing: border-box;
}

html { scrollbar-gutter: stable; }

html, body {
  margin: 0;
  padding: 0;
  background: var(--pfpdf-bg-backdrop);
  color: var(--pfpdf-text);
  font-family: var(--pfpdf-font-body);
  font-size: var(--pfpdf-font-size);
  line-height: var(--pfpdf-line-height);
  -webkit-font-smoothing: antialiased;
}

${LIVE_PAGE_CSS}
.pfpdf-confidential-badge {
  display: inline-block;
  padding: 3px 10px;
  margin-bottom: 14px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: #b91c1c;
  background: #fef2f2;
  border: 1px solid #fecaca;
  border-radius: 3px;
}

.pfpdf-cover {
  padding: 28px 0 32px;
  margin-bottom: 28px;
  border-bottom: 2px solid var(--pfpdf-border);
}

.pfpdf-cover-logo {
  display: block;
  max-height: 52px;
  max-width: 220px;
  margin-bottom: 18px;
  object-fit: contain;
}

.pfpdf-cover-series {
  font-size: 0.85em;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--pfpdf-accent);
  margin: 0 0 10px;
}

.pfpdf-cover-title {
  font-family: var(--pfpdf-font-heading);
  font-size: 2.1em;
  font-weight: 700;
  line-height: 1.3;
  margin: 0 0 16px;
  color: var(--pfpdf-text);
}

.pfpdf-cover-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  font-size: 0.92em;
  color: var(--pfpdf-muted);
}

.pfpdf-toc {
  margin: 0 0 28px;
  padding: 16px 20px;
  background: var(--pfpdf-code-bg);
  border: 1px solid var(--pfpdf-border);
  border-radius: 4px;
}

.pfpdf-toc-title {
  font-family: var(--pfpdf-font-heading);
  font-size: 1.05em;
  font-weight: 700;
  margin: 0 0 10px;
  color: var(--pfpdf-text);
}

.pfpdf-toc-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.pfpdf-toc-item {
  margin: 4px 0;
  line-height: 1.45;
}

.pfpdf-toc-item.pfpdf-toc-level-2 { padding-inline-start: 16px; }
.pfpdf-toc-item.pfpdf-toc-level-3 { padding-inline-start: 32px; }
.pfpdf-toc-item.pfpdf-toc-level-4 { padding-inline-start: 48px; }

.pfpdf-toc-item a {
  color: var(--pfpdf-text);
  text-decoration: none;
}

.pfpdf-toc-item a:hover {
  color: var(--pfpdf-accent);
  text-decoration: underline;
}

.pfpdf-block {
  position: relative;
  transition: background-color 180ms ease;
}

.pfpdf-block.pfpdf-sync-active {
  background-color: rgba(37, 99, 235, 0.08);
  outline: 2px solid rgba(37, 99, 235, 0.25);
  border-radius: 3px;
}

h1, h2, h3, h4, h5, h6 {
  font-family: var(--pfpdf-font-heading);
  font-weight: 700;
  line-height: 1.35;
  margin: 1.5em 0 0.65em;
  color: var(--pfpdf-text);
}

h1 {
  font-size: 1.75em;
  padding-bottom: 0.25em;
  border-bottom: 1.5px solid var(--pfpdf-border);
}

h2 {
  font-size: 1.38em;
  padding-bottom: 0.2em;
  border-bottom: 1px solid var(--pfpdf-border);
}

h3 { font-size: 1.15em; }
h4 { font-size: 1.02em; }

p { margin: 0 0 1em; }
ul, ol { margin: 0 0 1em; padding-inline-start: 1.75em; }
li { margin: 0.25em 0; }

a {
  color: var(--pfpdf-accent);
  text-decoration: underline;
  text-underline-offset: 2px;
}

blockquote {
  margin: 1em 0;
  padding: 0.6em 1em;
  border-inline-start: 4px solid var(--pfpdf-accent);
  background: var(--pfpdf-accent-soft);
  color: var(--pfpdf-muted);
}

blockquote > :last-child { margin-bottom: 0; }

code {
  font-family: var(--pfpdf-font-mono);
  font-size: 0.88em;
  padding: 0.15em 0.35em;
  background: var(--pfpdf-code-bg);
  color: var(--pfpdf-code-text);
  border-radius: 3px;
}

pre {
  margin: 1em 0;
  padding: 12px 16px;
  background: var(--pfpdf-code-bg);
  color: var(--pfpdf-code-text);
  border: 1px solid var(--pfpdf-border);
  border-radius: 5px;
  overflow-x: auto;
  line-height: 1.5;
}

pre code {
  padding: 0;
  background: transparent;
  color: inherit;
  font-size: 0.86em;
}

table {
  width: 100%;
  border-collapse: collapse;
  margin: 1.1em 0;
  font-size: 0.94em;
}

th, td {
  padding: 7px 10px;
  border: 1px solid var(--pfpdf-border);
  text-align: start;
}

th {
  background: var(--pfpdf-code-bg);
  font-weight: 700;
}

img, svg, canvas {
  max-width: 100%;
  height: auto;
}

hr {
  border: none;
  border-top: 1px solid var(--pfpdf-border);
  margin: 1.6em 0;
}

.pfpdf-math-block {
  margin: 1em 0;
  text-align: center;
  overflow-x: auto;
}

.pfpdf-mermaid {
  margin: 1.2em 0;
  text-align: center;
  overflow-x: auto;
}

.pfpdf-citation {
  font-size: 0.9em;
  text-decoration: none;
  font-weight: 500;
}

.pfpdf-citation-missing {
  color: #b91c1c;
  background: #fef2f2;
  padding: 0 3px;
  border-radius: 2px;
}

.pfpdf-references {
  margin-top: 32px;
  padding-top: 18px;
  border-top: 1.5px solid var(--pfpdf-border);
}

.pfpdf-references-title {
  font-family: var(--pfpdf-font-heading);
  font-size: 1.25em;
  margin: 0 0 12px;
}

.pfpdf-references-list {
  padding-inline-start: 1.8em;
  font-size: 0.92em;
}

.pfpdf-references-list li {
  margin-bottom: 6px;
}
`;
}

/** Preserve each style element's media gate when moving a template into an iframe. */
export function inlineStylesFromHead(doc: Document): string {
	return Array.from(doc.head.querySelectorAll<HTMLStyleElement>("style:not([disabled])"))
		.filter(el => {
			const type = el.getAttribute("type");
			return !type || type.toLowerCase() === "text/css";
		})
		.map(el => {
			const css = el.textContent ?? "";
			return el.media.trim() ? `@media ${el.media} {\n${css}\n}` : css;
		}).join("\n");
}

interface PrintPageSize { width: number; height: number }

function scopeTemplateSelector(selector: string): string {
	const documentName = /(?:html|body|:root)(?=$|[\s.#:>+~,)[\]]|\/\*)/iy;
	const escape = /\\(?:[\da-f]{1,6}(?:\r\n|[\t\n\f\r ])?|[\s\S])?/iy;
	let quote = "";
	let inAttribute = false;
	let canStartName = true;
	let result = "";
	let copied = 0;
	for (let i = 0; i < selector.length;) {
		const char = selector[i];
		if (char === "\\") {
			escape.lastIndex = i;
			escape.test(selector);
			i = escape.lastIndex;
			canStartName = false;
			continue;
		}
		if (quote) {
			if (char === quote) quote = "";
		} else if (selector.startsWith("/*", i)) {
			const end = selector.indexOf("*/", i + 2);
			i = end < 0 ? selector.length : end + 2;
			continue;
		} else if (char === '"' || char === "'") {
			quote = char;
		} else if (char === "[") {
			inAttribute = true;
		} else if (char === "]") {
			inAttribute = false;
		} else if (!inAttribute && canStartName) {
			documentName.lastIndex = i;
			const match = documentName.exec(selector);
			if (match) {
				const attr = match[0].toLowerCase() === "body" ? "body" : "html";
				result += selector.slice(copied, i) + "[data-pfpdf-template-" + attr + "]";
				i = documentName.lastIndex;
				copied = i;
				canStartName = false;
				continue;
			}
		}
		canStartName = !quote && !inAttribute && /[\s>+~,(]/.test(char);
		i++;
	}
	return result + selector.slice(copied);
}

function printViewportLengths(value: string, page: PrintPageSize): string {
	const pattern = /(?<![\w.#\\-])([+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?)(?:[dsl]?v)(min|max|w|h)\b/gi;
	if (!pattern.test(value)) return value;
	const w = `var(--pfpdf-print-vw, ${page.width / 100}px)`;
	const h = `var(--pfpdf-print-vh, ${page.height / 100}px)`;
	const parsed = parseValue(value);
	parsed.walk(node => {
		if (node.type === "function" && /^(?:url|src)$/i.test(node.value)) return false;
		if (node.type === "word") node.value = node.value.replace(pattern, (_m, n: string, axis: string) => {
			const unit = axis.toLowerCase();
			const length = unit === "w" ? w : unit === "h" ? h : `${unit}(${w}, ${h})`;
			return `calc(${n} * ${length})`;
		});
		return undefined;
	});
	return parsed.toString();
}

const defaultPrintPage = { width: 210 * 96 / 25.4, height: 297 * 96 / 25.4 };
const lastPrintStyles = new Map<boolean, { css: string; width: number; height: number; result: string }>();

/** Evaluate print media against the physical sheet, independent of the Live pane and zoom. */
export function printTemplateStyles(css: string, scopeForLive = false, page: PrintPageSize = defaultPrintPage): string {
	const cached = lastPrintStyles.get(scopeForLive);
	if (cached?.css === css && cached.width === page.width && cached.height === page.height) return cached.result;
	let root;
	try {
		root = postcss.parse(css, { from: undefined });
	} catch {
		// A browser ignores malformed rules while preserving subsequent valid template CSS.
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(css);
		root = postcss.parse(Array.from(sheet.cssRules, rule => rule.cssText).join("\n"), { from: undefined });
	}

	let frame: HTMLIFrameElement | undefined;
	function matchesPrint(query: string): boolean {
		const text = query.trim();
		if (/^(?:(?:only\s+)?(?:all|print)|not\s+screen)$/i.test(text)) return true;
		if (/^(?:(?:only\s+)?screen|not\s+(?:print|all))$/i.test(text)) return false;
		if (!frame) {
			// The empty initial about:blank document never receives template markup, scripts or styles.
			frame = createHtmlElement(document, "iframe");
			frame.setAttribute("aria-hidden", "true");
			frame.tabIndex = -1;
			frame.className = "pfpdfdian-media-frame";
			frame.style.setProperty("width", page.width + "px", "important");
			frame.style.setProperty("height", page.height + "px", "important");
			document.body.appendChild(frame);
			frame.getBoundingClientRect();
		}
		const simulated = text.replace(/^((?:(?:not|only)\s+)?)(print|screen)\b/i,
			(_match, prefix: string, type: string) => prefix + (type.toLowerCase() === "print" ? "all" : "pfpdf-non-print"));
		return frame.contentWindow?.matchMedia?.(simulated).matches ?? false;
	}
	try {
		// Walk inside grouping rules such as @supports and @layer; keep their own conditions and order.
		if (typeof CSS !== "undefined" && typeof CSS.supports === "function") {
			root.walkAtRules(/^supports$/i, rule => {
				if (!CSS.supports(rule.params)) rule.remove();
			});
		}
		const mediaRules: import("postcss").AtRule[] = [];
		root.walkAtRules(/^media$/i, rule => { mediaRules.push(rule); });
		for (const rule of mediaRules.reverse()) {
			if (!postcss.list.comma(rule.params).some(matchesPrint) || !rule.nodes) rule.remove();
			else rule.replaceWith(...rule.nodes);
		}
	} finally {
		frame?.remove();
	}
	const unknownMargins = hasUnsupportedPageMargins(root.toString());
	if (scopeForLive) {
		root.walkRules(rule => { rule.selector = scopeTemplateSelector(rule.raws.selector?.raw ?? rule.selector); });
		root.walkAtRules(/^scope$/i, rule => { rule.params = scopeTemplateSelector(rule.raws.params?.raw ?? rule.params); });
	}
	root.walkDecls(decl => { decl.value = printViewportLengths(decl.value, page); });
	const result = root.toString() + (unknownMargins ? "\n:root{--pfpdf-unsupported-page-margins:1}" : "");
	lastPrintStyles.set(scopeForLive, { css, width: page.width, height: page.height, result });
	return result;
}

let lastLiveStyles: { css: string; pageSize: string; result: string } | undefined;

export function liveTemplateStyles(css: string, pageSize: string): string {
	if (lastLiveStyles?.css === css && lastLiveStyles.pageSize === pageSize) return lastLiveStyles.result;
	const dims = resolvePageDimensions(pageSize);
	const result = printTemplateStyles(css, true, { width: dims.widthMm * 96 / 25.4, height: dims.heightMm * 96 / 25.4 }) + `\n:root { --pfpdf-page-width: ${dims.width}; --pfpdf-page-height: ${dims.height}; --pfpdf-paper-bg: white; }
html { scrollbar-gutter: stable; }
html, body { margin: 0; padding: 0; background: transparent; }
.pfpdf-preview-viewport { box-sizing: border-box; }
#pfpdf-blocks > .pfpdf-block.pfpdf-sync-active { outline: 2px solid #6495ed; }
${LIVE_PAGE_CSS}`;
	lastLiveStyles = { css, pageSize, result };
	return result;
}

const TEMPLATE_OVERRIDES: Record<PfpdfTemplatePreset, string> = {
	default: `/* pfpdf template: default */
:root {
  --pfpdf-accent: #1d4ed8;
  --pfpdf-accent-soft: #f0f6ff;
}
.pfpdf-cover {
  border-top: 4px solid var(--pfpdf-accent);
  padding-top: 24px;
}
`,
	academic: `/* pfpdf template: academic */
:root {
  --pfpdf-font-body: "Noto Serif JP", "Hiragino Mincho ProN", "Yu Mincho", "Times New Roman", Georgia, serif;
  --pfpdf-font-heading: "Noto Serif JP", "Hiragino Mincho ProN", "Yu Mincho", Georgia, serif;
  --pfpdf-font-size: 13.5px;
  --pfpdf-line-height: 1.7;
  --pfpdf-accent: #1e3a5f;
  --pfpdf-accent-soft: #f8fafc;
  --pfpdf-border: #cbd5e1;
}
.pfpdf-cover {
  text-align: center;
  border-bottom: 1.5px solid #1e293b;
  padding: 20px 0 24px;
}
.pfpdf-cover-logo {
  margin-inline: auto;
}
.pfpdf-cover-meta {
  justify-content: center;
}
h1, h2 {
  border-bottom: none;
}
table {
  border-top: 2px solid #1e293b;
  border-bottom: 2px solid #1e293b;
}
th, td {
  border-inline: none;
}
th {
  background: transparent;
  border-bottom: 1px solid #1e293b;
}
`,
	book: `/* pfpdf template: book */
:root {
  --pfpdf-font-body: "Noto Serif JP", "Hiragino Mincho ProN", "Yu Mincho", Georgia, serif;
  --pfpdf-font-heading: "Noto Serif JP", "Hiragino Mincho ProN", "Yu Mincho", Georgia, serif;
  --pfpdf-font-size: 14px;
  --pfpdf-line-height: 1.85;
  --pfpdf-accent: #44403c;
  --pfpdf-accent-soft: #fafaf9;
  --pfpdf-border: #d6d3d1;
}
.pfpdf-cover {
  padding: 48px 0 40px;
  border-top: 1px solid #44403c;
  border-bottom: 3px double #44403c;
}
.pfpdf-cover-title {
  font-size: 2.25em;
  letter-spacing: 0.02em;
}
h1 {
  margin-top: 2em;
  font-size: 1.65em;
  border-bottom: 1px solid #a8a29e;
  padding-bottom: 0.35em;
}
blockquote {
  font-style: italic;
  border-inline-start-width: 3px;
}
`,
	compact: `/* pfpdf template: compact */
:root {
  --pfpdf-font-size: 12.5px;
  --pfpdf-line-height: 1.52;
  --pfpdf-accent: #0f766e;
  --pfpdf-accent-soft: #f0fdfa;
}
.pfpdf-compact-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: 6px 16px;
  padding-bottom: 8px;
  margin-bottom: 14px;
  border-bottom: 2px solid var(--pfpdf-accent);
}
.pfpdf-compact-title {
  font-size: 1.35em;
  font-weight: 700;
  margin: 0;
}
.pfpdf-compact-meta {
  font-size: 0.85em;
  color: var(--pfpdf-muted);
}
.pfpdf-toc {
  padding: 10px 14px;
  margin-bottom: 16px;
}
h1 { font-size: 1.35em; margin: 1.1em 0 0.45em; }
h2 { font-size: 1.15em; margin: 0.95em 0 0.4em; }
h3 { font-size: 1.02em; margin: 0.8em 0 0.3em; }
p, ul, ol { margin-bottom: 0.65em; }
pre { padding: 8px 12px; }
th, td { padding: 4px 7px; }
`,
	notebook: `/* pfpdf template: notebook */
:root {
  --pfpdf-bg-backdrop: #e6e2d8;
  --pfpdf-paper-bg: #fdfcf7;
  --pfpdf-text: #292524;
  --pfpdf-muted: #57534e;
  --pfpdf-accent: #b45309;
  --pfpdf-accent-soft: #fffbeb;
  --pfpdf-border: #e7e0d2;
  --pfpdf-code-bg: #f5f1e6;
}
.pfpdf-page-canvas {
  border-inline-start: 6px solid #d97706;
}
.pfpdf-cover {
  border-bottom: 2px dashed #d6c7a9;
}
h1 {
  border-bottom: 2px dashed #d6c7a9;
  color: #78350f;
}
h2 {
  border-bottom: 1px dashed #e7e0d2;
  color: #92400e;
}
`,
	pfn: `/* pfpdf template: pfn */
:root {
  --pfpdf-accent: #003b95;
  --pfpdf-accent-soft: #eef4ff;
  --pfpdf-border: #cbd5e1;
  --pfpdf-code-bg: #0f172a;
  --pfpdf-code-text: #e2e8f0;
}
.pfpdf-cover {
  margin: calc(-1 * var(--pfpdf-page-padding-y)) calc(-1 * var(--pfpdf-page-padding-x)) 28px;
  padding: 40px var(--pfpdf-page-padding-x) 36px;
  background: linear-gradient(135deg, #002b75 0%, #0047ab 60%, #1d6ce0 100%);
  color: #ffffff;
  border-bottom: none;
}
.pfpdf-cover-series {
  color: #bfdbfe;
}
.pfpdf-cover-title {
  color: #ffffff;
}
.pfpdf-cover-meta {
  color: #dbeafe;
}
h1 {
  color: #003b95;
  border-bottom: 2px solid #003b95;
}
h2 {
  color: #0f2d63;
  border-bottom: 1px solid #cbd5e1;
}
th {
  background: #003b95;
  color: #ffffff;
  border-color: #003b95;
}
code {
  background: #edf2f7;
  color: #1e293b;
}
pre {
  background: #0f172a;
  color: #e2e8f0;
  border-color: #1e293b;
}
`,
	technical: `/* pfpdf template: technical */
:root {
  --pfpdf-accent: #0369a1;
  --pfpdf-accent-soft: #f0f9ff;
  --pfpdf-border: #cbd5e1;
  --pfpdf-code-bg: #f1f5f9;
  --pfpdf-font-size: 13.5px;
  --pfpdf-line-height: 1.65;
}
.pfpdf-cover {
  border-inline-start: 5px solid var(--pfpdf-accent);
  padding-inline-start: 18px;
  border-bottom: 1px solid var(--pfpdf-border);
}
.pfpdf-cover-series {
  font-family: var(--pfpdf-font-mono);
}
h1 {
  border-bottom: 2px solid var(--pfpdf-accent);
}
h2 {
  border-inline-start: 3px solid var(--pfpdf-accent);
  padding-inline-start: 10px;
  border-bottom: none;
}
pre {
  border-inline-start: 3px solid var(--pfpdf-accent);
}
`,
};

export function getTemplatePresetCss(
	preset: PfpdfTemplatePreset,
	pageSize: string,
): string {
	const dims = resolvePageDimensions(pageSize);
	const override = TEMPLATE_OVERRIDES[preset] ?? TEMPLATE_OVERRIDES.default;
	return `${buildBasePreviewCss(dims)}\n${override}`;
}
