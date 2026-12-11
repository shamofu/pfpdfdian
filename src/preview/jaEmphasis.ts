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

const JA_PUNCT_CHAR_RE =
	/^[\u3001-\u303F\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF65\u2018-\u201F\u2026\u2014\u2013]$/;

function isJaPunct(ch: string | undefined): boolean {
	return ch !== undefined && JA_PUNCT_CHAR_RE.test(ch);
}

function isWhitespace(ch: string | undefined): boolean {
	return ch !== undefined && /\s/.test(ch);
}

function isEscaped(text: string, index: number): boolean {
	let backslashes = 0;
	for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) {
		backslashes++;
	}
	return backslashes % 2 === 1;
}

interface TextSegment {
	protected: boolean;
	text: string;
}

/**
 * Split markdown into block-level protected regions (fenced code blocks,
 * display math `$$...$$`, HTML comments, and raw `<script>`/`<style>`/`<pre>`/`<code>`
 * elements) and transformable prose regions.
 */
function splitBlockProtectedRegions(markdown: string): TextSegment[] {
	const segments: TextSegment[] = [];
	const len = markdown.length;
	let cursor = 0;
	let plainStart = 0;

	const flushPlain = (end: number): void => {
		if (end > plainStart) {
			segments.push({ protected: false, text: markdown.slice(plainStart, end) });
		}
	};

	const atLineStart = (idx: number): boolean =>
		idx === 0 || markdown[idx - 1] === "\n";

	while (cursor < len) {
		// 1. Fenced code block at line start (up to 3 leading spaces + ``` or ~~~)
		if (atLineStart(cursor)) {
			const lineEndIdx = markdown.indexOf("\n", cursor);
			const lineEnd = lineEndIdx === -1 ? len : lineEndIdx;
			const rawLine = markdown.slice(cursor, lineEnd);
			const lineNoCr = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
			const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(lineNoCr);
			if (fenceMatch) {
				const fenceChar = fenceMatch[1][0];
				const fenceLen = fenceMatch[1].length;
				// For backtick fences, info string cannot contain backticks in CommonMark
				const infoStr = lineNoCr.slice(fenceMatch[0].length);
				if (fenceChar === "~" || !infoStr.includes("`")) {
					flushPlain(cursor);
					let scan = lineEndIdx === -1 ? len : lineEndIdx + 1;
					const closeRe = new RegExp(
						`^ {0,3}${fenceChar === "`" ? "`" : "~"}{${fenceLen},}[ \\t]*$`,
					);
					while (scan < len) {
						const nextNl = markdown.indexOf("\n", scan);
						const endOfLine = nextNl === -1 ? len : nextNl;
						const candidate = markdown.slice(scan, endOfLine);
						const candNoCr = candidate.endsWith("\r")
							? candidate.slice(0, -1)
							: candidate;
						scan = nextNl === -1 ? len : nextNl + 1;
						if (closeRe.test(candNoCr)) {
							break;
						}
					}
					segments.push({
						protected: true,
						text: markdown.slice(cursor, scan),
					});
					cursor = scan;
					plainStart = cursor;
					continue;
				}
			}
		}

		// 2. HTML comments <!-- ... -->
		if (markdown.startsWith("<!--", cursor)) {
			const closeIdx = markdown.indexOf("-->", cursor + 4);
			const end = closeIdx === -1 ? len : closeIdx + 3;
			flushPlain(cursor);
			segments.push({ protected: true, text: markdown.slice(cursor, end) });
			cursor = end;
			plainStart = cursor;
			continue;
		}

		// 3. Raw HTML containers: <script>, <style>, <pre>, <code>
		if (markdown[cursor] === "<") {
			const rawTagMatch = /^<(script|style|pre|code)(?=[\s>/])/i.exec(
				markdown.slice(cursor),
			);
			if (rawTagMatch) {
				const tagName = rawTagMatch[1].toLowerCase();
				const openEnd = markdown.indexOf(">", cursor + rawTagMatch[0].length);
				if (openEnd !== -1) {
					const closeRe = new RegExp(`</${tagName}\\s*>`, "i");
					const rest = markdown.slice(openEnd + 1);
					const closeMatch = closeRe.exec(rest);
					const end = closeMatch
						? openEnd + 1 + closeMatch.index + closeMatch[0].length
						: len;
					flushPlain(cursor);
					segments.push({ protected: true, text: markdown.slice(cursor, end) });
					cursor = end;
					plainStart = cursor;
					continue;
				}
			}
		}

		// 4. Display math $$ ... $$
		if (
			markdown[cursor] === "$" &&
			markdown[cursor + 1] === "$" &&
			!isEscaped(markdown, cursor)
		) {
			let scan = cursor + 2;
			let foundClose = -1;
			while (scan < len - 1) {
				if (
					markdown[scan] === "$" &&
					markdown[scan + 1] === "$" &&
					!isEscaped(markdown, scan)
				) {
					foundClose = scan + 2;
					break;
				}
				scan++;
			}
			if (foundClose !== -1) {
				flushPlain(cursor);
				segments.push({
					protected: true,
					text: markdown.slice(cursor, foundClose),
				});
				cursor = foundClose;
				plainStart = cursor;
				continue;
			}
		}

		cursor++;
	}

	flushPlain(len);
	return segments;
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
		// Inline code span: N backticks matched by exact N backticks
		if (text[i] === "`" && !isEscaped(text, i)) {
			let tickCount = 1;
			while (i + tickCount < len && text[i + tickCount] === "`") {
				tickCount++;
			}
			let scan = i + tickCount;
			let closeEnd = -1;
			while (scan < len) {
				if (text[scan] === "`") {
					let run = 1;
					while (scan + run < len && text[scan + run] === "`") {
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
			if (closeEnd !== -1) {
				out += pushToken(text.slice(i, closeEnd));
				i = closeEnd;
				continue;
			}
			out += text.slice(i, i + tickCount);
			i += tickCount;
			continue;
		}

		// Inline math: $...$ (single line, no space after opening $, no space before closing $, closing $ not followed by digit)
		if (
			text[i] === "$" &&
			text[i + 1] !== "$" &&
			!isEscaped(text, i) &&
			i + 1 < len &&
			!isWhitespace(text[i + 1]) &&
			text[i + 1] !== "\n"
		) {
			let scan = i + 1;
			let closeIdx = -1;
			while (scan < len && text[scan] !== "\n") {
				if (text[scan] === "$" && !isEscaped(text, scan)) {
					const prev = text[scan - 1];
					const next = text[scan + 1];
					if (!isWhitespace(prev) && !(next !== undefined && /[0-9]/.test(next))) {
						closeIdx = scan;
						break;
					}
				}
				scan++;
			}
			if (closeIdx !== -1 && closeIdx > i + 1) {
				out += pushToken(text.slice(i, closeIdx + 1));
				i = closeIdx + 1;
				continue;
			}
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

export function transformJapaneseEmphasis(markdown: string): string {
	if (!markdown.includes("*")) {
		return markdown;
	}

	const segments = splitBlockProtectedRegions(markdown);
	let output = "";

	for (const seg of segments) {
		if (seg.protected || !seg.text.includes("*")) {
			output += seg.text;
			continue;
		}
		const masked = maskInlineProtected(seg.text);
		const transformed = transformEmphasisInMaskedProse(masked.masked);
		output += restoreInlineProtected(masked, transformed);
	}

	return output;
}
