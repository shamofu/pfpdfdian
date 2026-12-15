import { describe, expect, it } from "vitest";
import { PFPDF_TEMPLATE_PRESETS } from "../../src/core/frontmatterPresets";
import { resolvePageDimensions } from "../../src/preview/paperSize";
import { liveTemplateStyles } from "../../src/preview/templateStyles";
import { installedPreset } from "./templateFixture";

describe("templateStyles", () => {
	it("resolves all standard pfpdf page sizes, landscape mode, and custom CSS dimensions", () => {
		expect(resolvePageDimensions("A3")).toMatchObject({ width: "297mm", height: "420mm" });
		expect(resolvePageDimensions("A4")).toMatchObject({ width: "210mm", height: "297mm" });
		expect(resolvePageDimensions("A5")).toMatchObject({ width: "148mm", height: "210mm" });
		expect(resolvePageDimensions("JIS-B4")).toMatchObject({ width: "257mm", height: "364mm" });
		expect(resolvePageDimensions("JIS-B5")).toMatchObject({ width: "182mm", height: "257mm" });
		expect(resolvePageDimensions("ISO-B4")).toMatchObject({ width: "250mm", height: "353mm" });
		expect(resolvePageDimensions("ISO-B5")).toMatchObject({ width: "176mm", height: "250mm" });
		expect(resolvePageDimensions("Letter")).toMatchObject({ width: "8.5in", height: "11in" });
		expect(resolvePageDimensions("Legal")).toMatchObject({ width: "8.5in", height: "14in" });
		expect(resolvePageDimensions("A4 landscape")).toMatchObject({
			width: "297mm",
			height: "210mm",
		});
		expect(resolvePageDimensions("180mm 240mm")).toMatchObject({
			width: "180mm",
			height: "240mm",
			widthMm: 180,
			heightMm: 240,
		});
	});

	it("applies the installed styles for all 7 pfpdf presets and honors page_size", async () => {
		const rendered = new Set<string>();
		for (const preset of PFPDF_TEMPLATE_PRESETS) {
			const source = await installedPreset(preset);
			const css = liveTemplateStyles(source.css, "JIS-B5");
			expect(css).toContain("--pfpdf-page-width: 182mm;");
			expect(css).toContain("--pfpdf-page-height: 257mm;");
			expect(css).toContain("@page");
			rendered.add(css);
		}
		expect(rendered.size).toBe(7);
	});
});
