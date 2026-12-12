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

export const VOID_HTML_TAGS: ReadonlySet<string> = new Set([
	"area",
	"base",
	"br",
	"col",
	"embed",
	"hr",
	"img",
	"input",
	"link",
	"meta",
	"param",
	"source",
	"track",
	"wbr",
]);

const CLOSE_TAG_RE = /^<\/([a-zA-Z][a-zA-Z0-9-]*)[ \t\r\n]*>/;

export function isWhitespace(ch: string | undefined): boolean {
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

export function isAttrNameStart(ch: string | undefined): boolean {
	if (!ch) return false;
	return isAsciiLetter(ch) || ch === "_" || ch === ":";
}

export function isAttrNameChar(ch: string | undefined): boolean {
	if (!ch) return false;
	return isTagNameChar(ch) || ch === "_" || ch === ":" || ch === ".";
}

interface ParsedOpenTag {
	token: HtmlTagToken;
	end: number;
}

export function tryParseOpenTag(doc: string, start: number): ParsedOpenTag | null {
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

export function tryParseCloseTag(fragment: string, start: number): HtmlTagToken | null {
	const closeMatch = CLOSE_TAG_RE.exec(fragment);
	if (!closeMatch) return null;

	const tagName = closeMatch[1];
	const lowerTagName = tagName.toLowerCase();
	const fullLen = closeMatch[0].length;
	return {
		kind: "close",
		tagName,
		lowerTagName,
		from: start,
		to: start + fullLen,
		nameFrom: start + 2,
		nameTo: start + 2 + tagName.length,
		attrs: {},
	};
}
