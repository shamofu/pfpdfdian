/**
 * Japanese full-width punctuation adjacent emphasis transformer.
 *
 * CommonMark's flanking delimiter rules prevent `これは**「重要」**です` from
 * rendering as bold because `**` is preceded by a letter and followed by
 * punctuation (`「`). This module converts qualifying Japanese-punctuation-
 * adjacent `*`, `**`, and `***` spans directly into `<em>` / `<strong>` HTML
 * tags while strictly preserving code fences, inline code, math, HTML tags,
 * comments, and `<script>` / `<style>` blocks.
 */

import { blockRegionAt, inlineRegionAt, isEscaped } from "./markdownRegions";

const JA_PUNCT_CHAR_RE =
	/^[\u3001-\u303F\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF65\u2018-\u201F\u2026\u2014\u2013]$/;

function isJaPunct(ch: string | undefined): boolean {
	return ch !== undefined && JA_PUNCT_CHAR_RE.test(ch);
}

function isWhitespace(ch: string | undefined): boolean {
	return ch !== undefined && /\s/.test(ch);
}

interface MaskedInlineResult {
	masked: string;
	tokens: string[];
	sentinelOpen: string;
	sentinelClose: string;
}

function chooseSentinels(text: string): [string, string] {
	let open = "\uE000";
	let close = "\uE001";
	let suffix = 0;
	while (text.includes(open) || text.includes(close)) {
		suffix++;
		open = `\uE000${suffix}:`;
		close = `:${suffix}\uE001`;
	}
	return [open, close];
}

/**
 * Mask inline code spans (`...`), inline math (`$...$`), and HTML tags (`<...>`)
 * inside a non-block-protected prose chunk so emphasis transformation cannot
 * corrupt them while still allowing inline code inside Japanese bold brackets
 * (e.g. `これは**「`code`」**です`).
 */
function maskInlineProtected(text: string): MaskedInlineResult {
	const [sentinelOpen, sentinelClose] = chooseSentinels(text);
	const tokens: string[] = [];
	const pushToken = (raw: string): string => {
		const id = tokens.length;
		tokens.push(raw);
		return `${sentinelOpen}${id}${sentinelClose}`;
	};

	let out = "";
	const len = text.length;
	let i = 0;

	while (i < len) {
		const region = inlineRegionAt(text, i);
		if (region) {
			const slice = text.slice(i, region.end);
			out += region.kind === "unmatched-backticks" ? slice : pushToken(slice);
			i = region.end;
			continue;
		}

		// Inline HTML tag <tag ...> or </tag>
		if (text[i] === "<" && !isEscaped(text, i)) {
			const tagMatch = /^<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:\s+(?:"[^"]*"|'[^']*'|[^>"'])*)?\s*\/?>/.exec(
				text.slice(i),
			);
			if (tagMatch) {
				out += pushToken(tagMatch[0]);
				i += tagMatch[0].length;
				continue;
			}
		}

		out += text[i];
		i++;
	}

	return { masked: out, tokens, sentinelOpen, sentinelClose };
}

function restoreInlineProtected(result: MaskedInlineResult, transformed: string): string {
	if (result.tokens.length === 0) {
		return transformed;
	}
	const escapedOpen = result.sentinelOpen.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const escapedClose = result.sentinelClose.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const re = new RegExp(`${escapedOpen}(\\d+)${escapedClose}`, "g");
	return transformed.replace(re, (_, idxStr: string) => {
		const idx = Number.parseInt(idxStr, 10);
		return result.tokens[idx] ?? "";
	});
}

function replaceDelimitedJaEmphasis(
	text: string,
	starCount: 1 | 2 | 3,
	openTag: string,
	closeTag: string,
	recurseInner?: (inner: string) => string,
): string {
	const delim = "*".repeat(starCount);
	const len = text.length;
	let out = "";
	let i = 0;

	while (i < len) {
		// Check for an exact run of `starCount` unescaped asterisks
		if (
			text[i] === "*" &&
			!isEscaped(text, i) &&
			(i === 0 || text[i - 1] !== "*") &&
			text.startsWith(delim, i) &&
			text[i + starCount] !== "*"
		) {
			const contentStart = i + starCount;
			// Opening delimiter cannot be followed by whitespace or newline
			if (
				contentStart < len &&
				!isWhitespace(text[contentStart]) &&
				text[contentStart] !== "\n" &&
				text[contentStart] !== "\r"
			) {
				// Search for matching closing exact run on the same paragraph (no blank line)
				let scan = contentStart;
				let closeStart = -1;
				while (scan < len) {
					if (text[scan] === "\n") {
						// Do not cross line breaks to avoid matching across list items/headings
						break;
					}
					if (
						text[scan] === "*" &&
						!isEscaped(text, scan) &&
						text[scan - 1] !== "*" &&
						text.startsWith(delim, scan) &&
						text[scan + starCount] !== "*"
					) {
						if (scan > contentStart && !isWhitespace(text[scan - 1])) {
							closeStart = scan;
							break;
						}
					}
					scan++;
				}

				if (closeStart !== -1) {
					const inner = text.slice(contentStart, closeStart);
					const beforeOpen = i > 0 ? text[i - 1] : undefined;
					const firstInner = inner[0];
					const lastInner = inner[inner.length - 1];
					const afterClose =
						closeStart + starCount < len
							? text[closeStart + starCount]
							: undefined;

					const touchesJaPunct =
						isJaPunct(beforeOpen) ||
						isJaPunct(firstInner) ||
						isJaPunct(lastInner) ||
						isJaPunct(afterClose);

					if (touchesJaPunct) {
						const processedInner = recurseInner ? recurseInner(inner) : inner;
						out += `${openTag}${processedInner}${closeTag}`;
						i = closeStart + starCount;
						continue;
					}
				}
			}
		}

		out += text[i];
		i++;
	}

	return out;
}

function transformEmphasisInMaskedProse(text: string): string {
	// Order matters: *** before ** before *
	let current = replaceDelimitedJaEmphasis(
		text,
		3,
		"<strong><em>",
		"</em></strong>",
	);
	current = replaceDelimitedJaEmphasis(
		current,
		2,
		"<strong>",
		"</strong>",
		(inner) => replaceDelimitedJaEmphasis(inner, 1, "<em>", "</em>"),
	);
	current = replaceDelimitedJaEmphasis(current, 1, "<em>", "</em>");
	return current;
}

function transformProse(text: string): string {
	if (!text.includes("*")) return text;
	const masked = maskInlineProtected(text);
	return restoreInlineProtected(masked, transformEmphasisInMaskedProse(masked.masked));
}

export function transformJapaneseEmphasis(markdown: string): string {
	if (!markdown.includes("*")) return markdown;

	let output = "";
	let plainStart = 0;
	let cursor = 0;
	while (cursor < markdown.length) {
		const region = blockRegionAt(markdown, cursor);
		if (!region) {
			cursor++;
			continue;
		}
		output += transformProse(markdown.slice(plainStart, cursor));
		output += markdown.slice(cursor, region.end);
		cursor = region.end;
		plainStart = cursor;
	}
	return output + transformProse(markdown.slice(plainStart));
}
