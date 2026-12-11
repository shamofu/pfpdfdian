import postcss from "postcss";

const supportedSelector = /^\s*[\w-]*(?::(?:first|left|right))*\s*$/;

/** CSSOM can discard page selectors supported by Vivliostyle, including :nth(). */
export function hasUnsupportedPageMargins(css: string): boolean {
	let unsupported = false;
	try {
		postcss.parse(css).walkAtRules(/^page$/i, rule => {
			if (rule.params.split(",").every(selector => supportedSelector.test(selector))) return;
			if (!rule.nodes?.some(node => node.type === "decl" && /^(?:margin(?:-|$)|size$)/i.test(node.prop))) return;
			for (let parent = rule.parent; parent?.type === "atrule" || parent?.type === "rule"; parent = parent.parent) {
				if (parent.type === "atrule" && parent.name === "media" && /^screen$/i.test(parent.params.trim())) return;
			}
			unsupported = true;
			return false;
		});
	} catch { return true; }
	return unsupported;
}
