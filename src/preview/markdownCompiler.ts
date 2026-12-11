import { t } from "../i18n";
import { createHtmlElement } from "../core/dom";
import MarkdownIt from "markdown-it";
import { formatBibEntry, type BibEntry } from "../core/bibtex";
import {
	mapCombinedLineToSource,
	type CollectedDocument,
} from "../core/collector";
import { PFPDF_TEMPLATE_PRESETS } from "../core/frontmatter";
import { fnv1aHash } from "../core/hash";
import type { DiagnosticItem, PfpdfTemplatePreset } from "../core/types";
import { transformJapaneseEmphasis } from "./jaEmphasis";
import { getTemplatePresetCss, inlineStylesFromHead, liveTemplateStyles } from "./templateStyles";
import type { PreviewTemplateSource } from "./templateSource";

type MarkdownToken = ReturnType<MarkdownIt["parse"]>[number];

export interface CompiledBlock {
	id: string;
	sourceFile: string;
	startLine: number;
	endLine: number;
	html: string;
	hash: string;
	hasScriptOrStyle: boolean;
}

export interface CompiledDocument {
	templateShell?: boolean;
	slides?: boolean;
	shellHash: string;
	headerHtml: string;
	blocks: CompiledBlock[];
	footerHtml: string;
	templateCss: string;
	pageSize: string;
	dir: string;
	lang: string;
	title: string;
	diagnostics: DiagnosticItem[];
	hasScripts: boolean;
}

export type MathRenderer = (
	tex: string,
	displayMode: boolean,
) => string | Promise<string>;

export type MermaidRenderer = (
	code: string,
	id: string,
) => string | Promise<string>;

export class LruCache<K, V> {
	private readonly map = new Map<K, V>();

	constructor(private readonly maxEntries: number = 256) {}

	get(key: K): V | undefined {
		const value = this.map.get(key);
		if (value === undefined) {
			return undefined;
		}
		this.map.delete(key);
		this.map.set(key, value);
		return value;
	}

	set(key: K, value: V): void {
		if (this.map.has(key)) {
			this.map.delete(key);
		} else if (this.map.size >= this.maxEntries) {
			const oldestKey = this.map.keys().next().value;
			if (oldestKey !== undefined) {
				this.map.delete(oldestKey);
			}
		}
		this.map.set(key, value);
	}

	clear(): void {
		this.map.clear();
	}

	get size(): number {
		return this.map.size;
	}
}

export interface PreviewRenderCache {
	math: LruCache<string, string>;
	mermaid: LruCache<string, string>;
}

export function createPreviewRenderCache(
	maxEntries = 256,
): PreviewRenderCache {
	return {
		math: new LruCache<string, string>(maxEntries),
		mermaid: new LruCache<string, string>(maxEntries),
	};
}

export interface MarkdownCompileOptions {
	templateSource?: PreviewTemplateSource;
	cover?: boolean;
	toc?: boolean;
	title?: string;
	bibEntries?: readonly BibEntry[];
	templateOverride?: string;
	renderMath?: MathRenderer;
	renderMermaid?: MermaidRenderer;
	cache?: PreviewRenderCache;
}

const implicitMathCaches = new WeakMap<MathRenderer, LruCache<string, string>>();
const implicitMermaidCaches = new WeakMap<
	MermaidRenderer,
	LruCache<string, string>
>();

function getMathCache(
	renderer: MathRenderer,
	explicit?: PreviewRenderCache,
): LruCache<string, string> {
	if (explicit) {
		return explicit.math;
	}
	let cache = implicitMathCaches.get(renderer);
	if (!cache) {
		cache = new LruCache<string, string>(256);
		implicitMathCaches.set(renderer, cache);
	}
	return cache;
}

function getMermaidCache(
	renderer: MermaidRenderer,
	explicit?: PreviewRenderCache,
): LruCache<string, string> {
	if (explicit) {
		return explicit.mermaid;
	}
	let cache = implicitMermaidCaches.get(renderer);
	if (!cache) {
		cache = new LruCache<string, string>(128);
		implicitMermaidCaches.set(renderer, cache);
	}
	return cache;
}

const TEMPLATE_PRESET_SET = new Set<string>(PFPDF_TEMPLATE_PRESETS);
const TITLE_LINE_BREAK = /<br\s*\/?>/gi;

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

function escapeHtmlAttr(value: string): string {
	return escapeHtml(value).replace(/'/g, "&#39;");
}

/**
 * Escapes HTML in `title` while allowing `<br>`, `<br/>`, and `<br />`.
 */
function formatTitleHtml(title: string): string {
	return title
		.split(TITLE_LINE_BREAK)
		.map((segment) => escapeHtml(segment))
		.join("<br>");
}

function isEscaped(text: string, index: number): boolean {
	let count = 0;
	for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) {
		count++;
	}
	return count % 2 === 1;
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

interface ExtractedMathItem {
	id: number;
	tex: string;
	displayMode: boolean;
	isStandaloneBlock: boolean;
	combinedLine: number;
}

interface ExtractedMermaidItem {
	id: number;
	code: string;
	combinedLine: number;
}

interface HeadingItem {
	level: number;
	text: string;
	id: string;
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
function preprocessMathAndCitations(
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

	const advanceLineCount = (slice: string): void => {
		currentLine += countNewlines(slice);
	};

	const atLineStart = (idx: number): boolean =>
		idx === 0 || markdown[idx - 1] === "\n";

	while (i < len) {
		// 1. Fenced code block at line start
		if (atLineStart(i)) {
			const nlIdx = markdown.indexOf("\n", i);
			const lineEnd = nlIdx === -1 ? len : nlIdx;
			const rawLine = markdown.slice(i, lineEnd);
			const lineNoCr = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
			const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(lineNoCr);
			if (fenceMatch) {
				const fenceChar = fenceMatch[1][0];
				const fenceLen = fenceMatch[1].length;
				const infoStr = lineNoCr.slice(fenceMatch[0].length);
				if (fenceChar === "~" || !infoStr.includes("`")) {
					let scan = nlIdx === -1 ? len : nlIdx + 1;
					const closeRe = new RegExp(
						`^ {0,3}${fenceChar === "`" ? "`" : "~"}{${fenceLen},}[ \\t]*$`,
					);
					while (scan < len) {
						const nextNl = markdown.indexOf("\n", scan);
						const endOfLine = nextNl === -1 ? len : nextNl;
						const cand = markdown.slice(scan, endOfLine);
						const candNoCr = cand.endsWith("\r") ? cand.slice(0, -1) : cand;
						scan = nextNl === -1 ? len : nextNl + 1;
						if (closeRe.test(candNoCr)) {
							break;
						}
					}
					const slice = markdown.slice(i, scan);
					out += slice;
					advanceLineCount(slice);
					i = scan;
					continue;
				}
			}
		}

		// 2. HTML comments
		if (markdown.startsWith("<!--", i)) {
			const closeIdx = markdown.indexOf("-->", i + 4);
			const end = closeIdx === -1 ? len : closeIdx + 3;
			const slice = markdown.slice(i, end);
			out += slice;
			advanceLineCount(slice);
			i = end;
			continue;
		}

		// 3. Raw HTML containers: <script>, <style>, <pre>, <code>
		if (markdown[i] === "<") {
			const rawMatch = /^<(script|style|pre|code)(?=[\s>/])/i.exec(
				markdown.slice(i),
			);
			if (rawMatch) {
				const tagName = rawMatch[1].toLowerCase();
				const openEnd = markdown.indexOf(">", i + rawMatch[0].length);
				if (openEnd !== -1) {
					const closeRe = new RegExp(`</${tagName}\\s*>`, "i");
					const rest = markdown.slice(openEnd + 1);
					const closeMatch = closeRe.exec(rest);
					const end = closeMatch
						? openEnd + 1 + closeMatch.index + closeMatch[0].length
						: len;
					const slice = markdown.slice(i, end);
					out += slice;
					advanceLineCount(slice);
					i = end;
					continue;
				}
			}
		}

		// 4. Inline code spans
		if (markdown[i] === "`" && !isEscaped(markdown, i)) {
			let tickCount = 1;
			while (i + tickCount < len && markdown[i + tickCount] === "`") {
				tickCount++;
			}
			let scan = i + tickCount;
			let closeEnd = -1;
			while (scan < len) {
				if (markdown[scan] === "`") {
					let run = 1;
					while (scan + run < len && markdown[scan + run] === "`") {
						run++;
					}
					if (run === tickCount) {
						closeEnd = scan + run;
						break;
					}
					scan += run;
				} else {
					scan++;
				}
			}
			const end = closeEnd !== -1 ? closeEnd : i + tickCount;
			const slice = markdown.slice(i, end);
			out += slice;
			advanceLineCount(slice);
			i = end;
			continue;
		}

		// 5. Display math $$ ... $$
		if (
			markdown[i] === "$" &&
			markdown[i + 1] === "$" &&
			!isEscaped(markdown, i)
		) {
			let scan = i + 2;
			let closeStart = -1;
			while (scan < len - 1) {
				if (
					markdown[scan] === "$" &&
					markdown[scan + 1] === "$" &&
					!isEscaped(markdown, scan)
				) {
					closeStart = scan;
					break;
				}
				scan++;
			}
			if (closeStart !== -1) {
				const rawSlice = markdown.slice(i, closeStart + 2);
				const tex = markdown.slice(i + 2, closeStart).trim();
				const lineStartIdx = markdown.lastIndexOf("\n", i - 1) + 1;
				const beforeOnLine = markdown.slice(lineStartIdx, i);
				const afterLineNl = markdown.indexOf("\n", closeStart + 2);
				const afterOnLine = markdown.slice(
					closeStart + 2,
					afterLineNl === -1 ? len : afterLineNl,
				);
				const isStandaloneBlock =
					beforeOnLine.trim() === "" && afterOnLine.trim() === "";

				const id = mathItems.length;
				mathItems.push({
					id,
					tex,
					displayMode: true,
					isStandaloneBlock,
					combinedLine: currentLine,
				});

				const nlCount = countNewlines(rawSlice);
				if (isStandaloneBlock) {
					out += `<div class="pfpdf-math-block" data-pfpdf-math-id="${id}">${preserveLinesComment(nlCount)}</div>`;
				} else {
					out += `<span class="pfpdf-math-block" data-pfpdf-math-id="${id}">${preserveLinesComment(nlCount)}</span>`;
				}
				advanceLineCount(rawSlice);
				i = closeStart + 2;
				continue;
			}
		}

		// 6. Inline math $ ... $
		if (
			markdown[i] === "$" &&
			markdown[i + 1] !== "$" &&
			!isEscaped(markdown, i) &&
			i + 1 < len &&
			!/\s/.test(markdown[i + 1])
		) {
			let scan = i + 1;
			let closeIdx = -1;
			while (scan < len && markdown[scan] !== "\n") {
				if (markdown[scan] === "$" && !isEscaped(markdown, scan)) {
					const prev = markdown[scan - 1];
					const next = markdown[scan + 1];
					if (!/\s/.test(prev) && !(next !== undefined && /[0-9]/.test(next))) {
						closeIdx = scan;
						break;
					}
				}
				scan++;
			}
			if (closeIdx !== -1 && closeIdx > i + 1) {
				const tex = markdown.slice(i + 1, closeIdx);
				const id = mathItems.length;
				mathItems.push({
					id,
					tex,
					displayMode: false,
					isStandaloneBlock: false,
					combinedLine: currentLine,
				});
				out += `<span class="pfpdf-math-inline" data-pfpdf-math-id="${id}"></span>`;
				i = closeIdx + 1;
				continue;
			}
		}

		// 7. Citations \cite{k1, k2}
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

function slugifyHeading(text: string, usedIds: Set<string>): string {
	const base =
		text
			.trim()
			.toLowerCase()
			.replace(/[\s]+/g, "-")
			.replace(/[^\p{L}\p{N}_-]+/gu, "")
			.replace(/^-+|-+$/g, "") || "section";
	let candidate = `pfpdf-h-${base}`;
	let counter = 2;
	while (usedIds.has(candidate)) {
		candidate = `pfpdf-h-${base}-${counter}`;
		counter++;
	}
	usedIds.add(candidate);
	return candidate;
}

function extractInlineText(tokens: MarkdownToken[]): string {
	let text = "";
	for (const tok of tokens) {
		if (tok.type === "inline" && tok.children) {
			for (const child of tok.children) {
				if (child.type === "text" || child.type === "code_inline") {
					text += child.content;
				}
			}
		}
	}
	return text.trim();
}

function groupTopLevelTokens(tokens: MarkdownToken[]): MarkdownToken[][] {
	const groups: MarkdownToken[][] = [];
	let current: MarkdownToken[] = [];
	let depth = 0;

	for (const tok of tokens) {
		current.push(tok);
		depth += tok.nesting;
		if (depth <= 0) {
			groups.push(current);
			current = [];
			depth = 0;
		}
	}

	if (current.length > 0) {
		groups.push(current);
	}

	return groups;
}

function getGroupLineRange(
	group: MarkdownToken[],
): { startLine: number; endLine: number } {
	let minStart = Infinity;
	let maxEnd = 0;
	for (const tok of group) {
		if (tok.map) {
			if (tok.map[0] < minStart) {
				minStart = tok.map[0];
			}
			if (tok.map[1] > maxEnd) {
				maxEnd = tok.map[1];
			}
		}
	}
	if (!Number.isFinite(minStart)) {
		return { startLine: 1, endLine: 1 };
	}
	const startLine = minStart + 1;
	const endLine = Math.max(startLine, maxEnd);
	return { startLine, endLine };
}

const SCRIPT_OR_STYLE_RE = /<(?:script|style)\b/i;
const STYLESHEET_LINK_RE = /<link\b[^>]*\bhref\s*=/i;
const RAW_SCRIPT_RE = /<script\b/i;

function blockHasScriptOrStyle(html: string): boolean {
	return SCRIPT_OR_STYLE_RE.test(html) || STYLESHEET_LINK_RE.test(html);
}

function buildHeaderHtml(
	doc: CollectedDocument,
	resolvedTemplate: string,
	headings: HeadingItem[],
): string {
	const fields = doc.frontMatter.fields;
	const parts: string[] = [];

	if (fields.confidential === true) {
		parts.push('<div class="pfpdf-confidential-badge">CONFIDENTIAL</div>');
	}

	const hasCoverMeta = Boolean(
		fields.title ||
			fields.author ||
			fields.date ||
			fields.series ||
			(typeof fields.logo === "string" && fields.logo.trim().length > 0),
	);

	if (hasCoverMeta) {
		if (resolvedTemplate === "compact") {
			const metaParts: string[] = [];
			if (fields.author) {
				metaParts.push(`<span>${escapeHtml(fields.author)}</span>`);
			}
			if (fields.date) {
				metaParts.push(`<span>${escapeHtml(fields.date)}</span>`);
			}
			const titlePart = fields.title
				? `<h1 class="pfpdf-compact-title">${formatTitleHtml(fields.title)}</h1>`
				: "";
			const metaHtml =
				metaParts.length > 0
					? `<div class="pfpdf-compact-meta">${metaParts.join(" · ")}</div>`
					: "";
			parts.push(
				`<div class="pfpdf-compact-header">${titlePart}${metaHtml}</div>`,
			);
		} else {
			const coverParts: string[] = [];
			if (typeof fields.logo === "string" && fields.logo.trim().length > 0) {
				coverParts.push(
					`<img class="pfpdf-cover-logo" src="${escapeHtmlAttr(fields.logo.trim())}" alt="Logo">`,
				);
			}
			if (fields.series) {
				coverParts.push(
					`<p class="pfpdf-cover-series">${escapeHtml(fields.series)}</p>`,
				);
			}
			if (fields.title) {
				coverParts.push(
					`<h1 class="pfpdf-cover-title">${formatTitleHtml(fields.title)}</h1>`,
				);
			}
			const metaItems: string[] = [];
			if (fields.author) {
				metaItems.push(
					`<span class="pfpdf-cover-author">${escapeHtml(fields.author)}</span>`,
				);
			}
			if (fields.date) {
				metaItems.push(
					`<span class="pfpdf-cover-date">${escapeHtml(fields.date)}</span>`,
				);
			}
			if (metaItems.length > 0) {
				coverParts.push(
					`<div class="pfpdf-cover-meta">${metaItems.join("")}</div>`,
				);
			}
			parts.push(`<section class="pfpdf-cover">${coverParts.join("\n")}</section>`);
		}
	}

	const tocEnabled =
		fields.toc === true ||
		(fields.toc === undefined && doc.frontMatter.hasFrontMatter);

	if (tocEnabled && headings.length > 0) {
		const tocItems = headings
			.map((h) => {
				const clampedLevel = Math.max(1, Math.min(4, h.level));
				return `<li class="pfpdf-toc-item pfpdf-toc-level-${clampedLevel}"><a href="#${escapeHtmlAttr(h.id)}">${escapeHtml(h.text)}</a></li>`;
			})
			.join("\n");
		parts.push(
			`<nav class="pfpdf-toc" aria-label="Table of Contents"><h2 class="pfpdf-toc-title">Table of Contents</h2><ul class="pfpdf-toc-list">${tocItems}</ul></nav>`,
		);
	}

	return parts.join("\n");
}

function setTextLines(element: Element, lines: string[]): void {
	const markup = element.ownerDocument;
	element.replaceChildren();
	for (const [i, line] of lines.entries()) {
		if (i > 0) element.append(createHtmlElement(markup, "br"));
		element.append(line);
	}
}

function createTemplateToc(markup: Document, headings: HeadingItem[], title: string): HTMLElement {
	const nav = createHtmlElement(markup, "nav");
	nav.className = "pfpdf-toc";
	nav.setAttribute("role", "doc-toc");
	const heading = createHtmlElement(markup, "h2");
	heading.className = "pfpdf-toc-title";
	heading.textContent = title;
	const list = createHtmlElement(markup, "ol");
	for (const { id, text } of headings) {
		const item = createHtmlElement(markup, "li");
		const link = createHtmlElement(markup, "a");
		link.setAttribute("href", `#${id}`);
		link.textContent = text;
		item.append(link);
		list.append(item);
	}
	nav.append(heading, list);
	return nav;
}

/** Hydrate the same template slots pfpdf uses, leaving a hole for patched blocks. */
function prepareTemplateShell(
	source: PreviewTemplateSource,
	doc: CollectedDocument,
	headings: HeadingItem[],
	options: MarkdownCompileOptions,
	title: string,
): { html: string; inlineCss: string } | undefined {
	if (!source.html || typeof DOMParser === "undefined") return;
	const markup = new DOMParser().parseFromString(source.html, "text/html");
	const content = markup.querySelector<HTMLElement>('[data-pfpdf-slot="content"]');
	if (!content || !markup.body.contains(content)) return;
	const fields = doc.frontMatter.fields;
	const hasCover = options.cover ?? doc.frontMatter.data.cover !== false;
	const slots = (name: string) => markup.querySelector<HTMLElement>(`[data-pfpdf-slot="${name}"]`);
	const body = markup.body;
	const slides = doc.frontMatter.data.slides === true;
	if (slides) {
		body.setAttribute("data-pfpdf-slides", "");
		slots("cover")?.setAttribute("data-pfpdf-slide", "title");
	}
	if (fields.confidential) body.setAttribute("data-pfpdf-confidential", "");
	body.classList.add(hasCover ? "pfpdf-has-cover" : "pfpdf-no-cover");
	if (!hasCover) slots("cover")?.remove();
	const epoch = typeof process !== "undefined" ? process.env?.SOURCE_DATE_EPOCH : undefined;
	const utc = epoch !== undefined && /^\d+$/.test(epoch) && Number.isFinite(new Date(Number(epoch) * 1000).getTime());
	const now = utc ? new Date(Number(epoch) * 1000) : new Date();
	const year = utc ? now.getUTCFullYear() : now.getFullYear();
	const month = 1 + (utc ? now.getUTCMonth() : now.getMonth());
	const day = utc ? now.getUTCDate() : now.getDate();
	const japanese = /^ja(?:-|$)/i.test(fields.lang || (/[\u3040-\u30ff\u3400-\u9fff]/.test(doc.combinedMarkdown) ? "ja" : "en"));
	const date = japanese ? `${year} 年 ${month} 月 ${day} 日` : `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
	const metadata: Record<string, string | undefined> = {
		title, series: fields.series, date: fields.date || date,
		subtitle: typeof doc.frontMatter.data.subtitle === "string" ? doc.frontMatter.data.subtitle : undefined,
		confidential: fields.confidential ? "Confidential" : undefined,
	};
	for (const [name, value] of Object.entries(metadata)) {
		const el = slots(name);
		if (!el) continue;
		if (value) setTextLines(el, value.split(TITLE_LINE_BREAK));
		else el.remove();
	}
	const author = slots("author");
	if (author) {
		const raw = doc.frontMatter.data.author;
		const names = (Array.isArray(raw) ? raw : [raw]).filter((n): n is string => typeof n === "string" && !!n.trim());
		if (names.length) {
			author.classList.add("pfpdf-authors");
			author.replaceChildren();
			for (const [i, name] of names.entries()) {
				if (i > 0) author.append(", ");
				const span = createHtmlElement(markup, "span");
				span.className = "pfpdf-author";
				setTextLines(span, name.trim().split(/\r?\n/));
				author.append(span);
			}
		} else author.remove();
	}
	const logo = slots("logo");
	if (logo) {
		if (typeof fields.logo === "string" && fields.logo) logo.setAttribute("src", fields.logo);
		else if (fields.logo === false || !logo.getAttribute("src")) logo.remove();
	}
	const toc = slots("toc");
	if ((options.toc ?? fields.toc ?? true) && headings.length) {
		const nav = createTemplateToc(markup, headings, japanese ? "目次" : "Table of Contents");
		if (toc) toc.replaceChildren(nav);
		else content.before(nav);
	} else toc?.remove();
	content.replaceChildren(markup.createComment("pfpdfdian-live-content"));
	const shell = createHtmlElement(markup, "div");
	const surface = createHtmlElement(markup, "div");
	for (const attribute of markup.documentElement.attributes) shell.setAttribute(attribute.name, attribute.value);
	for (const attribute of body.attributes) surface.setAttribute(attribute.name, attribute.value);
	shell.setAttribute("data-pfpdf-template-html", "");
	surface.setAttribute("data-pfpdf-template-body", "");
	shell.setAttribute("dir", fields.dir ?? "auto");
	shell.setAttribute("lang", fields.lang ?? "ja");
	while (body.firstChild) surface.appendChild(body.firstChild);
	shell.appendChild(surface);
	const inlineCss = inlineStylesFromHead(markup);
	return { html: shell.outerHTML, inlineCss };
}

function buildReferencesFooterHtml(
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

export async function compileDocumentToPreview(
	doc: CollectedDocument,
	options: MarkdownCompileOptions = {},
): Promise<CompiledDocument> {
	const diagnostics: DiagnosticItem[] = [...doc.diagnostics];
	const fields = doc.frontMatter.fields;

	const rawTemplate = (
		options.templateOverride?.trim() ||
		fields.template?.trim() ||
		"default"
	);
	const preset: PfpdfTemplatePreset = TEMPLATE_PRESET_SET.has(rawTemplate)
		? (rawTemplate as PfpdfTemplatePreset)
		: "default";

	const slides = doc.frontMatter.data.slides === true;
	const pageSize = fields.page_size?.trim() || (slides ? "960pt 540pt" : "A4");
	const lang = fields.lang?.trim() || "ja";
	const dir = fields.dir || "auto";

	// Index BibTeX entries by key
	const bibMap = new Map<string, BibEntry>();
	if (options.bibEntries) {
		for (const entry of options.bibEntries) {
			bibMap.set(entry.key, entry);
		}
	}

	// Step 1: Japanese punctuation-adjacent emphasis (line-preserving)
	const jaProcessed = transformJapaneseEmphasis(doc.combinedMarkdown);

	// Step 2: Math extraction & \cite{...} resolution (line-preserving)
	const preprocessed = preprocessMathAndCitations(jaProcessed, bibMap);

	for (const missing of preprocessed.missingCitations) {
		const loc = mapCombinedLineToSource(doc, missing.combinedLine);
		diagnostics.push({
			severity: "warning",
			source: "citation",
			message: t("Unknown citation key \"{key}\".", "引用キー「{key}」が見つかりません。", { key: missing.key }),
			line: loc.line,
			from: 0,
			to: 0,
			filePath: loc.filePath,
		});
	}

	// Step 3: Parse Markdown into top-level blocks with markdown-it
	const md = new MarkdownIt({
		html: true,
		linkify: true,
		typographer: false,
	});

	const mermaidItems: ExtractedMermaidItem[] = [];
	const defaultFenceRenderer = md.renderer.rules.fence;
	md.renderer.rules.fence = (tokens, idx, mdOpts, env, self) => {
		const token = tokens[idx];
		const infoLang = token.info.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
		if (infoLang === "mermaid") {
			const id = mermaidItems.length;
			const combinedLine = token.map ? token.map[0] + 1 : 1;
			mermaidItems.push({
				id,
				code: token.content,
				combinedLine,
			});
			return `<div class="pfpdf-mermaid" data-pfpdf-mermaid-id="${id}"></div>\n`;
		}
		if (defaultFenceRenderer) {
			return defaultFenceRenderer(tokens, idx, mdOpts, env, self);
		}
		return self.renderToken(tokens, idx, mdOpts);
	};

	const env: Record<string, unknown> = {};
	const tokens = md.parse(preprocessed.markdown, env);
	const groups = groupTopLevelTokens(tokens);
	const sourceLines = preprocessed.markdown.split(/\r?\n/);

	const headings: HeadingItem[] = [];
	const usedHeadingIds = new Set<string>();

	const rawBlocks: Array<{
		index: number;
		sourceFile: string;
		startLine: number;
		endLine: number;
		innerHtml: string;
	}> = [];

	for (let idx = 0; idx < groups.length; idx++) {
		const group = groups[idx];
		const firstTok = group[0];

		if (firstTok && firstTok.type === "heading_open") {
			const level = Number.parseInt(firstTok.tag.slice(1), 10) || 1;
			const headingText = extractInlineText(group);
			const headingId = slugifyHeading(headingText, usedHeadingIds);
			firstTok.attrSet("id", headingId);
			headings.push({ level, text: headingText, id: headingId });
		}

		const { startLine: combinedStart, endLine: combinedEnd } =
			getGroupLineRange(group);
		const startLoc = mapCombinedLineToSource(doc, combinedStart);
		const endLoc = mapCombinedLineToSource(doc, combinedEnd);
		const sourceFile = startLoc.filePath;
		const startLine = startLoc.line;
		const endLine =
			endLoc.filePath === sourceFile
				? Math.max(startLine, endLoc.line)
				: startLine;

		const pageBreak = firstTok?.type === "hr" &&
			/^_{3,}$/.test(sourceLines[combinedStart - 1] ?? "");
		const innerHtml = pageBreak
			? '<div data-pfpdf-page-break></div>'
			: md.renderer.render(group, md.options, env);
		rawBlocks.push({
			index: idx,
			sourceFile,
			startLine,
			endLine,
			innerHtml,
		});
	}

	// Step 4: Render extracted MathJax items asynchronously with LRU caching
	const renderedMath = new Map<number, string>();
	if (preprocessed.mathItems.length > 0) {
		const mathCache = options.renderMath
			? getMathCache(options.renderMath, options.cache)
			: null;

		for (const item of preprocessed.mathItems) {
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

	// Step 5: Render extracted Mermaid items asynchronously with LRU caching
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

	// Step 6: Substitute math/mermaid placeholders and assemble CompiledBlock list
	const mathPlaceholderRe =
		/<(div|span) class="(pfpdf-math-(?:block|inline))" data-pfpdf-math-id="(\d+)">(?:<!--[\s\S]*?-->)?<\/\1>/g;
	const mermaidPlaceholderRe =
		/<div class="pfpdf-mermaid" data-pfpdf-mermaid-id="(\d+)"><\/div>/g;

	const blocks: CompiledBlock[] = [];
	const scriptOrStyleSignatures: string[] = [];
	let hasScripts = false;

	for (const raw of rawBlocks) {
		let innerHtml = raw.innerHtml;

		if (renderedMath.size > 0) {
			innerHtml = innerHtml.replace(
				mathPlaceholderRe,
				(_match, tag: string, cls: string, idStr: string) => {
					const id = Number.parseInt(idStr, 10);
					const rendered = renderedMath.get(id);
					if (rendered === undefined) {
						return _match;
					}
					return `<${tag} class="${cls}">${rendered}</${tag}>`;
				},
			);
		}

		if (renderedMermaid.size > 0) {
			innerHtml = innerHtml.replace(
				mermaidPlaceholderRe,
				(_match, idStr: string) => {
					const id = Number.parseInt(idStr, 10);
					const rendered = renderedMermaid.get(id);
					if (rendered === undefined) {
						return _match;
					}
					return `<div class="pfpdf-mermaid">${rendered}</div>`;
				},
			);
		}

		const id = `block-${raw.index}`;
		const hasScriptOrStyle = blockHasScriptOrStyle(innerHtml);
		if (RAW_SCRIPT_RE.test(innerHtml)) {
			hasScripts = true;
		}
		const contentHash = fnv1aHash(innerHtml);
		if (hasScriptOrStyle) {
			scriptOrStyleSignatures.push(`${raw.index}:${contentHash}`);
		}

		const wrappedHtml = `<div class="pfpdf-block" data-pfpdf-block-id="${escapeHtmlAttr(id)}" data-source-file="${escapeHtmlAttr(raw.sourceFile)}" data-source-line="${raw.startLine}" data-source-line-end="${raw.endLine}">${innerHtml}</div>`;

		blocks.push({
			id,
			sourceFile: raw.sourceFile,
			startLine: raw.startLine,
			endLine: raw.endLine,
			html: wrappedHtml,
			hash: contentHash,
			hasScriptOrStyle,
		});
	}

	const inputName = doc.scope === "folder" ? doc.baseDir : doc.primaryFilePath;
	const fileTitle = inputName.split("/").at(-1)?.replace(/\.md$/i, "") || "Document";
	const coverTitle = options.title || fields.title || headings.find(h => h.level === 1)?.text || fileTitle;
	const title = coverTitle.replace(TITLE_LINE_BREAK, " ").trim();
	const shell = options.templateSource && prepareTemplateShell(options.templateSource, doc, headings, options, coverTitle);
	const templateCss = shell && options.templateSource
		? liveTemplateStyles(options.templateSource.css + "\n" + shell.inlineCss, pageSize)
		: getTemplatePresetCss(preset, pageSize);
	const headerHtml = shell?.html || buildHeaderHtml(doc, rawTemplate, headings);
	const footerHtml = buildReferencesFooterHtml(preprocessed.citedOrder, bibMap);

	if (RAW_SCRIPT_RE.test(headerHtml) || RAW_SCRIPT_RE.test(footerHtml)) {
		hasScripts = true;
	}

	// Shell hash changes on front matter / template / header (cover+TOC) / footer (references) / any script or style block,
	// while remaining strictly stable on plain paragraph edits.
	const shellHash = fnv1aHash(
		[
			`template:${rawTemplate}`,
			`pageSize:${pageSize}`,
			`lang:${lang}`,
			`dir:${dir}`,
			`title:${title}`,
			`css:${templateCss}`,
			`header:${headerHtml}`,
			`footer:${footerHtml}`,
			`scripts:${scriptOrStyleSignatures.join(",")}`,
		].join("\u0000"),
	);

	return {
		templateShell: Boolean(shell), slides,
		shellHash,
		headerHtml,
		blocks,
		footerHtml,
		templateCss,
		pageSize,
		dir,
		lang,
		title,
		diagnostics,
		hasScripts,
	};
}
