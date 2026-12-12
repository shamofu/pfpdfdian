import { t } from "../i18n";
import { mapCombinedLineToSource, type CollectedDocument } from "../core/collector";
import { fnv1aHash } from "../core/hash";
import type { DiagnosticItem } from "../core/types";
import type { ExtractedMermaidItem } from "./markdownBlocks";
import { escapeHtml } from "./markdownHtml";
import type { ExtractedMathItem } from "./markdownPreprocess";
import { getMathCache, getMermaidCache, type MathRenderer, type MermaidRenderer, type PreviewRenderCache } from "./previewRenderCache";

export interface PreviewRenderOptions {
	renderMath?: MathRenderer;
	renderMermaid?: MermaidRenderer;
	cache?: PreviewRenderCache;
}

export async function renderMarkdownExtensions(
	doc: CollectedDocument,
	options: PreviewRenderOptions,
	diagnostics: DiagnosticItem[],
	mathItems: ExtractedMathItem[],
	mermaidItems: ExtractedMermaidItem[],
) {
	const renderedMath = new Map<number, string>();
	if (mathItems.length > 0) {
		const mathCache = options.renderMath
			? getMathCache(options.renderMath, options.cache)
			: null;

		for (const item of mathItems) {
			if (options.renderMath && mathCache) {
				const cacheKey = `${item.displayMode ? "D" : "I"}:${item.tex}`;
				let html = mathCache.get(cacheKey);
				if (html === undefined) {
					try {
						html = await options.renderMath(item.tex, item.displayMode);
						mathCache.set(cacheKey, html);
					} catch (err) {
						const loc = mapCombinedLineToSource(doc, item.combinedLine);
						const errMsg = err instanceof Error ? err.message : String(err);
						diagnostics.push({
							severity: "warning",
							source: "preview",
							message: t("Math rendering failed: {message}", "数式を表示できませんでした。{message}", { message: errMsg }),
							line: loc.line,
							from: 0,
							to: 0,
							filePath: loc.filePath,
						});
						html = `<code class="pfpdf-math-error">${escapeHtml(item.tex)}</code>`;
					}
				}
				renderedMath.set(item.id, html);
			} else {
				const cls = item.displayMode
					? "pfpdf-math-fallback-block"
					: "pfpdf-math-fallback-inline";
				renderedMath.set(
					item.id,
					`<code class="${cls}">${escapeHtml(item.tex)}</code>`,
				);
			}
		}
	}

	const renderedMermaid = new Map<number, string>();
	if (mermaidItems.length > 0) {
		const mermaidCache = options.renderMermaid
			? getMermaidCache(options.renderMermaid, options.cache)
			: null;

		for (const item of mermaidItems) {
			if (options.renderMermaid && mermaidCache) {
				const cacheKey = item.code;
				let svg = mermaidCache.get(cacheKey);
				if (svg === undefined) {
					const diagramId = `pfpdf-mermaid-${fnv1aHash(item.code).slice(0, 10)}`;
					try {
						svg = await options.renderMermaid(item.code, diagramId);
						mermaidCache.set(cacheKey, svg);
					} catch (err) {
						const loc = mapCombinedLineToSource(doc, item.combinedLine);
						const errMsg = err instanceof Error ? err.message : String(err);
						diagnostics.push({
							severity: "warning",
							source: "preview",
							message: t("Mermaid rendering failed: {message}", "Mermaid の図を表示できませんでした。{message}", { message: errMsg }),
							line: loc.line,
							from: 0,
							to: 0,
							filePath: loc.filePath,
						});
						svg = `<pre class="pfpdf-mermaid-error"><code class="language-mermaid">${escapeHtml(item.code)}</code></pre>`;
					}
				}
				renderedMermaid.set(item.id, svg);
			} else {
				renderedMermaid.set(
					item.id,
					`<pre class="pfpdf-mermaid-fallback"><code class="language-mermaid">${escapeHtml(item.code)}</code></pre>`,
				);
			}
		}
	}

	return { renderedMath, renderedMermaid };
}
