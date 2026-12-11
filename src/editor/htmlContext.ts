import { VOID_HTML_TAGS } from "./htmlData";

export type ExcludedRangeKind =
	| "frontmatter"
	| "code-fence"
	| "inline-code"
	| "math-block"
	| "math-inline"
	| "html-comment"
	| "autolink";

export interface ExcludedRange {
	kind: ExcludedRangeKind;
	from: number;
	to: number;
	/** True when delimiter ran to EOF without an explicit closing marker. */
	unclosed?: boolean;
}

export interface FrontMatterRange {
	from: number;
	to: number;
	contentFrom: number;
	contentTo: number;
}

export interface HtmlTagToken {
	kind: "open" | "close" | "self-closing" | "void";
	tagName: string;
	lowerTagName: string;
	from: number;
	to: number;
	nameFrom: number;
	nameTo: number;
	attrs: Record<string, string>;
}

export interface HtmlTagPair {
	tagName: string;
	lowerTagName: string;
	open: HtmlTagToken;
	close: HtmlTagToken;
}

export interface TagMismatch {
	kind: "unclosed" | "mismatched" | "stray-close";
	openTag?: HtmlTagToken;
	closeTag?: HtmlTagToken;
}

export interface EmbeddedBlock {
	kind: "script" | "style";
	openTagFrom: number;
	openTagTo: number;
	contentFrom: number;
	contentTo: number;
	closeTagFrom: number;
	closeTagTo: number;
	closed: boolean;
	attrs: Record<string, string>;
}

export interface HtmlScanResult {
	frontMatter: FrontMatterRange | null;
	excludedRanges: ExcludedRange[];
	tags: HtmlTagToken[];
	tagPairs: HtmlTagPair[];
	mismatches: TagMismatch[];
	embeddedBlocks: EmbeddedBlock[];
}

export type CursorContext =
	| {
			kind: "html-tag-open";
			prefix: string;
			replaceFrom: number;
			replaceTo: number;
			/** Unclosed ancestor tags ordered innermost-first. */
			openTagStack: string[];
	  }
	| {
			kind: "html-tag-close";
			prefix: string;
			replaceFrom: number;
			replaceTo: number;
			/** Unclosed ancestor tags ordered innermost-first. */
			openTagStack: string[];
			hasClosingGt: boolean;
	  }
	| {
			kind: "html-tag-attr";
			tagName: string;
			prefix: string;
			existingAttrs: string[];
			replaceFrom: number;
			replaceTo: number;
	  }
	| {
			kind: "html-attr-value";
			tagName: string;
			attrName: string;
			prefix: string;
			quote: '"' | "'" | "";
			replaceFrom: number;
			replaceTo: number;
	  }
	| {
			kind: "script-block";
			block: EmbeddedBlock;
	  }
	| {
			kind: "style-block";
			block: EmbeddedBlock;
	  }
	| {
			kind: "frontmatter-key";
			prefix: string;
			existingKeys: string[];
			replaceFrom: number;
			replaceTo: number;
	  }
	| {
			kind: "frontmatter-value";
			key: string;
			prefix: string;
			replaceFrom: number;
			replaceTo: number;
			needsLeadingSpace: boolean;
	  }
	| {
			kind: "citation";
			prefix: string;
			existingKeys: string[];
			replaceFrom: number;
			replaceTo: number;
	  }
	| {
			kind: "markdown";
			excludedReason?: ExcludedRangeKind;
	  };

const URI_AUTOLINK_RE = /^<[a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*>/;
const EMAIL_AUTOLINK_RE =
	/^<[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*>/;
const CLOSE_TAG_RE = /^<\/([a-zA-Z][a-zA-Z0-9-]*)[ \t\r\n]*>/;
const TYPING_URI_AUTOLINK_RE = /^<[a-zA-Z][a-zA-Z0-9+.-]*:/;
const TYPING_EMAIL_AUTOLINK_RE =
	/^<[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@/;

function isHorizontalSpace(ch: string | undefined): boolean {
	return ch === " " || ch === "\t";
}

function isWhitespace(ch: string | undefined): boolean {
	return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

function isAsciiLetter(ch: string | undefined): boolean {
	if (!ch) return false;
	const code = ch.charCodeAt(0);
	return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(ch: string | undefined): boolean {
	if (!ch) return false;
	const code = ch.charCodeAt(0);
	return (
		(code >= 65 && code <= 90) ||
		(code >= 97 && code <= 122) ||
		(code >= 48 && code <= 57) ||
		ch === "-"
	);
}

function isAttrNameStart(ch: string | undefined): boolean {
	if (!ch) return false;
	return isAsciiLetter(ch) || ch === "_" || ch === ":";
}

function isAttrNameChar(ch: string | undefined): boolean {
	if (!ch) return false;
	return isTagNameChar(ch) || ch === "_" || ch === ":" || ch === ".";
}

function findLineEnd(doc: string, pos: number): number {
	const nl = doc.indexOf("\n", pos);
	return nl === -1 ? doc.length : nl + 1;
}

function stripLineBreak(line: string): string {
	if (line.endsWith("\r\n")) return line.slice(0, -2);
	if (line.endsWith("\n") || line.endsWith("\r")) return line.slice(0, -1);
	return line;
}

function detectFrontMatter(doc: string): FrontMatterRange | null {
	const startOffset = doc.startsWith("\uFEFF") ? 1 : 0;
	const firstLineEnd = findLineEnd(doc, startOffset);
	if (firstLineEnd === doc.length && !doc.endsWith("\n")) {
		return null;
	}
	const firstLine = stripLineBreak(doc.slice(startOffset, firstLineEnd));
	if (!/^---[ \t]*$/.test(firstLine)) {
		return null;
	}

	let cursor = firstLineEnd;
	while (cursor < doc.length) {
		const nextEnd = findLineEnd(doc, cursor);
		const line = stripLineBreak(doc.slice(cursor, nextEnd));
		if (/^(?:---|\.\.\.)[ \t]*$/.test(line)) {
			return {
				from: startOffset,
				to: nextEnd,
				contentFrom: firstLineEnd,
				contentTo: cursor,
			};
		}
		cursor = nextEnd;
	}

	return null;
}

function isBlankLineStart(doc: string, pos: number): boolean {
	let p = pos;
	while (p < doc.length && isHorizontalSpace(doc[p])) p++;
	if (p >= doc.length) return false;
	if (doc[p] === "\n") return true;
	if (doc[p] === "\r" && doc[p + 1] === "\n") return true;
	return false;
}

function findParagraphLimit(doc: string, from: number): number {
	let p = from;
	while (p < doc.length) {
		const nl = doc.indexOf("\n", p);
		if (nl === -1) return doc.length;
		const nextLine = nl + 1;
		if (nextLine < doc.length && isBlankLineStart(doc, nextLine)) {
			return nextLine;
		}
		p = nextLine;
	}
	return doc.length;
}

interface ParsedOpenTag {
	token: HtmlTagToken;
	end: number;
}

function tryParseOpenTag(doc: string, start: number): ParsedOpenTag | null {
	let pos = start + 1;
	if (!isAsciiLetter(doc[pos])) return null;

	const nameFrom = pos;
	pos++;
	while (pos < doc.length && isTagNameChar(doc[pos])) {
		pos++;
	}
	const nameTo = pos;
	const tagName = doc.slice(nameFrom, nameTo);
	const lowerTagName = tagName.toLowerCase();

	// Immediately after tag name must be whitespace, '/', or '>'
	const afterName = doc[pos];
	if (afterName !== ">" && afterName !== "/" && !isWhitespace(afterName)) {
		return null;
	}

	const attrs: Record<string, string> = {};
	let selfClosing = false;

	while (pos < doc.length) {
		while (pos < doc.length && isWhitespace(doc[pos])) pos++;
		if (pos >= doc.length) return null;

		if (doc[pos] === ">") {
			pos++;
			break;
		}
		if (doc[pos] === "/" && doc[pos + 1] === ">") {
			selfClosing = true;
			pos += 2;
			break;
		}

		if (!isAttrNameStart(doc[pos])) {
			return null;
		}
		const attrStart = pos;
		pos++;
		while (pos < doc.length && isAttrNameChar(doc[pos])) pos++;
		const attrName = doc.slice(attrStart, pos).toLowerCase();

		while (pos < doc.length && isWhitespace(doc[pos])) pos++;

		if (doc[pos] === "=") {
			pos++;
			while (pos < doc.length && isWhitespace(doc[pos])) pos++;
			if (pos >= doc.length) return null;

			const ch = doc[pos];
			if (ch === '"' || ch === "'") {
				const quote = ch;
				pos++;
				const valStart = pos;
				const closeQuote = doc.indexOf(quote, pos);
				if (closeQuote === -1) return null;
				attrs[attrName] = doc.slice(valStart, closeQuote);
				pos = closeQuote + 1;
			} else {
				const valStart = pos;
				while (
					pos < doc.length &&
					!isWhitespace(doc[pos]) &&
					doc[pos] !== '"' &&
					doc[pos] !== "'" &&
					doc[pos] !== "=" &&
					doc[pos] !== "<" &&
					doc[pos] !== ">" &&
					doc[pos] !== "`"
				) {
					pos++;
				}
				if (pos === valStart) return null;
				// Handle unquoted value followed directly by `/>`
				let valEnd = pos;
				if (doc[valEnd - 1] === "/" && doc[valEnd] === ">") {
					valEnd--;
					pos = valEnd;
				}
				attrs[attrName] = doc.slice(valStart, valEnd);
			}
		} else {
			attrs[attrName] = "";
		}
	}

	if (doc[pos - 1] !== ">") return null;

	const kind: HtmlTagToken["kind"] = selfClosing
		? "self-closing"
		: VOID_HTML_TAGS.has(lowerTagName)
			? "void"
			: "open";

	return {
		token: {
			kind,
			tagName,
			lowerTagName,
			from: start,
			to: pos,
			nameFrom,
			nameTo,
			attrs,
		},
		end: pos,
	};
}

export function scanHtmlDocument(doc: string): HtmlScanResult {
	const excludedRanges: ExcludedRange[] = [];
	const tags: HtmlTagToken[] = [];
	const tagPairs: HtmlTagPair[] = [];
	const mismatches: TagMismatch[] = [];
	const embeddedBlocks: EmbeddedBlock[] = [];
	const openStack: HtmlTagToken[] = [];
	const mismatchedOpens = new Set<HtmlTagToken>();

	const frontMatter = detectFrontMatter(doc);
	let i = 0;
	let atLineStart = true;

	if (frontMatter) {
		excludedRanges.push({
			kind: "frontmatter",
			from: frontMatter.from,
			to: frontMatter.to,
		});
		i = frontMatter.to;
		atLineStart = true;
	}

	while (i < doc.length) {
		// 1. Check fenced code blocks at line start
		if (atLineStart) {
			const lineStart = i;
			let indent = 0;
			let p = i;
			while (p < doc.length && doc[p] === " " && indent < 4) {
				p++;
				indent++;
			}
			if (indent <= 3 && (doc[p] === "`" || doc[p] === "~")) {
				const fenceChar = doc[p];
				let fenceLen = 0;
				while (p + fenceLen < doc.length && doc[p + fenceLen] === fenceChar) {
					fenceLen++;
				}
				if (fenceLen >= 3) {
					const openLineEnd = findLineEnd(doc, p + fenceLen);
					const infoString = stripLineBreak(doc.slice(p + fenceLen, openLineEnd));
					// CommonMark: backtick fence info string cannot contain backticks
					if (fenceChar === "~" || !infoString.includes("`")) {
						let scanPos = openLineEnd;
						let closedEnd = -1;
						while (scanPos < doc.length) {
							const nextLineEnd = findLineEnd(doc, scanPos);
							const line = stripLineBreak(doc.slice(scanPos, nextLineEnd));
							let cIndent = 0;
							while (cIndent < line.length && line[cIndent] === " " && cIndent < 4) {
								cIndent++;
							}
							if (cIndent <= 3 && line[cIndent] === fenceChar) {
								let closeLen = 0;
								while (
									cIndent + closeLen < line.length &&
									line[cIndent + closeLen] === fenceChar
								) {
									closeLen++;
								}
								const trailing = line.slice(cIndent + closeLen);
								if (closeLen >= fenceLen && /^[ \t]*$/.test(trailing)) {
									closedEnd = nextLineEnd;
									break;
								}
							}
							scanPos = nextLineEnd;
						}
						const fenceEnd = closedEnd !== -1 ? closedEnd : doc.length;
						excludedRanges.push({
							kind: "code-fence",
							from: lineStart,
							to: fenceEnd,
							unclosed: closedEnd === -1,
						});
						i = fenceEnd;
						atLineStart = true;
						continue;
					}
				}
			}
		}

		const ch = doc[i];

		// 2. Backslash escapes for markdown special chars
		if (ch === "\\" && i + 1 < doc.length) {
			const next = doc[i + 1];
			if (next === "$" || next === "`" || next === "<" || next === "\\") {
				i += 2;
				atLineStart = false;
				continue;
			}
		}

		// 3. Block math $$...$$
		if (ch === "$" && doc[i + 1] === "$") {
			let p = i + 2;
			let closeIdx = -1;
			while (p < doc.length - 1) {
				if (doc[p] === "\\") {
					p += 2;
					continue;
				}
				if (doc[p] === "$" && doc[p + 1] === "$") {
					closeIdx = p;
					break;
				}
				p++;
			}
			if (closeIdx !== -1) {
				excludedRanges.push({
					kind: "math-block",
					from: i,
					to: closeIdx + 2,
				});
				i = closeIdx + 2;
				atLineStart = false;
				continue;
			}
			if (atLineStart) {
				excludedRanges.push({
					kind: "math-block",
					from: i,
					to: doc.length,
					unclosed: true,
				});
				i = doc.length;
				break;
			}
		}

		// 4. Inline math $...$
		if (ch === "$" && doc[i + 1] !== "$") {
			const next = doc[i + 1];
			if (next !== undefined && !isWhitespace(next)) {
				const paraLimit = findParagraphLimit(doc, i + 1);
				let p = i + 1;
				let closeIdx = -1;
				while (p < paraLimit) {
					if (doc[p] === "\\") {
						p += 2;
						continue;
					}
					if (doc[p] === "$") {
						if (doc[p + 1] === "$") {
							break;
						}
						if (!isWhitespace(doc[p - 1])) {
							closeIdx = p;
							break;
						}
					}
					p++;
				}
				if (closeIdx !== -1) {
					excludedRanges.push({
						kind: "math-inline",
						from: i,
						to: closeIdx + 1,
					});
					i = closeIdx + 1;
					atLineStart = false;
					continue;
				}
			}
		}

		// 5. Inline code spans `...`
		if (ch === "`") {
			let tickLen = 0;
			while (i + tickLen < doc.length && doc[i + tickLen] === "`") {
				tickLen++;
			}
			const paraLimit = findParagraphLimit(doc, i + tickLen);
			let p = i + tickLen;
			let closeStart = -1;
			while (p < paraLimit) {
				if (doc[p] === "`") {
					let run = 0;
					while (p + run < paraLimit && doc[p + run] === "`") run++;
					if (run === tickLen) {
						closeStart = p;
						break;
					}
					p += run;
				} else {
					p++;
				}
			}
			if (closeStart !== -1) {
				excludedRanges.push({
					kind: "inline-code",
					from: i,
					to: closeStart + tickLen,
				});
				i = closeStart + tickLen;
				atLineStart = false;
				continue;
			}
			i += tickLen;
			atLineStart = false;
			continue;
		}

		// 6. HTML constructs & autolinks starting with '<'
		if (ch === "<") {
			// HTML comment <!-- ... -->
			if (doc.startsWith("<!--", i)) {
				const closeIdx = doc.indexOf("-->", i + 4);
				const end = closeIdx === -1 ? doc.length : closeIdx + 3;
				excludedRanges.push({
					kind: "html-comment",
					from: i,
					to: end,
					unclosed: closeIdx === -1,
				});
				i = end;
				atLineStart = false;
				continue;
			}

			// CDATA <![CDATA[ ... ]]>
			if (doc.startsWith("<![CDATA[", i)) {
				const closeIdx = doc.indexOf("]]>", i + 9);
				const end = closeIdx === -1 ? doc.length : closeIdx + 3;
				excludedRanges.push({
					kind: "html-comment",
					from: i,
					to: end,
					unclosed: closeIdx === -1,
				});
				i = end;
				atLineStart = false;
				continue;
			}

			// Declaration <!DOCTYPE ...> or processing instruction <? ... ?>
			if (doc[i + 1] === "!" || doc[i + 1] === "?") {
				const closeIdx = doc.indexOf(">", i + 2);
				if (closeIdx !== -1) {
					i = closeIdx + 1;
					atLineStart = false;
					continue;
				}
			}

			// Autolinks (<https://...>, <user@example.com>)
			const slice = doc.slice(i);
			const autolinkMatch =
				URI_AUTOLINK_RE.exec(slice) ?? EMAIL_AUTOLINK_RE.exec(slice);
			if (autolinkMatch) {
				const end = i + autolinkMatch[0].length;
				excludedRanges.push({
					kind: "autolink",
					from: i,
					to: end,
				});
				i = end;
				atLineStart = false;
				continue;
			}

			// Closing HTML tag </tag>
			if (doc[i + 1] === "/") {
				const closeMatch = CLOSE_TAG_RE.exec(slice);
				if (closeMatch) {
					const tagName = closeMatch[1];
					const lowerTagName = tagName.toLowerCase();
					const fullLen = closeMatch[0].length;
					const closeToken: HtmlTagToken = {
						kind: "close",
						tagName,
						lowerTagName,
						from: i,
						to: i + fullLen,
						nameFrom: i + 2,
						nameTo: i + 2 + tagName.length,
						attrs: {},
					};
					tags.push(closeToken);

					if (openStack.length === 0) {
						mismatches.push({
							kind: "stray-close",
							closeTag: closeToken,
						});
					} else {
						let matchIdx = -1;
						for (let s = openStack.length - 1; s >= 0; s--) {
							if (openStack[s].lowerTagName === lowerTagName) {
								matchIdx = s;
								break;
							}
						}
						if (matchIdx === openStack.length - 1) {
							const open = openStack.pop()!;
							tagPairs.push({
								tagName: open.tagName,
								lowerTagName: open.lowerTagName,
								open,
								close: closeToken,
							});
						} else if (matchIdx >= 0) {
							while (openStack.length - 1 > matchIdx) {
								const unclosed = openStack.pop()!;
								if (!mismatchedOpens.has(unclosed)) {
									mismatches.push({
										kind: "unclosed",
										openTag: unclosed,
									});
								}
							}
							const open = openStack.pop()!;
							tagPairs.push({
								tagName: open.tagName,
								lowerTagName: open.lowerTagName,
								open,
								close: closeToken,
							});
						} else {
							const top = openStack[openStack.length - 1];
							mismatchedOpens.add(top);
							mismatches.push({
								kind: "mismatched",
								openTag: top,
								closeTag: closeToken,
							});
						}
					}

					i += fullLen;
					atLineStart = false;
					continue;
				}
			}

			// Opening / void / self-closing HTML tag
			const parsedOpen = tryParseOpenTag(doc, i);
			if (parsedOpen) {
				const { token, end } = parsedOpen;
				tags.push(token);

				if (
					token.kind === "open" &&
					(token.lowerTagName === "script" || token.lowerTagName === "style")
				) {
					const rawKind = token.lowerTagName;
					const closeRe = new RegExp(`</${rawKind}[ \\t\\r\\n]*>`, "gi");
					closeRe.lastIndex = end;
					const closeMatch = closeRe.exec(doc);
					if (closeMatch) {
						const closeFrom = closeMatch.index;
						const closeTo = closeFrom + closeMatch[0].length;
						const closeTagName = doc.slice(
							closeFrom + 2,
							closeFrom + 2 + rawKind.length,
						);
						const closeToken: HtmlTagToken = {
							kind: "close",
							tagName: closeTagName,
							lowerTagName: rawKind,
							from: closeFrom,
							to: closeTo,
							nameFrom: closeFrom + 2,
							nameTo: closeFrom + 2 + rawKind.length,
							attrs: {},
						};
						tags.push(closeToken);
						tagPairs.push({
							tagName: token.tagName,
							lowerTagName: rawKind,
							open: token,
							close: closeToken,
						});
						embeddedBlocks.push({
							kind: rawKind,
							openTagFrom: token.from,
							openTagTo: token.to,
							contentFrom: token.to,
							contentTo: closeFrom,
							closeTagFrom: closeFrom,
							closeTagTo: closeTo,
							closed: true,
							attrs: token.attrs,
						});
						i = closeTo;
						atLineStart = false;
						continue;
					}

					// Unclosed <script> or <style>
					embeddedBlocks.push({
						kind: rawKind,
						openTagFrom: token.from,
						openTagTo: token.to,
						contentFrom: token.to,
						contentTo: doc.length,
						closeTagFrom: doc.length,
						closeTagTo: doc.length,
						closed: false,
						attrs: token.attrs,
					});
					mismatches.push({
						kind: "unclosed",
						openTag: token,
					});
					i = doc.length;
					break;
				}

				if (token.kind === "open") {
					openStack.push(token);
				}
				i = end;
				atLineStart = false;
				continue;
			}
		}

		atLineStart = ch === "\n";
		i++;
	}

	// Remaining unclosed tags on stack
	for (const unclosed of openStack) {
		if (!mismatchedOpens.has(unclosed)) {
			mismatches.push({
				kind: "unclosed",
				openTag: unclosed,
			});
		}
	}

	return {
		frontMatter,
		excludedRanges,
		tags,
		tagPairs,
		mismatches,
		embeddedBlocks,
	};
}

function computeOpenTagStackBefore(
	tags: readonly HtmlTagToken[],
	limitOffset: number,
): string[] {
	const stack: string[] = [];
	for (const tag of tags) {
		if (tag.to > limitOffset) break;
		if (tag.kind === "open") {
			stack.push(tag.tagName);
		} else if (tag.kind === "close") {
			for (let idx = stack.length - 1; idx >= 0; idx--) {
				if (stack[idx].toLowerCase() === tag.lowerTagName) {
					stack.splice(idx, 1);
					break;
				}
			}
		}
	}
	return stack.reverse();
}

function extractExistingFrontMatterKeys(content: string): string[] {
	const keys: string[] = [];
	for (const rawLine of content.split(/\r?\n/)) {
		const m = /^([a-zA-Z_][a-zA-Z0-9_-]*):/.exec(rawLine);
		if (m) keys.push(m[1]);
	}
	return keys;
}

function isOffsetInsideExcluded(
	range: ExcludedRange,
	offset: number,
): boolean {
	if (range.kind === "frontmatter") {
		return offset >= range.from && offset <= range.to;
	}
	if (range.unclosed) {
		return offset > range.from && offset <= range.to;
	}
	return offset > range.from && offset < range.to;
}

function hasUnclosedInlineBacktickBefore(
	doc: string,
	offset: number,
	scan: HtmlScanResult,
): boolean {
	const lineStart = doc.lastIndexOf("\n", offset - 1) + 1;
	let count = 0;
	for (let p = lineStart; p < offset; p++) {
		if (doc[p] === "\\" && doc[p + 1] === "`") {
			p++;
			continue;
		}
		if (doc[p] === "`") {
			const insideExcluded = scan.excludedRanges.some(
				(r) => p >= r.from && p < r.to,
			);
			const insideTag = scan.tags.some((t) => p >= t.from && p < t.to);
			if (!insideExcluded && !insideTag) {
				count++;
			}
		}
	}
	return count % 2 === 1;
}

function parseTagFragmentAtCursor(
	doc: string,
	ltPos: number,
	offset: number,
	tags: readonly HtmlTagToken[],
): CursorContext | null {
	const fragment = doc.slice(ltPos, offset);
	if (!fragment.startsWith("<")) return null;

	if (
		fragment.startsWith("<!--") ||
		fragment.startsWith("<!") ||
		fragment.startsWith("<?")
	) {
		return { kind: "markdown", excludedReason: "html-comment" };
	}

	if (
		TYPING_URI_AUTOLINK_RE.test(fragment) ||
		TYPING_EMAIL_AUTOLINK_RE.test(fragment)
	) {
		return { kind: "markdown", excludedReason: "autolink" };
	}

	// Closing tag: </ or </div
	const closeMatch = /^<\/([a-zA-Z0-9-]*)$/.exec(fragment);
	if (closeMatch) {
		const trailingGt = /^[ \t]*>/.exec(doc.slice(offset));
		return {
			kind: "html-tag-close",
			prefix: closeMatch[1],
			replaceFrom: ltPos,
			replaceTo: trailingGt ? offset + trailingGt[0].length : offset,
			openTagStack: computeOpenTagStackBefore(tags, ltPos),
			hasClosingGt: Boolean(trailingGt),
		};
	}

	// Opening tag name: < or <sc
	const openNameMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)?$/.exec(fragment);
	if (openNameMatch) {
		return {
			kind: "html-tag-open",
			prefix: openNameMatch[1] ?? "",
			replaceFrom: ltPos,
			replaceTo: offset,
			openTagStack: computeOpenTagStackBefore(tags, ltPos),
		};
	}

	// Attributes or attribute values: <tagName ...
	const tagHeader = /^<([a-zA-Z][a-zA-Z0-9-]*)[ \t\r\n]+/.exec(fragment);
	if (!tagHeader) {
		return null;
	}

	const tagName = tagHeader[1];
	let pos = tagHeader[0].length;
	const existingAttrs: string[] = [];

	while (pos < fragment.length) {
		while (pos < fragment.length && isWhitespace(fragment[pos])) pos++;
		if (pos >= fragment.length) {
			return {
				kind: "html-tag-attr",
				tagName,
				prefix: "",
				existingAttrs,
				replaceFrom: offset,
				replaceTo: offset,
			};
		}

		if (fragment[pos] === "/") {
			return null;
		}
		if (!isAttrNameStart(fragment[pos])) {
			return null;
		}

		const attrStart = pos;
		pos++;
		while (pos < fragment.length && isAttrNameChar(fragment[pos])) pos++;
		const attrName = fragment.slice(attrStart, pos);

		if (pos >= fragment.length) {
			return {
				kind: "html-tag-attr",
				tagName,
				prefix: attrName,
				existingAttrs,
				replaceFrom: ltPos + attrStart,
				replaceTo: offset,
			};
		}

		existingAttrs.push(attrName.toLowerCase());
		while (pos < fragment.length && isWhitespace(fragment[pos])) pos++;
		if (pos >= fragment.length) {
			return {
				kind: "html-tag-attr",
				tagName,
				prefix: "",
				existingAttrs,
				replaceFrom: offset,
				replaceTo: offset,
			};
		}

		if (fragment[pos] !== "=") {
			continue;
		}

		// Consume '='
		pos++;
		while (pos < fragment.length && isWhitespace(fragment[pos])) pos++;
		if (pos >= fragment.length) {
			return {
				kind: "html-attr-value",
				tagName,
				attrName: attrName.toLowerCase(),
				prefix: "",
				quote: "",
				replaceFrom: offset,
				replaceTo: offset,
			};
		}

		const q = fragment[pos];
		if (q === '"' || q === "'") {
			pos++;
			const valStart = pos;
			const closeIdx = fragment.indexOf(q, pos);
			if (closeIdx === -1) {
				return {
					kind: "html-attr-value",
					tagName,
					attrName: attrName.toLowerCase(),
					prefix: fragment.slice(valStart),
					quote: q,
					replaceFrom: ltPos + valStart,
					replaceTo: offset,
				};
			}
			pos = closeIdx + 1;
		} else {
			const valStart = pos;
			while (
				pos < fragment.length &&
				!isWhitespace(fragment[pos]) &&
				fragment[pos] !== '"' &&
				fragment[pos] !== "'" &&
				fragment[pos] !== "=" &&
				fragment[pos] !== "<" &&
				fragment[pos] !== ">" &&
				fragment[pos] !== "`"
			) {
				pos++;
			}
			if (pos >= fragment.length) {
				return {
					kind: "html-attr-value",
					tagName,
					attrName: attrName.toLowerCase(),
					prefix: fragment.slice(valStart),
					quote: "",
					replaceFrom: ltPos + valStart,
					replaceTo: offset,
				};
			}
		}
	}

	return {
		kind: "html-tag-attr",
		tagName,
		prefix: "",
		existingAttrs,
		replaceFrom: offset,
		replaceTo: offset,
	};
}

export function analyzeCursorContext(
	doc: string,
	rawOffset: number,
	precomputedScan?: HtmlScanResult,
): CursorContext {
	const offset = Math.max(0, Math.min(rawOffset, doc.length));
	const scan = precomputedScan ?? scanHtmlDocument(doc);

	// 1. YAML Front Matter
	if (
		scan.frontMatter &&
		offset >= scan.frontMatter.contentFrom &&
		offset <= scan.frontMatter.contentTo
	) {
		const fm = scan.frontMatter;
		const prevNl = doc.lastIndexOf("\n", offset - 1);
		const lineStart = Math.max(fm.contentFrom, prevNl + 1);
		const lineBefore = doc.slice(lineStart, offset);
		const existingKeys = extractExistingFrontMatterKeys(
			doc.slice(fm.contentFrom, fm.contentTo),
		);

		const valMatch = /^([a-zA-Z_][a-zA-Z0-9_-]*):(.*)$/.exec(lineBefore);
		if (valMatch) {
			const key = valMatch[1];
			const afterColon = valMatch[2];
			const leadingSpaces = /^[ \t]*/.exec(afterColon)?.[0].length ?? 0;
			const prefix = afterColon.slice(leadingSpaces);
			return {
				kind: "frontmatter-value",
				key,
				prefix,
				replaceFrom: offset - prefix.length,
				replaceTo: offset,
				needsLeadingSpace: afterColon.length === 0,
			};
		}

		const keyMatch = /^([a-zA-Z0-9_-]*)$/.exec(lineBefore);
		if (keyMatch) {
			return {
				kind: "frontmatter-key",
				prefix: keyMatch[1],
				existingKeys,
				replaceFrom: lineStart,
				replaceTo: offset,
			};
		}

		return { kind: "markdown", excludedReason: "frontmatter" };
	}

	// 2. Embedded <script> / <style> blocks
	for (const block of scan.embeddedBlocks) {
		if (offset >= block.contentFrom && offset <= block.contentTo) {
			if (!block.closed) {
				const before = doc.slice(block.contentFrom, offset);
				const closeTyping = /(?:^|[\r\n \t])<\/([a-zA-Z]*)$/.exec(before);
				if (
					closeTyping &&
					block.kind.startsWith(closeTyping[1].toLowerCase())
				) {
					const prefix = closeTyping[1];
					return {
						kind: "html-tag-close",
						prefix,
						replaceFrom: offset - (2 + prefix.length),
						replaceTo: offset,
						openTagStack: [block.kind],
						hasClosingGt: doc[offset] === ">",
					};
				}
			}
			return {
				kind: block.kind === "script" ? "script-block" : "style-block",
				block,
			};
		}
	}

	// 3. Excluded Markdown ranges (fences, inline code, math, comments, autolinks, frontmatter delimiters)
	for (const range of scan.excludedRanges) {
		if (isOffsetInsideExcluded(range, offset)) {
			return { kind: "markdown", excludedReason: range.kind };
		}
	}

	if (hasUnclosedInlineBacktickBefore(doc, offset, scan)) {
		return { kind: "markdown", excludedReason: "inline-code" };
	}

	// 4. Citation \cite{...}
	const lineStart = doc.lastIndexOf("\n", offset - 1) + 1;
	const lineBefore = doc.slice(lineStart, offset);
	const citeMatch = /\\cite\{([^{}\r\n]*)$/.exec(lineBefore);
	if (citeMatch) {
		const inside = citeMatch[1];
		const parts = inside.split(",");
		const lastPart = parts[parts.length - 1];
		const prefix = lastPart.replace(/^[ \t]+/, "");
		const existingKeys = parts
			.slice(0, -1)
			.map((k) => k.trim())
			.filter(Boolean);
		return {
			kind: "citation",
			prefix,
			existingKeys,
			replaceFrom: offset - prefix.length,
			replaceTo: offset,
		};
	}

	// 5. Cursor inside an already-parsed complete HTML tag (e.g. `<canvas id="c" w|>`)
	for (const tag of scan.tags) {
		if (tag.from < offset && offset < tag.to) {
			const ctx = parseTagFragmentAtCursor(doc, tag.from, offset, scan.tags);
			if (ctx) return ctx;
			return { kind: "markdown" };
		}
	}

	// 6. Unclosed/in-progress HTML tag fragment before cursor
	let boundary = 0;
	for (const r of scan.excludedRanges) {
		if (r.to <= offset && r.to > boundary) boundary = r.to;
	}
	for (const t of scan.tags) {
		if (t.to <= offset && t.to > boundary) boundary = t.to;
	}
	for (const b of scan.embeddedBlocks) {
		if (b.closeTagTo <= offset && b.closeTagTo > boundary) {
			boundary = b.closeTagTo;
		}
	}

	const searchStart = Math.max(boundary, offset - 2048);
	const ltPos = doc.lastIndexOf("<", offset - 1);
	if (ltPos >= searchStart) {
		// Ensure there is no unquoted '>' between ltPos and offset
		const ctx = parseTagFragmentAtCursor(doc, ltPos, offset, scan.tags);
		if (ctx) return ctx;
	}

	return { kind: "markdown" };
}
