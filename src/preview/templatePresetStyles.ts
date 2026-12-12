import type { PfpdfTemplatePreset } from "../core/frontmatterPresets";
import { resolvePageDimensions, type PageDimensions } from "./paperSize";
import { LIVE_PAGE_CSS } from "./templateStyles";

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
