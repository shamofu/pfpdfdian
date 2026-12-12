import { describe, expect, it } from "vitest";
import { parseCommandString } from "../../src/pdf/cliOptions";

describe("parseCommandString", () => {
	it("parses a simple single command", () => {
		expect(parseCommandString("pfpdf")).toEqual({
			command: "pfpdf",
			baseArgs: [],
		});
	});

	it("parses command with package argument such as npx", () => {
		expect(parseCommandString("npx @pfnet-research/pfpdf@latest")).toEqual({
			command: "npx",
			baseArgs: ["@pfnet-research/pfpdf@latest"],
		});
	});

	it("parses quoted Windows path with spaces and trailing flags while preserving backslashes", () => {
		expect(
			parseCommandString('"C:\\Program Files\\pfpdf\\pfpdf.cmd" --host-fonts'),
		).toEqual({
			command: "C:\\Program Files\\pfpdf\\pfpdf.cmd",
			baseArgs: ["--host-fonts"],
		});
	});

	it("parses single quotes, escaped inner double quotes, and Japanese paths with spaces", () => {
		expect(
			parseCommandString(
				`'C:\\Users\\山田 太郎\\tools\\pfpdf.cmd' --title "Hello \\"世界\\"" --template "C:\\テンプレート 集\\pfn"`,
			),
		).toEqual({
			command: "C:\\Users\\山田 太郎\\tools\\pfpdf.cmd",
			baseArgs: [
				"--title",
				'Hello "世界"',
				"--template",
				"C:\\テンプレート 集\\pfn",
			],
		});
	});

	it("preserves trailing backslashes before closing quotes per Windows argv rules", () => {
		expect(
			parseCommandString('"C:\\Program Files\\my dir\\\\" --flag'),
		).toEqual({
			command: "C:\\Program Files\\my dir\\",
			baseArgs: ["--flag"],
		});
	});

	it("throws on empty or whitespace-only command strings", () => {
		expect(() => parseCommandString("")).toThrow();
		expect(() => parseCommandString("   \t  ")).toThrow();
	});

	it("throws on unclosed quotes", () => {
		expect(() => parseCommandString('"C:\\Program Files\\pfpdf.cmd')).toThrow();
		expect(() => parseCommandString("pfpdf --title 'unterminated")).toThrow();
	});
});
