import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { buildPfpdfCliArgs, getBrowserPathSources, validatePdfBuildSettings } from "../../src/pdf/pfpdfArgs";

describe("getBrowserPathSources", () => {
	it("finds the setting supplying a browser before the configured CLI is installed", () => {
		const override = '--browser-path "/installed browser/chrome"';
		expect(getBrowserPathSources("pfpdf --title \"--browser-path\"", "--no-logo")).toEqual([]);
		expect(getBrowserPathSources('node "/folder/pfpdf cli.js" ' + override, "")).toEqual(["pfpdf command"]);
		expect(getBrowserPathSources("pfpdf", override)).toEqual(["Extra CLI arguments"]);
		expect(getBrowserPathSources("pfpdf " + override, override)).toEqual(["pfpdf command", "Extra CLI arguments"]);
	});

	it("identifies which setting contains an incomplete or invalid browser flag", () => {
		expect(() => getBrowserPathSources("pfpdf --browser-path", "")).toThrow(/pfpdf command/);
		expect(() => getBrowserPathSources("pfpdf", "--browser-path=/browser")).toThrow(/Extra CLI arguments/);
		expect(() => getBrowserPathSources("pfpdf", "--browser-path /a --browser-path /b")).toThrow(/only once in Extra CLI arguments/);
	});
});

describe("buildPfpdfCliArgs", () => {
	it("streams renderer progress for preview builds and respects either source of CLI options", () => {
		const req = { inputPath: "note.md", outputPath: "note.pdf", browserPath: process.execPath, showProgress: true };
		expect(buildPfpdfCliArgs(req).slice(-2)).toEqual(["--log-level", "info"]);
		for (const [commandArgs, extraArgs] of [[["--log-level", "warn"], []], [[], ["--log-level", "debug"]]]) {
			const args = buildPfpdfCliArgs({ ...req, extraArgs }, commandArgs);
			expect(args.filter(arg => arg === "--log-level")).toHaveLength(1);
			expect(args).not.toContain("info");
		}
		expect(buildPfpdfCliArgs({ ...req, extraArgs: ["--title", "--log-level"] }))
			.toContain("info");
		expect(buildPfpdfCliArgs({ ...req, showProgress: false })).not.toContain("--log-level");
	});

	it("directs users to discovery when no browser is set and rechecks a saved path on each build", async () => {
		const req = { inputPath: "note.md", outputPath: "note.pdf" };
		expect(() => buildPfpdfCliArgs(req)).toThrow(/Settings → pfpdfdian → Chromium executable path.*Find installed browsers…/);
		await expect(validatePdfBuildSettings("missing-pfpdf", "", "")).rejects.toThrow(/Find installed browsers…/);
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pfpdf-selected-browser-"));
		const browserPath = path.join(dir, "browser.exe");
		try {
			fs.writeFileSync(browserPath, "", { mode: 0o755 });
			expect(buildPfpdfCliArgs({ ...req, browserPath })).toContain(browserPath);
			fs.unlinkSync(browserPath);
			expect(() => buildPfpdfCliArgs({ ...req, browserPath })).toThrow(/Find installed browsers…/);
			expect(() => buildPfpdfCliArgs({ ...req, extraArgs: ["--browser-path", browserPath] })).toThrow(/Update --browser-path in Extra CLI arguments/);
		} finally {
			fs.rmSync(dir, { recursive: true });
		}
	});

	it("always supplies the installed browser alongside the input and output", () => {
		const args = buildPfpdfCliArgs({
			inputPath: "C:\\Vault\\notes\\doc.md",
			outputPath: "C:\\Temp\\doc.pdf",
			browserPath: process.execPath,
		});

		expect(args).toEqual([
			"--input",
			"C:\\Vault\\notes\\doc.md",
			"--output",
			"C:\\Temp\\doc.pdf",
			"--browser-path",
			process.execPath,
		]);
	});

	it("includes --template, --host-fonts, and tokenized extraArgs without mangling Japanese/space paths", () => {
		const inputPath = "C:\\Users\\山田 太郎\\研究 ノート\\第1章 概要.md";
		const outputPath = "C:\\Users\\山田 太郎\\出力 PDF\\第1章 概要.pdf";
		const templatePath = "C:\\Users\\山田 太郎\\カスタム テンプレート\\学術";

		const args = buildPfpdfCliArgs({
			inputPath,
			outputPath,
			template: templatePath,
			browserPath: process.execPath,
			hostFonts: true,
			extraArgs: '--log-level debug --title "日本語 タイトル" --no-logo',
		});

		expect(args).toEqual([
			"--input",
			inputPath,
			"--output",
			outputPath,
			"--browser-path",
			process.execPath,
			"--template",
			templatePath,
			"--host-fonts",
			"--log-level",
			"debug",
			"--title",
			"日本語 タイトル",
			"--no-logo",
		]);
	});

	it("accepts extraArgs as a string array and omits optional flags when unset", () => {
		const args = buildPfpdfCliArgs({
			inputPath: "/vault/paper/01_intro.md",
			outputPath: "/tmp/out.pdf",
			template: "   ",
			hostFonts: false,
			extraArgs: ["--toc", "--browser-path", process.execPath, "--render-timeout-ms", "60000"],
		});

		expect(args).toEqual([
			"--input",
			"/vault/paper/01_intro.md",
			"--output",
			"/tmp/out.pdf",
			"--browser-path",
			process.execPath,
			"--toc",
			"--render-timeout-ms",
			"60000",
		]);
	});
});
