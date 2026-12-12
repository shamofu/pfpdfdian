import { describe, expect, it } from "vitest";
import { classifyPfpdfExit } from "../../src/pdf/pfpdfResult";

describe("classifyPfpdfExit", () => {
	it("classifies exit code 0 as success", () => {
		const result = classifyPfpdfExit(0, "");
		expect(result.toLowerCase()).toContain("success");
	});

	it("classifies exit code 2 as pfpdf MathJax/content validation error", () => {
		const generic = classifyPfpdfExit(2, "Invalid front matter");
		expect(generic).toMatch(/mathjax/i);
		expect(generic).toMatch(/content|validation/i);

		const mathErr = classifyPfpdfExit(2, "MathJax failed to render formula");
		expect(mathErr).toMatch(/mathjax/i);
		expect(mathErr).toContain("2");
	});

	it("classifies other non-zero exit codes as CLI failure", () => {
		const err = classifyPfpdfExit(1, "Unexpected renderer crash");
		expect(err).toMatch(/cli failure/i);
		expect(err).toContain("1");

		const notFound = classifyPfpdfExit(127, "pfpdf: command not found");
		expect(notFound).toMatch(/command not found/i);
	});

	it("classifies null exit code cleanly", () => {
		const result = classifyPfpdfExit(null, "");
		expect(result.toLowerCase()).toMatch(/terminated|exit code/);
	});
});
