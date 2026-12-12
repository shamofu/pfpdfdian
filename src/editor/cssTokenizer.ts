import { isDigit, type HighlightToken } from "./embeddedTokenizer";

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
