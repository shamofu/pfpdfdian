import { resolvePageDimensions } from "./paperSize";
import { measurementProbeCss } from "./templateMeasurement";
import { printTemplateStyles } from "./templatePrintStyles";

export const LIVE_PAGE_CSS = `${measurementProbeCss}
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
