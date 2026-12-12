import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { scanHtmlDocument } from "../editor/htmlDocumentScanner";

const HTML_FETCH_ATTRS: Readonly<Record<string, readonly string[]>> = {
	img: ["src"],
	script: ["src"],
	link: ["href"],
	source: ["src"],
	video: ["src", "poster"],
	audio: ["src"],
	track: ["src"],
	embed: ["src"],
	object: ["data"],
	input: ["src"],
	image: ["href"],
	use: ["href"],
};

const FETCH_LINK_RELS = new Set([
	"stylesheet",
	"icon",
	"preload",
	"modulepreload",
	"manifest",
	"apple-touch-icon",
	"mask-icon",
]);

interface TextReplacement {
	from: number;
	to: number;
	text: string;
}

function safeDecodeUrlPath(rawPath: string): string {
	try {
		return decodeURIComponent(rawPath);
	} catch {
		return rawPath;
	}
}

function resolveLocalAssetToFileUrl(
	rawUrl: string,
	originalDir: string,
	preserveMarkdownLinks: boolean,
): string | null {
	const trimmed = rawUrl.trim();
	if (
		trimmed.length === 0 ||
		trimmed.startsWith("#") ||
		trimmed.startsWith("//")
	) {
		return null;
	}

	// Skip URLs with explicit schemes (http:, https:, data:, file:, mailto:, etc.)
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
		return null;
	}

	const splitMatch = /^([^?#]*)([?#].*)?$/.exec(trimmed);
	const cleanPath = splitMatch?.[1] ?? trimmed;
	const suffix = splitMatch?.[2] ?? "";
	if (cleanPath.length === 0) {
		return null;
	}

	const decoded = safeDecodeUrlPath(cleanPath);
	if (preserveMarkdownLinks && /\.md$/i.test(decoded)) {
		return null;
	}

	const absPath = path.resolve(originalDir, decoded);
	return `${pathToFileURL(absPath).href}${suffix}`;
}

function rewriteSrcsetValue(
	srcset: string,
	originalDir: string,
	preserveMarkdownLinks: boolean,
): string {
	const parts: string[] = [];
	let cursor = 0;

	while (cursor < srcset.length) {
		while (cursor < srcset.length && /[\t\n\f\r ,]/.test(srcset[cursor])) {
			cursor++;
		}
		if (cursor >= srcset.length) {
			break;
		}

		const start = cursor;
		const isDataUrl =
			srcset.slice(cursor, cursor + 5).toLowerCase() === "data:";
		while (
			cursor < srcset.length &&
			!/[\t\n\f\r ]/.test(srcset[cursor]) &&
			(isDataUrl || srcset[cursor] !== ",")
		) {
			cursor++;
		}
		const url = srcset.slice(start, cursor);

		while (cursor < srcset.length && /[\t\n\f\r ]/.test(srcset[cursor])) {
			cursor++;
		}
		const descStart = cursor;
		while (cursor < srcset.length && srcset[cursor] !== ",") {
			cursor++;
		}
		const descriptor = srcset.slice(descStart, cursor).trim();
		if (cursor < srcset.length) {
			cursor++;
		}

		const rewritten =
			resolveLocalAssetToFileUrl(url, originalDir, preserveMarkdownLinks) ??
			url;
		parts.push(descriptor ? `${rewritten} ${descriptor}` : rewritten);
	}

	return parts.join(", ");
}

function rewriteCssUrls(css: string, originalDir: string): string {
	// 1. Rewrite @import "..." / @import '...'
	let out = css.replace(
		/(@import\s+)(["'])([^"']+)\2/gi,
		(full, prefix: string, quote: string, target: string) => {
			const rewritten = resolveLocalAssetToFileUrl(target, originalDir, false);
			return rewritten ? `${prefix}${quote}${rewritten}${quote}` : full;
		},
	);

	// 2. Rewrite url(...)
	out = out.replace(
		/(url\(\s*)(?:"([^"]*)"|'([^']*)'|([^)\s"']+))(\s*\))/gi,
		(
			full,
			open: string,
			dq: string | undefined,
			sq: string | undefined,
			bare: string | undefined,
			close: string,
		) => {
			const target = dq ?? sq ?? bare ?? "";
			const rewritten = resolveLocalAssetToFileUrl(target, originalDir, false);
			if (!rewritten) {
				return full;
			}
			const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '"';
			return `${open}${quote}${rewritten}${quote}${close}`;
		},
	);

	return out;
}

function shouldRewriteTagFetchAttr(
	lowerTagName: string,
	attrName: string,
	attrs: Record<string, string>,
): boolean {
	const allowed = HTML_FETCH_ATTRS[lowerTagName];
	if (!allowed || !allowed.includes(attrName)) {
		return false;
	}
	if (lowerTagName === "link" && attrName === "href") {
		const relTokens = (attrs.rel ?? "")
			.toLowerCase()
			.split(/\s+/)
			.filter(Boolean);
		return relTokens.some((tok) => FETCH_LINK_RELS.has(tok));
	}
	if (lowerTagName === "input" && attrName === "src") {
		return (attrs.type ?? "").toLowerCase() === "image";
	}
	return true;
}

function rewriteHtmlOpenTagAssets(
	rawTag: string,
	lowerTagName: string,
	attrs: Record<string, string>,
	originalDir: string,
	preserveMarkdownLinks: boolean,
): string {
	const nameMatch = /^<[a-zA-Z][a-zA-Z0-9-]*/.exec(rawTag);
	if (!nameMatch) {
		return rawTag;
	}
	const attrStartOffset = nameMatch[0].length;
	const attrRegion = rawTag.slice(attrStartOffset);

	const attrRe =
		/([a-zA-Z_:][a-zA-Z0-9_.:-]*)(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+))/g;

	const rewrittenAttrRegion = attrRegion.replace(
		attrRe,
		(
			full,
			rawName: string,
			eqPart: string,
			dq: string | undefined,
			sq: string | undefined,
			bare: string | undefined,
		) => {
			const attrName = rawName.toLowerCase();
			const value = dq ?? sq ?? bare ?? "";
			const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '"';

			if (shouldRewriteTagFetchAttr(lowerTagName, attrName, attrs)) {
				const next = resolveLocalAssetToFileUrl(
					value,
					originalDir,
					preserveMarkdownLinks,
				);
				if (next) {
					return `${rawName}${eqPart}${quote}${next}${quote}`;
				}
				return full;
			}

			if (attrName === "srcset") {
				const next = rewriteSrcsetValue(
					value,
					originalDir,
					preserveMarkdownLinks,
				);
				if (next !== value) {
					return `${rawName}${eqPart}${quote}${next}${quote}`;
				}
				return full;
			}

			if (attrName === "style") {
				const next = rewriteCssUrls(value, originalDir);
				if (next !== value) {
					return `${rawName}${eqPart}${quote}${next}${quote}`;
				}
				return full;
			}

			return full;
		},
	);

	return rawTag.slice(0, attrStartOffset) + rewrittenAttrRegion;
}

function isRangeOverlapping(
	from: number,
	to: number,
	ranges: ReadonlyArray<{ from: number; to: number }>,
): boolean {
	for (const r of ranges) {
		if (from < r.to && to > r.from) {
			return true;
		}
	}
	return false;
}

function applyReplacements(
	source: string,
	replacements: TextReplacement[],
): string {
	if (replacements.length === 0) {
		return source;
	}
	replacements.sort((a, b) => a.from - b.from);
	let out = "";
	let cursor = 0;
	for (const rep of replacements) {
		if (rep.from < cursor) {
			continue;
		}
		out += source.slice(cursor, rep.from) + rep.text;
		cursor = rep.to;
	}
	out += source.slice(cursor);
	return out;
}

export function rewriteBodyRelativeAssets(
	body: string,
	originalDir: string,
	preserveMarkdownLinks: boolean,
): string {
	if (body.length === 0) {
		return body;
	}

	const scan = scanHtmlDocument(body);
	const replacements: TextReplacement[] = [];

	// Protected ranges where Markdown image/reference syntax must NOT be rewritten
	const protectedRanges: Array<{ from: number; to: number }> = [
		...scan.excludedRanges.map((r) => ({ from: r.from, to: r.to })),
		...scan.tags.map((t) => ({ from: t.from, to: t.to })),
		...scan.embeddedBlocks.map((b) => ({
			from: b.openTagFrom,
			to: b.closeTagTo,
		})),
	];

	// 1. Rewrite HTML tag fetch attributes, srcset, and inline style url()
	for (const tag of scan.tags) {
		if (
			tag.kind === "open" ||
			tag.kind === "void" ||
			tag.kind === "self-closing"
		) {
			const rawTag = body.slice(tag.from, tag.to);
			const nextTag = rewriteHtmlOpenTagAssets(
				rawTag,
				tag.lowerTagName,
				tag.attrs,
				originalDir,
				preserveMarkdownLinks,
			);
			if (nextTag !== rawTag) {
				replacements.push({ from: tag.from, to: tag.to, text: nextTag });
			}
		}
	}

	// 2. Rewrite CSS url() and @import inside <style> blocks
	for (const block of scan.embeddedBlocks) {
		if (block.kind === "style" && block.contentTo > block.contentFrom) {
			const rawCss = body.slice(block.contentFrom, block.contentTo);
			const nextCss = rewriteCssUrls(rawCss, originalDir);
			if (nextCss !== rawCss) {
				replacements.push({
					from: block.contentFrom,
					to: block.contentTo,
					text: nextCss,
				});
			}
		}
	}

	// 3. Rewrite Markdown inline images: ![alt](<url> "title") and ![alt](url "title")
	const mdImageRe =
		/(!\[(?:[^\]\\]|\\.)*\]\([ \t]*)(?:<([^>\r\n]+)>|([^\r\n()<>]+?))([ \t]*(?:(?:"[^"]*"|'[^']*'|\([^)]*\))[ \t]*)?\))/g;
	let match: RegExpExecArray | null;
	while ((match = mdImageRe.exec(body)) !== null) {
		const from = match.index;
		const to = from + match[0].length;
		if (isRangeOverlapping(from, to, protectedRanges)) {
			continue;
		}
		const prefix = match[1];
		const bracketedUrl = match[2];
		const bareUrl = match[3];
		const suffix = match[4];
		const rawUrl = bracketedUrl ?? bareUrl ?? "";

		// For unbracketed destinations containing a title separator, isolate destination token
		let dest = rawUrl;
		let trailingTitle = "";
		if (bracketedUrl === undefined) {
			const titleSplit = /^(\S+)([ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))$/.exec(
				rawUrl.trimEnd(),
			);
			if (titleSplit) {
				dest = titleSplit[1];
				trailingTitle = titleSplit[2];
			} else {
				dest = rawUrl.trim();
			}
		}

		const rewritten = resolveLocalAssetToFileUrl(
			dest,
			originalDir,
			preserveMarkdownLinks,
		);
		if (rewritten) {
			replacements.push({
				from,
				to,
				text: `${prefix}${rewritten}${trailingTitle}${suffix}`,
			});
		}
	}

	// 4. Rewrite Markdown reference definitions: [label]: ./path/to/asset.png
	const refDefRe =
		/^([ ]{0,3}\[(?:[^\]\\]|\\.)+\]:[ \t]*)(?:<([^>\r\n]+)>|([^\s\r\n]+))/gm;
	while ((match = refDefRe.exec(body)) !== null) {
		const from = match.index;
		const to = from + match[0].length;
		if (isRangeOverlapping(from, to, protectedRanges)) {
			continue;
		}
		const prefix = match[1];
		const rawUrl = match[2] ?? match[3] ?? "";
		const rewritten = resolveLocalAssetToFileUrl(
			rawUrl,
			originalDir,
			preserveMarkdownLinks,
		);
		if (rewritten) {
			replacements.push({
				from,
				to,
				text: `${prefix}${rewritten}`,
			});
		}
	}

	return applyReplacements(body, replacements);
}
