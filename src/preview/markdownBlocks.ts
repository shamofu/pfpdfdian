import MarkdownIt from "markdown-it";
import { mapCombinedLineToSource, type CollectedDocument } from "../core/collector";
import { fnv1aHash } from "../core/hash";
import type { CompiledBlock } from "./compiledDocument";
import { escapeHtmlAttr, RAW_SCRIPT_RE } from "./markdownHtml";

type MarkdownToken = ReturnType<MarkdownIt["parse"]>[number];

interface RawBlock {
	index: number;
	sourceFile: string;
	startLine: number;
	endLine: number;
	innerHtml: string;
}

export interface ExtractedMermaidItem {
	id: number;
	code: string;
	combinedLine: number;
}

export interface HeadingItem {
	level: number;
	text: string;
	id: string;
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

function blockHasScriptOrStyle(html: string): boolean {
	return SCRIPT_OR_STYLE_RE.test(html) || STYLESHEET_LINK_RE.test(html);
}

export function parseMarkdownBlocks(doc: CollectedDocument, markdown: string) {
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
	const tokens = md.parse(markdown, env);
	const groups = groupTopLevelTokens(tokens);
	const sourceLines = markdown.split(/\r?\n/);

	const headings: HeadingItem[] = [];
	const usedHeadingIds = new Set<string>();

	const rawBlocks: RawBlock[] = [];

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

	return { rawBlocks, headings, mermaidItems };
}

export function assembleCompiledBlocks(
	rawBlocks: RawBlock[],
	renderedMath: Map<number, string>,
	renderedMermaid: Map<number, string>,
) {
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
			scriptOrStyleSignatures.push(contentHash);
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

	return { blocks, scriptOrStyleSignatures, hasScripts };
}
