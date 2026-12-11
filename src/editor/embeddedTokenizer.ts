export interface HighlightToken {
	from: number;
	to: number;
	tokenClass: string;
}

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

const CSS_NAMED_COLORS = new Set([
	"black",
	"white",
	"red",
	"green",
	"blue",
	"yellow",
	"cyan",
	"magenta",
	"gray",
	"grey",
	"orange",
	"purple",
	"pink",
	"brown",
	"navy",
	"teal",
	"olive",
	"maroon",
	"silver",
	"aqua",
	"fuchsia",
	"lime",
	"transparent",
	"currentcolor",
]);

function isIdentStart(ch: string | undefined): boolean {
	if (!ch) return false;
	return /[A-Za-z_$]/.test(ch);
}

function isIdentChar(ch: string | undefined): boolean {
	if (!ch) return false;
	return /[A-Za-z0-9_$]/.test(ch);
}

function isDigit(ch: string | undefined): boolean {
	if (!ch) return false;
	const code = ch.charCodeAt(0);
	return code >= 48 && code <= 57;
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

const CSS_NESTED_RULE_ATRULES = new Set([
	"@media",
	"@supports",
	"@layer",
	"@container",
	"@document",
	"@keyframes",
	"@-webkit-keyframes",
]);

export function tokenizeCss(
	code: string,
	baseOffset: number,
): HighlightToken[] {
	const tokens: HighlightToken[] = [];
	const len = code.length;
	let i = 0;

	// Track stack of `{` block modes: "rules" (contains selectors) vs "decls" (contains prop: value)
	const blockStack: Array<"rules" | "decls"> = [];
	let pendingBlockKind: "rules" | "decls" = "decls";
	let inValue = false;
	let parenDepth = 0;

	const currentMode = (): "rules" | "decls" =>
		blockStack.length === 0 ? "rules" : blockStack[blockStack.length - 1];

	const push = (from: number, to: number, tokenClass: string) => {
		if (to > from) {
			tokens.push({
				from: baseOffset + from,
				to: baseOffset + to,
				tokenClass,
			});
		}
	};

	while (i < len) {
		const ch = code[i];

		// Whitespace
		if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
			i++;
			continue;
		}

		// Comments /* ... */
		if (ch === "/" && code[i + 1] === "*") {
			const close = code.indexOf("*/", i + 2);
			const end = close === -1 ? len : close + 2;
			push(i, end, "pfpdf-tok-comment");
			i = end;
			continue;
		}

		// Strings "..." or '...'
		if (ch === '"' || ch === "'") {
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
			continue;
		}

		// Structural braces and delimiters
		if (ch === "{") {
			blockStack.push(pendingBlockKind);
			pendingBlockKind = "decls";
			inValue = false;
			i++;
			continue;
		}
		if (ch === "}") {
			blockStack.pop();
			inValue = false;
			pendingBlockKind = "decls";
			i++;
			continue;
		}
		if (ch === ";") {
			inValue = false;
			pendingBlockKind = "decls";
			i++;
			continue;
		}
		if (ch === "(") {
			parenDepth++;
			i++;
			continue;
		}
		if (ch === ")") {
			if (parenDepth > 0) parenDepth--;
			i++;
			continue;
		}

		// At-rules (@media, @page, @bottom-center, @import, ...)
		if (ch === "@") {
			let p = i + 1;
			while (p < len && /[A-Za-z0-9_-]/.test(code[p])) p++;
			const atName = code.slice(i, p).toLowerCase();
			push(i, p, "pfpdf-tok-atrule");
			if (CSS_NESTED_RULE_ATRULES.has(atName)) {
				pendingBlockKind = "rules";
			} else {
				pendingBlockKind = "decls";
			}
			i = p;
			continue;
		}

		const mode = currentMode();

		// Declaration block: property vs value
		if (mode === "decls") {
			if (!inValue) {
				if (ch === ":") {
					inValue = true;
					i++;
					continue;
				}
				if (/[A-Za-z_-]/.test(ch)) {
					let p = i + 1;
					while (p < len && /[A-Za-z0-9_-]/.test(code[p])) p++;
					push(i, p, "pfpdf-tok-property");
					i = p;
					continue;
				}
				i++;
				continue;
			}

			// Inside declaration value
			// Hex color #fff / #1e40af
			if (ch === "#") {
				let p = i + 1;
				while (p < len && /[0-9a-fA-F]/.test(code[p])) p++;
				if (p > i + 1) {
					push(i, p, "pfpdf-tok-color");
					i = p;
					continue;
				}
			}

			// !important
			if (ch === "!") {
				let p = i + 1;
				while (p < len && /[A-Za-z-]/.test(code[p])) p++;
				if (p > i + 1) {
					push(i, p, "pfpdf-tok-keyword");
					i = p;
					continue;
				}
			}

			// Numeric literal with optional CSS unit (e.g. 12mm, 1.5rem, -4px, 100%)
			if (
				isDigit(ch) ||
				(ch === "." && isDigit(code[i + 1])) ||
				((ch === "-" || ch === "+") &&
					(isDigit(code[i + 1]) ||
						(code[i + 1] === "." && isDigit(code[i + 2]))))
			) {
				let p = i;
				if (code[p] === "-" || code[p] === "+") p++;
				while (p < len && isDigit(code[p])) p++;
				if (code[p] === "." && isDigit(code[p + 1])) {
					p++;
					while (p < len && isDigit(code[p])) p++;
				}
				// Optional CSS unit or %
				if (code[p] === "%") {
					p++;
				} else if (/[A-Za-z]/.test(code[p] ?? "")) {
					while (p < len && /[A-Za-z0-9-]/.test(code[p])) p++;
				}
				push(i, p, "pfpdf-tok-number");
				i = p;
				continue;
			}

			// Identifiers, functions, CSS variables, named colors
			if (/[A-Za-z_-]/.test(ch)) {
				let p = i + 1;
				while (p < len && /[A-Za-z0-9_-]/.test(code[p])) p++;
				const word = code.slice(i, p);
				if (code[p] === "(") {
					push(i, p, "pfpdf-tok-function");
				} else if (word.startsWith("--")) {
					push(i, p, "pfpdf-tok-property");
				} else if (CSS_NAMED_COLORS.has(word.toLowerCase())) {
					push(i, p, "pfpdf-tok-color");
				} else {
					push(i, p, "pfpdf-tok-keyword");
				}
				i = p;
				continue;
			}

			i++;
			continue;
		}

		// Rule / selector mode (outside declaration block)
		// Inside media query parentheses `(max-width: 600px)`
		if (parenDepth > 0) {
			if (
				isDigit(ch) ||
				(ch === "." && isDigit(code[i + 1]))
			) {
				let p = i;
				while (p < len && isDigit(code[p])) p++;
				if (code[p] === "." && isDigit(code[p + 1])) {
					p++;
					while (p < len && isDigit(code[p])) p++;
				}
				if (code[p] === "%") p++;
				else while (p < len && /[A-Za-z]/.test(code[p])) p++;
				push(i, p, "pfpdf-tok-number");
				i = p;
				continue;
			}
			if (/[A-Za-z_-]/.test(ch)) {
				let p = i + 1;
				while (p < len && /[A-Za-z0-9_-]/.test(code[p])) p++;
				let look = p;
				while (look < len && (code[look] === " " || code[look] === "\t")) look++;
				push(i, p, code[look] === ":" ? "pfpdf-tok-property" : "pfpdf-tok-keyword");
				i = p;
				continue;
			}
			i++;
			continue;
		}

		// Selectors: `.card`, `#hero`, `div`, `:hover`, `::before`
		if (ch === "." || ch === "#" || ch === ":") {
			let p = i + 1;
			if (ch === ":" && code[p] === ":") p++;
			while (p < len && /[A-Za-z0-9_-]/.test(code[p])) p++;
			if (p > i + 1 || (ch === ":" && p > i + 2)) {
				push(i, p, "pfpdf-tok-selector");
				i = p;
				continue;
			}
			i++;
			continue;
		}

		if (/[A-Za-z_-]/.test(ch)) {
			let p = i + 1;
			while (p < len && /[A-Za-z0-9_-]/.test(code[p])) p++;
			const word = code.slice(i, p);
			// Media query keywords when an @media/@supports rule is pending its `{`
			if (
				pendingBlockKind === "rules" &&
				/^(?:print|screen|all|and|not|only|or)$/i.test(word)
			) {
				push(i, p, "pfpdf-tok-keyword");
			} else {
				push(i, p, "pfpdf-tok-selector");
			}
			i = p;
			continue;
		}

		i++;
	}

	return tokens;
}
