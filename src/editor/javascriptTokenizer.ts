import { isDigit, type HighlightToken } from "./embeddedTokenizer";

const JS_KEYWORDS = new Set([
	"async",
	"await",
	"break",
	"case",
	"catch",
	"class",
	"const",
	"continue",
	"debugger",
	"default",
	"delete",
	"do",
	"else",
	"export",
	"extends",
	"false",
	"finally",
	"for",
	"from",
	"function",
	"get",
	"if",
	"import",
	"in",
	"Infinity",
	"instanceof",
	"let",
	"NaN",
	"new",
	"null",
	"of",
	"return",
	"set",
	"static",
	"super",
	"switch",
	"this",
	"throw",
	"true",
	"try",
	"typeof",
	"undefined",
	"var",
	"void",
	"while",
	"with",
	"yield",
]);

const REGEX_PRECEDING_KEYWORDS = new Set([
	"return",
	"throw",
	"case",
	"in",
	"of",
	"typeof",
	"void",
	"delete",
	"new",
	"await",
	"yield",
	"else",
]);

function isIdentStart(ch: string | undefined): boolean {
	if (!ch) return false;
	return /[A-Za-z_$]/.test(ch);
}

function isIdentChar(ch: string | undefined): boolean {
	if (!ch) return false;
	return /[A-Za-z0-9_$]/.test(ch);
}

export function tokenizeJavaScript(
	code: string,
	baseOffset: number,
): HighlightToken[] {
	const tokens: HighlightToken[] = [];
	const len = code.length;
	let i = 0;
	let regexAllowed = true;
	let afterDot = false;
	const templateBraceDepths: number[] = [];

	const push = (from: number, to: number, tokenClass: string) => {
		if (to > from) {
			tokens.push({
				from: baseOffset + from,
				to: baseOffset + to,
				tokenClass,
			});
		}
	};

	const scanTemplateSegment = (startOffset: number): number => {
		let p = startOffset;
		while (p < len) {
			if (code[p] === "\\" && p + 1 < len) {
				p += 2;
				continue;
			}
			if (code[p] === "`") {
				p++;
				push(startOffset, p, "pfpdf-tok-string");
				regexAllowed = false;
				return p;
			}
			if (code[p] === "$" && code[p + 1] === "{") {
				push(startOffset, p, "pfpdf-tok-string");
				templateBraceDepths.push(0);
				regexAllowed = true;
				return p + 2;
			}
			p++;
		}
		push(startOffset, p, "pfpdf-tok-string");
		return p;
	};

	while (i < len) {
		const ch = code[i];

		// Whitespace
		if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
			i++;
			continue;
		}

		// Single-line comment
		if (ch === "/" && code[i + 1] === "/") {
			const nl = code.indexOf("\n", i + 2);
			const end = nl === -1 ? len : nl;
			push(i, end, "pfpdf-tok-comment");
			i = end;
			continue;
		}

		// Multi-line comment
		if (ch === "/" && code[i + 1] === "*") {
			const close = code.indexOf("*/", i + 2);
			const end = close === -1 ? len : close + 2;
			push(i, end, "pfpdf-tok-comment");
			i = end;
			continue;
		}

		// Strings '...' and "..."
		if (ch === "'" || ch === '"') {
			const quote = ch;
			let p = i + 1;
			while (p < len) {
				if (code[p] === "\\" && p + 1 < len) {
					p += 2;
					continue;
				}
				if (code[p] === quote) {
					p++;
					break;
				}
				if (code[p] === "\n") break;
				p++;
			}
			push(i, p, "pfpdf-tok-string");
			i = p;
			regexAllowed = false;
			afterDot = false;
			continue;
		}

		// Template literal `...`
		if (ch === "`") {
			const start = i;
			i = scanTemplateSegment(start + 1);
			// Include the opening backtick in the first string token if emitted at start+1
			const last = tokens[tokens.length - 1];
			if (last && last.from === baseOffset + start + 1) {
				last.from = baseOffset + start;
			} else {
				// Empty prefix before ${
				tokens.push({
					from: baseOffset + start,
					to: baseOffset + start + 1,
					tokenClass: "pfpdf-tok-string",
				});
			}
			afterDot = false;
			continue;
		}

		// Resume template literal when closing interpolation '}'
		if (ch === "}" && templateBraceDepths.length > 0) {
			const top = templateBraceDepths[templateBraceDepths.length - 1];
			if (top === 0) {
				templateBraceDepths.pop();
				i = scanTemplateSegment(i + 1);
				afterDot = false;
				continue;
			}
			templateBraceDepths[templateBraceDepths.length - 1] = top - 1;
			i++;
			regexAllowed = false;
			afterDot = false;
			continue;
		}

		if (ch === "{" && templateBraceDepths.length > 0) {
			templateBraceDepths[templateBraceDepths.length - 1]++;
			i++;
			regexAllowed = true;
			afterDot = false;
			continue;
		}

		// Regex literal heuristic
		if (ch === "/" && regexAllowed) {
			let p = i + 1;
			let inClass = false;
			let closed = false;
			while (p < len && code[p] !== "\n" && code[p] !== "\r") {
				if (code[p] === "\\" && p + 1 < len) {
					p += 2;
					continue;
				}
				if (code[p] === "[") {
					inClass = true;
				} else if (code[p] === "]") {
					inClass = false;
				} else if (code[p] === "/" && !inClass) {
					p++;
					while (p < len && /[a-z]/i.test(code[p])) p++;
					closed = true;
					break;
				}
				p++;
			}
			if (closed) {
				push(i, p, "pfpdf-tok-string");
				i = p;
				regexAllowed = false;
				afterDot = false;
				continue;
			}
		}

		// Numbers
		if (isDigit(ch) || (ch === "." && isDigit(code[i + 1]))) {
			let p = i;
			if (ch === "0" && (code[p + 1] === "x" || code[p + 1] === "X")) {
				p += 2;
				while (p < len && /[0-9a-fA-F_]/.test(code[p])) p++;
			} else if (ch === "0" && (code[p + 1] === "b" || code[p + 1] === "B")) {
				p += 2;
				while (p < len && /[01_]/.test(code[p])) p++;
			} else if (ch === "0" && (code[p + 1] === "o" || code[p + 1] === "O")) {
				p += 2;
				while (p < len && /[0-7_]/.test(code[p])) p++;
			} else {
				while (p < len && (isDigit(code[p]) || code[p] === "_")) p++;
				if (code[p] === "." && isDigit(code[p + 1])) {
					p++;
					while (p < len && (isDigit(code[p]) || code[p] === "_")) p++;
				}
				if (code[p] === "e" || code[p] === "E") {
					p++;
					if (code[p] === "+" || code[p] === "-") p++;
					while (p < len && (isDigit(code[p]) || code[p] === "_")) p++;
				}
			}
			if (code[p] === "n") p++;
			push(i, p, "pfpdf-tok-number");
			i = p;
			regexAllowed = false;
			afterDot = false;
			continue;
		}

		// Identifiers & keywords
		if (isIdentStart(ch)) {
			let p = i + 1;
			while (p < len && isIdentChar(code[p])) p++;
			const word = code.slice(i, p);

			let nextNonSpace = p;
			while (
				nextNonSpace < len &&
				(code[nextNonSpace] === " " || code[nextNonSpace] === "\t")
			) {
				nextNonSpace++;
			}
			const isCall = code[nextNonSpace] === "(";

			if (!afterDot && JS_KEYWORDS.has(word)) {
				push(i, p, "pfpdf-tok-keyword");
				regexAllowed = REGEX_PRECEDING_KEYWORDS.has(word);
			} else if (isCall) {
				push(i, p, "pfpdf-tok-function");
				regexAllowed = false;
			} else if (afterDot) {
				push(i, p, "pfpdf-tok-property");
				regexAllowed = false;
			} else {
				regexAllowed = false;
			}

			i = p;
			afterDot = false;
			continue;
		}

		// Punctuation & operators
		afterDot = ch === ".";
		if ("([{:;,=!?&|^~+-*%<>".includes(ch)) {
			regexAllowed = true;
		} else if (")]}".includes(ch)) {
			regexAllowed = false;
		}
		i++;
	}

	return tokens;
}
