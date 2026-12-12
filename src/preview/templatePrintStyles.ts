import postcss from "postcss";
import parseValue from "postcss-value-parser";
import { createHtmlElement } from "../core/dom";
import { hasUnsupportedPageMargins } from "./templateMarginSupport";

interface PrintPageSize { width: number; height: number }

function scopeTemplateSelector(selector: string): string {
	const documentName = /(?:html|body|:root)(?=$|[\s.#:>+~,)[\]]|\/\*)/iy;
	const escape = /\\(?:[\da-f]{1,6}(?:\r\n|[\t\n\f\r ])?|[\s\S])?/iy;
	let quote = "";
	let inAttribute = false;
	let canStartName = true;
	let result = "";
	let copied = 0;
	for (let i = 0; i < selector.length;) {
		const char = selector[i];
		if (char === "\\") {
			escape.lastIndex = i;
			escape.test(selector);
			i = escape.lastIndex;
			canStartName = false;
			continue;
		}
		if (quote) {
			if (char === quote) quote = "";
		} else if (selector.startsWith("/*", i)) {
			const end = selector.indexOf("*/", i + 2);
			i = end < 0 ? selector.length : end + 2;
			continue;
		} else if (char === '"' || char === "'") {
			quote = char;
		} else if (char === "[") {
			inAttribute = true;
		} else if (char === "]") {
			inAttribute = false;
		} else if (!inAttribute && canStartName) {
			documentName.lastIndex = i;
			const match = documentName.exec(selector);
			if (match) {
				const attr = match[0].toLowerCase() === "body" ? "body" : "html";
				result += selector.slice(copied, i) + "[data-pfpdf-template-" + attr + "]";
				i = documentName.lastIndex;
				copied = i;
				canStartName = false;
				continue;
			}
		}
		canStartName = !quote && !inAttribute && /[\s>+~,(]/.test(char);
		i++;
	}
	return result + selector.slice(copied);
}

function printViewportLengths(value: string, page: PrintPageSize): string {
	const pattern = /(?<![\w.#\\-])([+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?)(?:[dsl]?v)(min|max|w|h)\b/gi;
	if (!pattern.test(value)) return value;
	const w = `var(--pfpdf-print-vw, ${page.width / 100}px)`;
	const h = `var(--pfpdf-print-vh, ${page.height / 100}px)`;
	const parsed = parseValue(value);
	parsed.walk(node => {
		if (node.type === "function" && /^(?:url|src)$/i.test(node.value)) return false;
		if (node.type === "word") node.value = node.value.replace(pattern, (_m, n: string, axis: string) => {
			const unit = axis.toLowerCase();
			const length = unit === "w" ? w : unit === "h" ? h : `${unit}(${w}, ${h})`;
			return `calc(${n} * ${length})`;
		});
		return undefined;
	});
	return parsed.toString();
}

const defaultPrintPage = { width: 210 * 96 / 25.4, height: 297 * 96 / 25.4 };
const lastPrintStyles = new Map<boolean, { css: string; width: number; height: number; result: string }>();

/** Evaluate print media against the physical sheet, independent of the Live pane and zoom. */
export function printTemplateStyles(css: string, scopeForLive = false, page: PrintPageSize = defaultPrintPage): string {
	const cached = lastPrintStyles.get(scopeForLive);
	if (cached?.css === css && cached.width === page.width && cached.height === page.height) return cached.result;
	let root;
	try {
		root = postcss.parse(css, { from: undefined });
	} catch {
		// A browser ignores malformed rules while preserving subsequent valid template CSS.
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(css);
		root = postcss.parse(Array.from(sheet.cssRules, rule => rule.cssText).join("\n"), { from: undefined });
	}

	let frame: HTMLIFrameElement | undefined;
	function matchesPrint(query: string): boolean {
		const text = query.trim();
		if (/^(?:(?:only\s+)?(?:all|print)|not\s+screen)$/i.test(text)) return true;
		if (/^(?:(?:only\s+)?screen|not\s+(?:print|all))$/i.test(text)) return false;
		if (!frame) {
			// The empty initial about:blank document never receives template markup, scripts or styles.
			frame = createHtmlElement(document, "iframe");
			frame.setAttribute("aria-hidden", "true");
			frame.tabIndex = -1;
			frame.className = "pfpdfdian-media-frame";
			frame.style.setProperty("width", page.width + "px", "important");
			frame.style.setProperty("height", page.height + "px", "important");
			document.body.appendChild(frame);
			frame.getBoundingClientRect();
		}
		const simulated = text.replace(/^((?:(?:not|only)\s+)?)(print|screen)\b/i,
			(_match, prefix: string, type: string) => prefix + (type.toLowerCase() === "print" ? "all" : "pfpdf-non-print"));
		return frame.contentWindow?.matchMedia?.(simulated).matches ?? false;
	}
	try {
		// Walk inside grouping rules such as @supports and @layer; keep their own conditions and order.
		if (typeof CSS !== "undefined" && typeof CSS.supports === "function") {
			root.walkAtRules(/^supports$/i, rule => {
				if (!CSS.supports(rule.params)) rule.remove();
			});
		}
		const mediaRules: import("postcss").AtRule[] = [];
		root.walkAtRules(/^media$/i, rule => { mediaRules.push(rule); });
		for (const rule of mediaRules.reverse()) {
			if (!postcss.list.comma(rule.params).some(matchesPrint) || !rule.nodes) rule.remove();
			else rule.replaceWith(...rule.nodes);
		}
	} finally {
		frame?.remove();
	}
	const unknownMargins = hasUnsupportedPageMargins(root.toString());
	if (scopeForLive) {
		root.walkRules(rule => { rule.selector = scopeTemplateSelector(rule.raws.selector?.raw ?? rule.selector); });
		root.walkAtRules(/^scope$/i, rule => { rule.params = scopeTemplateSelector(rule.raws.params?.raw ?? rule.params); });
	}
	root.walkDecls(decl => { decl.value = printViewportLengths(decl.value, page); });
	const result = root.toString() + (unknownMargins ? "\n:root{--pfpdf-unsupported-page-margins:1}" : "");
	lastPrintStyles.set(scopeForLive, { css, width: page.width, height: page.height, result });
	return result;
}
