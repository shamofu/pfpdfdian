import type { PreviewContentLayout } from "../core/previewZoom";

interface PageArea {
	top: number;
	right: number;
	bottom: number;
	left: number;
	textLeft: number;
	textRight: number;
}

export interface TemplatePageAreas {
	left: PageArea;
	right: PageArea;
	first: PageArea;
	separateCover: boolean;
	startsOnLeft: boolean;
}

export const measurementProbeCss = `
.pfpdfdian-measure-probe {
	position: fixed !important;
	visibility: hidden !important;
	pointer-events: none;
	inset: 0 auto auto 0;
	overflow: hidden;
	height: 0;
}
.pfpdfdian-measure-length { position: absolute; top: 0; left: 0; }
`;

/** The iframe serializes this function, so every runtime dependency is local. */
export function readTemplatePageAreas(
	doc: Document, page: { width: number; height: number }, hasCover: boolean, slides: boolean,
): TemplatePageAreas | undefined {
	const win = doc.defaultView;
	const slot = doc.querySelector<HTMLElement>('[data-pfpdf-slot="content"]');
	if (!win || !slot || !(page.width > 0 && page.height > 0)) return;
	if (win.getComputedStyle(doc.documentElement).getPropertyValue("--pfpdf-unsupported-page-margins").trim() === "1") return;
	const templateRoot = slot.closest<HTMLElement>("[data-pfpdf-template-html]");
	const body = templateRoot?.querySelector<HTMLElement>("[data-pfpdf-template-body]") ?? doc.body;
	const cover = hasCover ? body.querySelector<HTMLElement>('[data-pfpdf-slot="cover"]') : null;
	const namedPage = (el: HTMLElement | null) => {
		for (let node: HTMLElement | null = el; node; node = node.parentElement) {
			const name = win.getComputedStyle(node).getPropertyValue("page").trim();
			if (name && name !== "auto") return name;
		}
		return "";
	};
	const bodyName = namedPage(slot);
	const coverName = namedPage(cover);
	const separateCover = Boolean(cover && (slides || coverName !== bodyName || /^(page|always|left|right)$/.test(win.getComputedStyle(cover).breakAfter)));
	const startsOnLeft = win.getComputedStyle(body).direction === "rtl";
	const pageRules: CSSPageRule[] = [];
	function collect(rules: CSSRuleList) {
		for (const rule of Array.from(rules)) {
			if (rule instanceof win!.CSSPageRule) pageRules.push(rule);
			else if (rule instanceof win!.CSSImportRule) {
				const imported = rule.styleSheet;
				if (imported) collect(imported.cssRules);
			} else if (rule instanceof win!.CSSGroupingRule) {
				if (rule instanceof win!.CSSMediaRule) {
					const media = rule.conditionText;
					if (!/\bprint\b/i.test(media) && !win!.matchMedia?.(media).matches) continue;
				}
				collect(rule.cssRules);
			}
		}
	}
	try {
		for (const sheet of Array.from(doc.styleSheets)) collect(sheet.cssRules);
	} catch { return; }
	if (!pageRules.length) return;
	for (const rule of pageRules) {
		if (!Array.from(rule.style).some(key => key.startsWith("margin"))) continue;
		for (const selector of rule.selectorText.split(",")) {
			const name = /^\s*([\w-]+)/.exec(selector)?.[1];
			if (name && name !== bodyName && name !== coverName && !selector.includes(":first")) return;
		}
	}

	// These probes run inside the sandboxed iframe, which provides the native DOM factories.
	// Resolve percentages, physical lengths, calc() and variables using the browser.
	// Read the real slot's max-width and padding at a fixed paper width, outside
	// the zoomed multicolumn flow, without cloning document content or scripts.
	const probe = doc.createElement("div");
	probe.className = "pfpdfdian-measure-probe";
	const length = doc.createElement("div");
	length.className = "pfpdfdian-measure-length";
	doc.body.appendChild(probe);
	probe.appendChild(length);
	function sample(target: HTMLElement) {
		if (!templateRoot) return target;
		const ancestors: HTMLElement[] = [];
		for (let el: HTMLElement | null = target; el && el !== doc.body; el = el.parentElement) {
			ancestors.unshift(el);
			if (el === templateRoot) break;
		}
		let parent: HTMLElement = probe;
		for (const element of ancestors) {
			const clone = element.cloneNode(false) as HTMLElement;
			parent.appendChild(clone);
			parent = clone;
		}
		return parent;
	}
	const sampledSlot = sample(slot);
	const sampledCover = cover && sample(cover);
	const slide = slides ? doc.createElement("section") : null;
	if (slide) {
		slide.setAttribute("data-pfpdf-slide", "content");
		sampledSlot.appendChild(slide);
	}
	const sampledRoot = probe.querySelector<HTMLElement>("[data-pfpdf-template-html]");
	sampledRoot?.appendChild(length);
	const documentWidth = doc.documentElement.style.width;
	const printVw = doc.documentElement.style.getPropertyValue("--pfpdf-print-vw");
	const printVh = doc.documentElement.style.getPropertyValue("--pfpdf-print-vh");
	const dimensions = ["top", "right", "bottom", "left"] as const;
	function area(side: string, first: boolean): PageArea | undefined {
		const name = first && cover ? coverName : bodyName;
		const values: Record<string, string> = {};
		const priority: Record<string, number> = {};
		for (const rule of pageRules) {
			for (const selector of rule.selectorText.split(",")) {
				const match = /^\s*([\w-]*)((?::(?:first|left|right))*)\s*$/.exec(selector);
				if (!match || (match[1] && match[1] !== name)) continue;
				const states = match[2].split(":").filter(Boolean);
				if (states.some(s => s !== side && !(s === "first" && first))) continue;
				const weight = (match[1] ? 100 : 0) + (states.includes("first") ? 10 : 0) + (states.includes(side) ? 1 : 0);
				for (const prop of dimensions) {
					const key = "margin-" + prop;
					const value = rule.style.getPropertyValue(key);
					const rank = weight + (rule.style.getPropertyPriority(key) === "important" ? 1000 : 0);
					if (value && rank >= (priority[prop] ?? -1)) {
						priority[prop] = rank;
						values[prop] = value;
					}
				}
			}
		}
		if (!slides && dimensions.some(prop => values[prop] === undefined)) return;
		const result: PageArea = { left: 0, right: 0, top: 0, bottom: 0, textLeft: 0, textRight: 0 };
		for (const prop of dimensions) {
			probe.style.width = (prop === "top" || prop === "bottom" ? page.height : page.width) + "px";
			length.style.removeProperty("left");
			length.style.left = values[prop] || "0";
			if (!length.style.left || length.style.left === "auto") return;
			result[prop] = parseFloat(win!.getComputedStyle(length).left);
			if (!Number.isFinite(result[prop])) return;
		}
		const usable = page.width - result.left - result.right;
		if (!(usable > 0 && page.height > result.top + result.bottom)) return;
		probe.style.width = usable + "px";
		probe.style.setProperty("--pfpdf-print-vw", usable / 100 + "px");
		probe.style.setProperty("--pfpdf-print-vh", (page.height - result.top - result.bottom) / 100 + "px");
		if (!templateRoot) {
			doc.documentElement.style.width = usable + "px";
			doc.documentElement.style.setProperty("--pfpdf-print-vw", usable / 100 + "px");
			doc.documentElement.style.setProperty("--pfpdf-print-vh", (page.height - result.top - result.bottom) / 100 + "px");
		}
		const target = first && separateCover && sampledCover ? sampledCover : slide ?? sampledSlot;
		const origin = templateRoot ? probe : doc.documentElement;
		const bounds = target.getBoundingClientRect();
		const style = win!.getComputedStyle(target);
		const isInline = style.display === "inline";
		const start = isInline ? 0 : bounds.left - origin.getBoundingClientRect().left;
		const end = isInline ? usable : start + bounds.width;
		result.textLeft = result.left + start + (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.borderLeftWidth) || 0);
		result.textRight = result.left + end - (parseFloat(style.paddingRight) || 0) - (parseFloat(style.borderRightWidth) || 0);
		if (slide && target === slide) {
			result.left = result.textLeft;
			result.right = page.width - result.textRight;
			result.top += parseFloat(style.paddingTop) || 0;
			result.bottom += parseFloat(style.paddingBottom) || 0;
		}
		if (result.textLeft < 0 || result.textRight > page.width + 1 || result.textRight <= result.textLeft) return;
		return result;
	}
	try {
		const left = area("left", false);
		const right = area("right", false);
		const first = area(startsOnLeft ? "left" : "right", true);
		if (left && right && first) return { left, right, first, separateCover, startsOnLeft };
	} finally {
		slide?.remove();
		probe.remove();
		if (!templateRoot) {
			doc.documentElement.style.width = documentWidth;
			doc.documentElement.style.setProperty("--pfpdf-print-vw", printVw);
			doc.documentElement.style.setProperty("--pfpdf-print-vh", printVh);
		}
	}
	return undefined;
}

export function measureTemplateLayout(
	doc: Document, page: { width: number; height: number }, hasCover: boolean, slides: boolean,
): PreviewContentLayout | undefined {
	return normalizeTemplateAreas(readTemplatePageAreas(doc, page, hasCover, slides), page);
}

function normalizeTemplateAreas(areas: TemplatePageAreas | undefined, page: { width: number; height: number }): PreviewContentLayout | undefined {
	if (!areas) return;
	const normalize = (area: PageArea) => ({ left: area.textLeft / page.width, right: area.textRight / page.width });
	return {
		body: normalize(areas.startsOnLeft ? areas.left : areas.right),
		alternateBody: normalize(areas.startsOnLeft ? areas.right : areas.left),
		first: normalize(areas.first),
		pageWidth: page.width, pageHeight: page.height,
	};
}

// Isolated iframes cannot import modules. Emit the very same geometry functions
// used by the host, bound by name rather than relying on bundler-assigned names.
export const templateMeasurementScript = `
const readTemplatePageAreas = ${readTemplatePageAreas.toString()};
const normalizeTemplateAreas = ${normalizeTemplateAreas.toString()};
function measureTemplateLayout(doc, page, hasCover, slides) {
  return normalizeTemplateAreas(readTemplatePageAreas(doc, page, hasCover, slides), page);
}`;
