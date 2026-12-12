import {
	isWhitespace,
	tryParseCloseTag,
	tryParseOpenTag,
	type HtmlTagToken,
} from "./htmlTagParser";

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

const URI_AUTOLINK_RE = /^<[a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*>/;
const EMAIL_AUTOLINK_RE =
	/^<[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*>/;

function isHorizontalSpace(ch: string | undefined): boolean {
	return ch === " " || ch === "\t";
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
			const closeToken = doc[i + 1] === "/" ? tryParseCloseTag(slice, i) : null;
			if (closeToken) {
				const { lowerTagName } = closeToken;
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

				i = closeToken.to;
				atLineStart = false;
				continue;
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
