import { t } from "../i18n";
import { parse } from "acorn";
import { parseFrontMatter } from "../core/frontmatter";
import { validateFrontMatter } from "../core/frontmatterValidation";
import type { DiagnosticItem } from "../core/types";
import { type EmbeddedBlock, scanHtmlDocument } from "./htmlDocumentScanner";

export interface DocumentDiagnosticOptions {
	filePath?: string;
	/** True while the Markdown note is actively bound to an open PfpdfPreviewView. */
	isPreviewBound?: boolean;
	/** True when note is a non-first file in a folder-scoped build. */
	isNonFirstInFolder?: boolean;
	/** Optional callback checking whether a relative bibliography path exists. */
	bibliographyExists?: (relPath: string) => boolean;
	/** Toggle HTML and `<script>` JS syntax checks while preview is open (default: true). */
	enableHtmlDiagnostics?: boolean;
}

const JS_SCRIPT_TYPES = new Set([
	"",
	"text/javascript",
	"application/javascript",
	"module",
	"text/ecmascript",
	"application/ecmascript",
]);

function offsetToLineCol(
	doc: string,
	offset: number,
): { line: number; column: number } {
	const clamped = Math.max(0, Math.min(offset, doc.length));
	let line = 1;
	let lastNl = -1;
	for (let i = 0; i < clamped; i++) {
		if (doc.charCodeAt(i) === 10) {
			line++;
			lastNl = i;
		}
	}
	return { line, column: clamped - lastNl };
}

function validateScriptBlockSyntax(
	doc: string,
	block: EmbeddedBlock,
	filePath?: string,
): DiagnosticItem | null {
	const scriptType = (block.attrs.type ?? "").trim().toLowerCase();
	if (!JS_SCRIPT_TYPES.has(scriptType)) {
		return null;
	}

	const rawCode = doc.slice(block.contentFrom, block.contentTo);
	if (rawCode.trim().length === 0) {
		return null;
	}

	try {
		parse(rawCode, {
			ecmaVersion: "latest",
			sourceType: scriptType === "module" ? "module" : "script",
		});
		return null;
	} catch (error) {
		const position = error instanceof SyntaxError && "pos" in error && typeof error.pos === "number"
			? error.pos : undefined;
		const from = block.contentFrom + (position ?? 0);
		const to = Math.min(from + 1, block.contentTo);
		const message = error instanceof Error ? error.message.replace(/ \(\d+:\d+\)$/, "") : String(error);
		const { line, column } = offsetToLineCol(doc, from);

		return {
			severity: "error",
			source: "script",
			message: position === undefined
				? t("Could not check JavaScript: {message}", "JavaScript を検査できませんでした。{message}", { message })
				: t("JavaScript syntax error: {message}", "JavaScript の構文エラー。{message}", { message }),
			line,
			column,
			from,
			to,
			filePath,
		};
	}
}

export function diagnoseMarkdownDocument(
	doc: string,
	options?: DocumentDiagnosticOptions,
): DiagnosticItem[] {
	if (!options?.isPreviewBound) {
		return [];
	}

	const diagnostics: DiagnosticItem[] = [];
	const filePath = options.filePath;
	const enableHtmlDiagnostics = options.enableHtmlDiagnostics ?? true;

	const parsedFm = parseFrontMatter(doc);
	const scan = scanHtmlDocument(doc);

	// 1. Front Matter validation & Obsidian ![[...]] compatibility hints
	const fmDiagnostics = validateFrontMatter(parsedFm, {
		filePath: filePath ?? "",
		isEligible: true,
		isNonFirstInFolder: Boolean(options.isNonFirstInFolder),
		bibliographyExists: options.bibliographyExists,
	});
	diagnostics.push(...fmDiagnostics);

	// Scan for Obsidian-only embed syntax `![[...]]` outside excluded & embedded regions
	const embedRe = /!\[\[([^\]\r\n]+)\]\]/g;
	let match: RegExpExecArray | null;
	while ((match = embedRe.exec(doc)) !== null) {
		const from = match.index;
		const to = from + match[0].length;
		const insideExcluded = scan.excludedRanges.some(
			(r) => from >= r.from && from < r.to,
		);
		const insideEmbedded = scan.embeddedBlocks.some(
			(b) => from >= b.openTagFrom && from < b.closeTagTo,
		);
		if (insideExcluded || insideEmbedded) {
			continue;
		}
		const { line, column } = offsetToLineCol(doc, from);
		diagnostics.push({
			severity: "info",
			source: "obsidian",
			message: t("Obsidian embed {embed} is not expanded by pfpdf; use standard Markdown ![alt](./path) or HTML <img> instead.", "pfpdf は Obsidian の埋め込み記法 {embed} を展開できません。Markdown の ![alt](./path) または HTML の <img> を使ってください。", { embed: match[0] }),
			line,
			column,
			from,
			to,
			filePath,
		});
	}

	// 2. HTML tag structure & <script> JS syntax diagnostics
	if (enableHtmlDiagnostics) {
		for (const mismatch of scan.mismatches) {
			if (mismatch.kind === "unclosed" && mismatch.openTag) {
				const tag = mismatch.openTag;
				const { line, column } = offsetToLineCol(doc, tag.from);
				diagnostics.push({
					severity: "error",
					source: "html",
					message: t("Unclosed HTML tag <{tag}>.", "HTML タグ <{tag}> が閉じていません。", { tag: tag.tagName }),
					line,
					column,
					from: tag.from,
					to: tag.to,
					filePath,
				});
			} else if (
				mismatch.kind === "mismatched" &&
				mismatch.closeTag &&
				mismatch.openTag
			) {
				const close = mismatch.closeTag;
				const open = mismatch.openTag;
				const { line, column } = offsetToLineCol(doc, close.from);
				diagnostics.push({
					severity: "error",
					source: "html",
					message: t("Mismatched closing tag </{actual}> (expected </{expected}>).", "閉じタグ </{actual}> が開始タグと一致しません。</{expected}> にしてください。", { actual: close.tagName, expected: open.tagName }),
					line,
					column,
					from: close.from,
					to: close.to,
					filePath,
				});
			} else if (mismatch.kind === "stray-close" && mismatch.closeTag) {
				const close = mismatch.closeTag;
				const { line, column } = offsetToLineCol(doc, close.from);
				diagnostics.push({
					severity: "error",
					source: "html",
					message: t("Unexpected closing tag </{tag}> with no matching opening tag.", "閉じタグ </{tag}> に対応する開始タグがありません。", { tag: close.tagName }),
					line,
					column,
					from: close.from,
					to: close.to,
					filePath,
				});
			}
		}

		for (const block of scan.embeddedBlocks) {
			if (block.kind === "script") {
				const scriptDiag = validateScriptBlockSyntax(doc, block, filePath);
				if (scriptDiag) {
					diagnostics.push(scriptDiag);
				}
			}
		}
	}

	diagnostics.sort((a, b) => a.from - b.from || a.line - b.line);
	return diagnostics;
}
