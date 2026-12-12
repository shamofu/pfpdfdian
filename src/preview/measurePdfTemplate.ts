import { randomUUID } from "node:crypto";
import { createHtmlElement } from "../core/dom";
import type { PreviewContentLayout } from "../core/previewZoom";
import { type measureTemplateLayout, measurementProbeCss, templateMeasurementScript } from "./templateMeasurement";
import type { PreviewTemplateSource, TemplateSelection } from "./templateSource";
import { inlineStylesFromHead } from "./templateStyles";
import { printTemplateStyles } from "./templatePrintStyles";
import { resolvePageDimensions } from "./paperSize";

interface MeasurementInput {
	html: string;
	css: string;
	page: { width: number; height: number };
	cover: boolean;
	slides: boolean;
	dir?: string;
	id: string;
}

interface MeasurementResult {
	id: string;
	layout?: PreviewContentLayout;
}

// Serialized into an opaque iframe along with the shared layout measurement.
function installMeasurement(input: MeasurementInput, measure: typeof measureTemplateLayout): void {
	let measured = false;
	function sample() {
		// Chromium may fire load before the iframe receives its viewport size.
		if (measured || !window.innerWidth) return;
		measured = true;
		window.removeEventListener("resize", sample);
		let layout: PreviewContentLayout | undefined;
		try {
			const parsed = new DOMParser().parseFromString(input.html, "text/html");
			for (const el of parsed.querySelectorAll("script,iframe,frame,object,embed,base,meta,link")) el.remove();
			const roots = [[parsed.documentElement, document.documentElement], [parsed.body, document.body]];
			for (const [src, dest] of roots) {
				for (const attr of Array.from(src.attributes)) {
					if (/^(?:class|id|style|lang|dir|data-.+)$/i.test(attr.name)) dest.setAttribute(attr.name, attr.value);
				}
			}
			if (input.dir) document.documentElement.dir = input.dir;
			document.body.classList.add(input.cover ? "pfpdf-has-cover" : "pfpdf-no-cover");
			if (input.slides) document.body.setAttribute("data-pfpdf-slides", "");
			if (!input.cover) parsed.querySelector('[data-pfpdf-slot="cover"]')?.remove();
			const templateStyle = document.querySelector("head > style[data-template]");
			if (!templateStyle) return;
			templateStyle.textContent = input.css;
			document.body.append(...Array.from(parsed.body.childNodes));
			layout = measure(document, input.page, input.cover, input.slides);
		} finally {
			parent.postMessage({ id: input.id, layout } satisfies MeasurementResult, "*");
		}
	}
	window.addEventListener("resize", sample);
	window.addEventListener("load", () => window.requestAnimationFrame(sample), { once: true });
}

/** Measure frozen build inputs in their own document, with no template scripts or network access. */
export async function measurePdfTemplate(owner: Document, source: PreviewTemplateSource,
	selection: TemplateSelection): Promise<PreviewContentLayout | undefined> {
	const win = owner.defaultView;
	if (!win) return;
	const dims = resolvePageDimensions(selection.pageSize);
	const page = { width: dims.widthMm * 96 / 25.4, height: dims.heightMm * 96 / 25.4 };
	let css: string;
	try {
		const template = new win.DOMParser().parseFromString(source.html, "text/html");
		css = printTemplateStyles(source.css + "\n" + inlineStylesFromHead(template), false, page);
	} catch {
		return undefined;
	}
	const id = randomUUID();
	const frame = createHtmlElement(owner, "iframe");
	frame.setAttribute("sandbox", "allow-scripts");
	frame.setAttribute("aria-hidden", "true");
	frame.tabIndex = -1;
	frame.className = "pfpdfdian-measure-frame";
	frame.style.width = page.width + "px";
	frame.style.height = page.height + "px";
	const input: MeasurementInput = { html: source.html, css, page,
		cover: selection.cover, slides: selection.slides, dir: selection.dir, id };
	// Parse inside the opaque frame. Even malformed template markup cannot enter
	// the host document or introduce an executable script into this document.
	const json = JSON.stringify(input).replace(/</g, "\\u003c");
	const script = templateMeasurementScript + "\n(" + installMeasurement.toString() + ")(" + json + ", measureTemplateLayout);";
	const csp = "default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-" + id + "'; form-action 'none'; base-uri 'none'";
	frame.srcdoc = '<!doctype html><meta http-equiv="Content-Security-Policy" content="' + csp +
		'"><style data-template></style><style>' + measurementProbeCss + '</style><body><script nonce="' + id + '">' + script + '</script>';
	return new Promise(resolve => {
		function finish(layout?: PreviewContentLayout) {
			win!.removeEventListener("message", receive);
			win!.clearTimeout(timeout);
			frame.remove();
			resolve(layout);
		}
		function receive(event: MessageEvent<MeasurementResult | null>) {
			if (event.origin === "null" && event.source === frame.contentWindow && event.data?.id === id) {
				finish(event.data.layout);
			}
		}
		const timeout = win.setTimeout(() => finish(), 2000);
		win.addEventListener("message", receive);
		owner.body.appendChild(frame);
	});
}
