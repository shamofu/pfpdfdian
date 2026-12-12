import { t } from "../i18n";
import { formatBibEntry, type BibEntry } from "../core/bibtex";
import { escapeHtml, escapeHtmlAttr } from "./markdownHtml";
import { blockRegionAt, inlineRegionAt, isEscaped } from "./markdownRegions";

function isOnOwnLines(text: string, start: number, end: number): boolean {
	const lineStart = text.lastIndexOf("\n", start - 1) + 1;
	const lineEnd = text.indexOf("\n", end);
	return text.slice(lineStart, start).trim() === "" &&
		text.slice(end, lineEnd === -1 ? text.length : lineEnd).trim() === "";
}

function countNewlines(text: string): number {
	let count = 0;
	for (let i = 0; i < text.length; i++) {
		if (text.charCodeAt(i) === 10) {
			count++;
		}
	}
	return count;
}

function preserveLinesComment(newlineCount: number): string {
	if (newlineCount <= 0) {
		return "";
	}
	return `<!--${"\n.".repeat(newlineCount)}-->`;
}

export interface ExtractedMathItem {
	id: number;
	tex: string;
	displayMode: boolean;
	combinedLine: number;
}

interface PreprocessResult {
	markdown: string;
	mathItems: ExtractedMathItem[];
	citedOrder: string[];
	missingCitations: Array<{ key: string; combinedLine: number }>;
}

/**
 * Single-pass line-preserving preprocessor that:
 * 1. Protects fenced code blocks, inline code, HTML comments, and `<script>`/`<style>`/`<pre>`/`<code>`.
 * 2. Extracts display (`$$...$$`) and inline (`$...$`) math into line-preserving HTML placeholders.
 * 3. Resolves `\cite{k1, k2}` citations into numbered links `[1, 2]` while tracking citation order and missing keys.
 */
export function preprocessMathAndCitations(
	markdown: string,
	bibMap: Map<string, BibEntry>,
): PreprocessResult {
	const len = markdown.length;
	const mathItems: ExtractedMathItem[] = [];
	const citedOrder: string[] = [];
	const citedIndexMap = new Map<string, number>();
	const missingCitations: Array<{ key: string; combinedLine: number }> = [];

	let out = "";
	let i = 0;
	let currentLine = 1;

	while (i < len) {
		const region = blockRegionAt(markdown, i) ?? inlineRegionAt(markdown, i);
		if (region) {
			const { kind, end } = region;
			const raw = markdown.slice(i, end);
			const newlineCount = kind === "inline-math" ? 0 : countNewlines(raw);
			if (kind === "display-math" || kind === "inline-math") {
				const displayMode = kind === "display-math";
				const id = mathItems.length;
				const tex = displayMode ? raw.slice(2, -2).trim() : raw.slice(1, -1);
				mathItems.push({ id, tex, displayMode, combinedLine: currentLine });

				const tag = displayMode && isOnOwnLines(markdown, i, end) ? "div" : "span";
				const cls = displayMode ? "pfpdf-math-block" : "pfpdf-math-inline";
				out += `<${tag} class="${cls}" data-pfpdf-math-id="${id}">${preserveLinesComment(newlineCount)}</${tag}>`;
			} else {
				out += raw;
			}
			currentLine += newlineCount;
			i = end;
			continue;
		}

		if (
			markdown[i] === "\\" &&
			!isEscaped(markdown, i) &&
			markdown.startsWith("\\cite{", i)
		) {
			const closeBrace = markdown.indexOf("}", i + 6);
			const nextNl = markdown.indexOf("\n", i + 6);
			if (closeBrace !== -1 && (nextNl === -1 || closeBrace < nextNl)) {
				const rawKeys = markdown.slice(i + 6, closeBrace);
				const keys = rawKeys
					.split(",")
					.map((k) => k.trim())
					.filter((k) => k.length > 0);

				if (keys.length > 0) {
					const renderedParts: string[] = [];
					for (const key of keys) {
						if (bibMap.has(key)) {
							let num = citedIndexMap.get(key);
							if (num === undefined) {
								citedOrder.push(key);
								num = citedOrder.length;
								citedIndexMap.set(key, num);
							}
							renderedParts.push(
								`<a class="pfpdf-citation" href="#pfpdf-ref-${escapeHtmlAttr(key)}">${num}</a>`,
							);
						} else {
							missingCitations.push({ key, combinedLine: currentLine });
							const tooltip = t("Unknown citation key: {key}", "引用キー「{key}」が見つかりません。", { key });
							renderedParts.push(
								`<span class="pfpdf-citation pfpdf-citation-missing" title="${escapeHtmlAttr(tooltip)}">?</span>`,
							);
						}
					}
					out += `<span class="pfpdf-cite-group">[${renderedParts.join(", ")}]</span>`;
					i = closeBrace + 1;
					continue;
				}
			}
		}

		const ch = markdown[i];
		if (ch === "\n") {
			currentLine++;
		}
		out += ch;
		i++;
	}

	return { markdown: out, mathItems, citedOrder, missingCitations };
}

export function buildReferencesFooterHtml(
	citedOrder: string[],
	bibMap: Map<string, BibEntry>,
): string {
	if (citedOrder.length === 0) {
		return "";
	}
	const items = citedOrder
		.map((key) => {
			const entry = bibMap.get(key);
			if (!entry) {
				return "";
			}
			return `<li id="pfpdf-ref-${escapeHtmlAttr(key)}" data-cite-key="${escapeHtmlAttr(key)}">${escapeHtml(formatBibEntry(entry))}</li>`;
		})
		.filter((line) => line.length > 0)
		.join("\n");

	if (!items) {
		return "";
	}

	return `<section class="pfpdf-references" id="pfpdf-references"><h2 class="pfpdf-references-title">References</h2><ol class="pfpdf-references-list">${items}</ol></section>`;
}
