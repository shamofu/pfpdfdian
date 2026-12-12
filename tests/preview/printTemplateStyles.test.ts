// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { inlineStylesFromHead } from "../../src/preview/templateStyles";
import { printTemplateStyles } from "../../src/preview/templatePrintStyles";

describe("physical print styles", () => {
	afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

	it("flattens print media and scopes document selectors within nested cascade groups", () => {
		const css = `@supports (display: grid) { @layer theme {
			@media print { html > body [title="the body text"], :is(:root, body) { color: green } }
			@media screen { body { color: red } }
		} }`;
		const result = printTemplateStyles(css, true);
		expect(result).toContain("@supports (display: grid)");
		expect(result).toContain("@layer theme");
		expect(result).toContain('[data-pfpdf-template-html] > [data-pfpdf-template-body] [title="the body text"]');
		expect(result).toContain(':is([data-pfpdf-template-html], [data-pfpdf-template-body])');
		expect(result).not.toMatch(/@media|color: red/);
		expect(printTemplateStyles(css, false)).toContain("html > body");
	});

	it("scopes document names without interpreting attribute values, comments or escaped identifiers", () => {
		const label = "body html :root ".repeat(1000);
		const selector = `[title='${label}'], .chapter\\ body, :is(html, BODY), :not(:root)`;
		const result = printTemplateStyles(`@scope (html) { ${selector} { color: blue } }`, true);
		expect(result).toContain("@scope ([data-pfpdf-template-html])");
		expect(result).toContain(`[title='${label}'], .chapter\\ body, :is([data-pfpdf-template-html], [data-pfpdf-template-body]), :not([data-pfpdf-template-html])`);
		expect(printTemplateStyles("body/* body */ > html {}", true)).toContain("[data-pfpdf-template-body]/* body */ > [data-pfpdf-template-html]");
	});

	it("preserves style media attributes and declaration order when collecting the template head", () => {
		const doc = new DOMParser().parseFromString(`<head>
			<style>p{line-height:1.1}</style><style media="print">p{line-height:1.3}</style>
			<style media="screen">p{line-height:1.6}</style><style type="text/plain">ignored</style>
			</head><body><style>unrelated</style></body>`, "text/html");
		const result = printTemplateStyles(inlineStylesFromHead(doc));
		expect(result).toMatch(/line-height:1.1[\s\S]*line-height:1.3/);
		expect(result).not.toMatch(/line-height:1.6|ignored|unrelated/);
	});

	it("matches conditional print CSS using a single empty, fixed-size viewport and reuses its result", () => {
		const append = document.body.appendChild.bind(document.body);
		const samples: string[] = [];
		const frames = vi.spyOn(document.body, "appendChild").mockImplementation(node => {
			append(node);
			if (node instanceof HTMLIFrameElement) {
				expect(node.hasAttribute("srcdoc") || node.hasAttribute("src")).toBe(false);
				node.contentWindow!.matchMedia = (query: string) => {
					samples.push(query);
					return { matches: query === "all and (min-width: 600px)" && parseFloat(node.style.width) >= 600 } as MediaQueryList;
				};
			}
			return node;
		});
		const css = `@media print and (min-width: 600px) { body { color: green } }
			@media screen and (min-width: 200px) { body { color: red } }`;
		const paper = { width: 700, height: 900 };
		expect(printTemplateStyles(css, true, paper)).toContain("color: green");
		expect(printTemplateStyles(css, true, paper)).not.toContain("color: red");
		expect(frames).toHaveBeenCalledTimes(1);
		expect(samples).toContain("all and (min-width: 600px)");
		expect(printTemplateStyles(css, true, { width: 500, height: 700 })).not.toContain("green");
		expect(document.querySelector("iframe")).toBeNull();
	});

	it("freezes viewport units while leaving URLs, strings and identifiers intact", () => {
		const css = `.page{width:calc(100vw - 10mm); height:90dvh; gap:1vmin;
		background:url("pic-100vw.png"); content:"10vh"; margin:var(--10vw,2vw)}`;
		const result = printTemplateStyles(css, true, { width: 800, height: 1200 });
		expect(result).toContain("calc(100 * var(--pfpdf-print-vw, 8px))");
		expect(result).toContain("calc(90 * var(--pfpdf-print-vh, 12px))");
		expect(result).toContain("min(var(--pfpdf-print-vw, 8px), var(--pfpdf-print-vh, 12px))");
		expect(result).toContain('url("pic-100vw.png")');
		expect(result).toContain('content:"10vh"');
		expect(result).toContain("var(--10vw,calc(2 * ");
	});

	it("signals unsupported print page margins before CSSOM can discard them", () => {
		const page = "@page :nth(3) { margin: 1in }";
		expect(printTemplateStyles("@media print {" + page + "}", true)).toContain("--pfpdf-unsupported-page-margins:1");
		expect(printTemplateStyles("@media screen {" + page + "}", true)).not.toContain("--pfpdf-unsupported-page-margins");
		vi.stubGlobal("CSS", { supports: () => false });
		expect(printTemplateStyles("@supports (unknown: x) {" + page + "}", true)).not.toContain("--pfpdf-unsupported-page-margins");
	});
});
