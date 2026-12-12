import {
	scanHtmlDocument,
	type EmbeddedBlock,
	type ExcludedRange,
	type ExcludedRangeKind,
	type HtmlScanResult,
} from "./htmlDocumentScanner";
import {
	isAttrNameChar,
	isAttrNameStart,
	isWhitespace,
	type HtmlTagToken,
} from "./htmlTagParser";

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

const TYPING_URI_AUTOLINK_RE = /^<[a-zA-Z][a-zA-Z0-9+.-]*:/;
const TYPING_EMAIL_AUTOLINK_RE =
	/^<[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@/;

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
