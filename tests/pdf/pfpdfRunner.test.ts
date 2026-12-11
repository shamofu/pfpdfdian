import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	PfpdfRunner,
	buildPfpdfCliArgs,
	classifyPfpdfExit,
	getBrowserPathSources,
	parseCommandString,
	resolvePdfOutputPath,
	validatePdfBuildSettings,
} from "../../src/pdf/pfpdfRunner";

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

describe("resolvePdfOutputPath", () => {
	const tempDir = path.join(os.tmpdir(), "pfpdfdian-test-tmp");

	it("resolves deterministic temp paths under <tempDir>/pfpdfdian/<hash>.pdf", () => {
		const inputPath = path.join("C:", "Vault", "日本語 フォルダ", "note 1.md");
		const out1 = resolvePdfOutputPath({
			inputPath,
			scope: "file",
			mode: "temp",
			tempDir,
		});
		const out2 = resolvePdfOutputPath({
			inputPath,
			scope: "file",
			mode: "temp",
			tempDir,
		});
		const outFolder = resolvePdfOutputPath({
			inputPath,
			scope: "folder",
			mode: "temp",
			tempDir,
		});

		expect(out1).toBe(out2);
		expect(path.dirname(out1)).toBe(path.join(tempDir, "pfpdfdian"));
		expect(path.extname(out1)).toBe(".pdf");
		expect(outFolder).not.toBe(out1);
	});

	it("resolves alongside path for single file scope (preserving spaces, dots, and Japanese)", () => {
		const inputPath = path.join(
			"C:",
			"Vault",
			"論文 2026",
			"v1.2.最終 レポート.md",
		);
		const out = resolvePdfOutputPath({
			inputPath,
			scope: "file",
			mode: "alongside",
			tempDir,
		});

		expect(out).toBe(
			path.join("C:", "Vault", "論文 2026", "v1.2.最終 レポート.pdf"),
		);
	});

	it("resolves alongside path for folder scope as <dir>/<folderName>.pdf", () => {
		const folderPath = path.join("C:", "Vault", "プロジェクト 資料");
		const out = resolvePdfOutputPath({
			inputPath: folderPath,
			scope: "folder",
			mode: "alongside",
			tempDir,
		});

		expect(out).toBe(path.join(folderPath, "プロジェクト 資料.pdf"));

		const outTrailing = resolvePdfOutputPath({
			inputPath: `${folderPath}${path.sep}`,
			scope: "folder",
			mode: "alongside",
			tempDir,
		});
		expect(outTrailing).toBe(path.join(folderPath, "プロジェクト 資料.pdf"));
	});

	it("resolves custom output directory for both file and folder scopes", () => {
		const customOutputDir = path.join("C:", "Exports", "PDF 出力");

		const fileOut = resolvePdfOutputPath({
			inputPath: path.join("C:", "Vault", "notes", "仕様書.md"),
			scope: "file",
			mode: "custom",
			customOutputDir,
			tempDir,
		});
		expect(fileOut).toBe(path.join(customOutputDir, "仕様書.pdf"));

		const folderOut = resolvePdfOutputPath({
			inputPath: path.join("C:", "Vault", "書籍 プロジェクト"),
			scope: "folder",
			mode: "custom",
			customOutputDir,
			tempDir,
		});
		expect(folderOut).toBe(path.join(customOutputDir, "書籍 プロジェクト.pdf"));
	});
});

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

describe("PfpdfRunner", () => {
	const tempDirs: string[] = [];

	function testBuild() {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pfpdf-runner-build-"));
		tempDirs.push(dir);
		return { inputPath: path.join(dir, "input.md"), outputPath: path.join(dir, "output.pdf"),
			cwd: dir, browserPath: process.execPath };
	}

	function localScript(source: string): string {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pfpdf-local-script-"));
		tempDirs.push(dir);
		const script = path.join(dir, "pfpdf wrapper.cjs");
		fs.writeFileSync(script, source);
		return '"' + process.execPath + '" "' + script + '"';
	}

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("requires one existing browser and leaves the output directory untouched on setup errors", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pfpdf-browser-settings-"));
		tempDirs.push(dir);
		const request = {
			command: localScript("process.exit(42);"),
			inputPath: path.join(dir, "note.md"),
			outputPath: path.join(dir, "out", "note.pdf"),
		};
		for (const options of [
			{}, { browserPath: dir }, { browserPath: path.join(dir, "missing") },
			{ browserPath: "relative-browser" }, { extraArgs: "--browser-path" },
			{ extraArgs: ["--title", "--browser-path", process.execPath] },
			{ browserPath: process.execPath, extraArgs: ["--browser-path", process.execPath] },
		]) {
			const result = await new PfpdfRunner().build({ ...request, ...options });
			expect(result.success).toBe(false);
			expect(result.exitCode).toBeNull();
			expect(result.error).toMatch(/browser|executable/i);
		}
		expect(fs.existsSync(path.dirname(request.outputPath))).toBe(false);
	});

	it.each(["npx @pfnet-research/pfpdf@latest", "pnpm dlx @pfnet-research/pfpdf",
		"npm exec pfpdf", "node -e something"])("rejects %s for builds and diagnostics", async command => {
		const runner = new PfpdfRunner();
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pfpdf-local-command-"));
		tempDirs.push(dir);
		const out = path.join(dir, "out");
		const build = await runner.build({ command, browserPath: process.execPath,
			inputPath: path.join(dir, "input.md"), outputPath: path.join(out, "output.pdf") });
		const doctor = await runner.runDoctor(command, dir);
		for (const result of [build, doctor]) {
			expect(result.exitCode).toBeNull();
			expect(result.error).toMatch(/installed pfpdf/);
		}
		expect(fs.existsSync(out)).toBe(false);
	});

	it("runs standalone diagnostics with the selected browser and ignores document build options", async () => {
		const command = localScript("process.stdout.write(JSON.stringify(process.argv.slice(2)));");
		const runner = new PfpdfRunner();
		const plain = await runner.runDoctor(command, process.cwd());
		expect(JSON.parse(plain.stdout)).toEqual(["--doctor"]);
		const legacy = await runner.runDoctor(command, process.cwd(), undefined, {
			extraArgs: '--browser-path "' + process.execPath + '" --template custom',
		});
		expect(JSON.parse(legacy.stdout)).toEqual(["--doctor", "--browser-path", process.execPath]);
	});

	it.runIf(process.platform === "win32").each(["cmd", "bat"])("rejects a custom .%s before building or running diagnostics", async ext => {
		const request = testBuild();
		const launcher = path.join(request.cwd, "pfpdf." + ext);
		fs.writeFileSync(launcher, "@echo custom wrapper\r\n");
		const command = '"' + launcher + '"';
		const outputPath = path.join(request.cwd, "out", "file.pdf");
		const runner = new PfpdfRunner();
		await expect(validatePdfBuildSettings(command, request.browserPath, "")).rejects.toThrow(/JavaScript wrapper/);
		const build = await runner.build({ ...request, command, outputPath });
		const doctor = await runner.runDoctor(command, request.cwd);
		for (const result of [build, doctor]) {
			expect(result.exitCode).toBeNull();
			expect(result.error).toMatch(/unrecognized Windows batch launcher/i);
		}
		expect(fs.existsSync(path.dirname(outputPath))).toBe(false);
	});

	it("preserves saved command options and streams doctor output with the same local browser", async () => {
		const cli = localScript("process.stdout.write(JSON.stringify(process.argv.slice(2)));");
		const command = cli + ' --host-fonts --browser-path "' + process.execPath + '"';
		const request = { ...testBuild(), command, browserPath: "", extraArgs: "--no-logo" };
		const runner = new PfpdfRunner();
		const built = await runner.build(request);
		expect(JSON.parse(built.stdout)).toEqual(["--input", request.inputPath, "--output", request.outputPath,
			"--browser-path", process.execPath, "--host-fonts", "--no-logo"]);
		let output = "";
		const checked = await runner.runDoctor(command, request.cwd, { onStdout: chunk => { output += chunk; } });
		expect(JSON.parse(output)).toEqual(["--doctor", "--browser-path", process.execPath, "--host-fonts"]);
		expect(checked.stdout).toBe(output);
		for (const duplicate of [{ browserPath: process.execPath }, { extraArgs: ["--browser-path", process.execPath] }]) {
			expect((await runner.build({ ...request, ...duplicate })).error).toMatch(/only once/);
			expect((await runner.runDoctor(command, request.cwd, undefined, duplicate)).error).toMatch(/only once/);
		}
	});

	it("executes local devDependencies pfpdf CLI (--version and --help) end-to-end", { timeout: 20_000 }, async () => {
		const runner = new PfpdfRunner();
		const localBin = path.resolve(process.cwd(), "node_modules", ".bin", "pfpdf");
		const quotedBin = `"${localBin}"`;

		expect(runner.isRunning()).toBe(false);

		let streamedStdout = "";
		const request = { ...testBuild(), command: quotedBin + " --host-fonts" };
		const versionRes = await runner.build({ ...request, extraArgs: "--version" }, {
			onStdout: (chunk) => {
				streamedStdout += chunk;
			},
		});

		expect(versionRes.success).toBe(true);
		expect(versionRes.exitCode).toBe(0);
		expect(versionRes.cancelled).toBe(false);
		expect(versionRes.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
		expect(streamedStdout).toBe(versionRes.stdout);
		expect(runner.isRunning()).toBe(false);

		const helpRes = await runner.build({ ...request, extraArgs: "--help" });
		expect(helpRes.success).toBe(true);
		expect(helpRes.exitCode).toBe(0);
		expect(helpRes.stdout).toContain("--input");
		expect(helpRes.stdout).toContain("--output");
		expect(helpRes.stdout).toContain("--doctor");
	});

	it("safely passes paths with spaces, Japanese characters, and shell metacharacters without injection", async () => {
		const tmpDir = fs.mkdtempSync(
			path.join(os.tmpdir(), "pfpdf-runner-safe- 日本語 "),
		);
		tempDirs.push(tmpDir);

		const echoJs = path.join(tmpDir, "echo.js");
		fs.writeFileSync(
			echoJs,
			"process.stdout.write(JSON.stringify(process.argv.slice(2)));",
			"utf8",
		);

		let commandStr: string;
		if (process.platform === "win32") {
			commandStr = `"${process.execPath}" "${echoJs}"`;
		} else {
			const wrapperSh = path.join(tmpDir, "my pfpdf runner.sh");
			fs.writeFileSync(
				wrapperSh,
				`#!/bin/sh\nexec "${process.execPath}" "${echoJs}" "$@"\n`,
				{ encoding: "utf8", mode: 0o755 },
			);
			commandStr = `"${wrapperSh}"`;
		}

		const testInput = path.join(
			tmpDir,
			"フォルダ A & B",
			"日本語 レポート (1).md",
		);
		const testOutput = path.join(tmpDir, "出力", 'quote " & echo PWNED.pdf');
		const extra = ["--title", "%OS% | echo PWNED & (test)"];

		const runner = new PfpdfRunner();
		const result = await runner.build({
			command: commandStr,
			inputPath: testInput,
			outputPath: testOutput,
			cwd: tmpDir,
			browserPath: process.execPath,
			hostFonts: true,
			extraArgs: extra,
		});

		expect(result.success).toBe(true);
		expect(result.exitCode).toBe(0);

		const receivedArgs = JSON.parse(result.stdout) as string[];
		expect(receivedArgs).toEqual([
			"--input",
			testInput,
			"--output",
			testOutput,
			"--browser-path",
			process.execPath,
			"--host-fonts",
			"--title",
			"%OS% | echo PWNED & (test)",
		]);
		expect(result.stdout).not.toContain("Windows_NT");
	});

	it("rejects control characters (CR/LF/NUL) in arguments to prevent command injection", async () => {
		const runner = new PfpdfRunner();
		const res = await runner.build({
			command: "pfpdf",
			browserPath: process.execPath,
			inputPath: "C:\\Vault\\doc.md\r\necho PWNED",
			outputPath: "C:\\Temp\\out.pdf",
			cwd: process.cwd(),
		});

		expect(res.success).toBe(false);
		expect(res.error).toMatch(/control character|invalid/i);
	});

	it("supports cancelling an in-flight process cleanly", async () => {
		const runner = new PfpdfRunner();
		const command = localScript("setTimeout(() => {}, 15000);");

		const runPromise = runner.build(
			{ ...testBuild(), command },
			{
				onStart: () => {
					expect(runner.isRunning()).toBe(true);
					setTimeout(() => {
						expect(runner.cancel()).toBe(true);
					}, 50);
				},
			},
		);

		const res = await runPromise;
		expect(res.cancelled).toBe(true);
		expect(res.success).toBe(false);
		expect(runner.isRunning()).toBe(false);
	});

	it("returns a clean failure result when the executable does not exist", async () => {
		const runner = new PfpdfRunner();
		const res = await runner.runDoctor(
			"definitely-nonexistent-pfpdf-binary-xyz-9999",
			process.cwd(),
		);

		expect(res.success).toBe(false);
		expect(res.cancelled).toBe(false);
		expect(res.error).toBeTruthy();
		expect(runner.isRunning()).toBe(false);
	});

	it.skipIf(process.platform === "win32").each(["cancel", "timeout"])("finishes a POSIX %s when the child keeps running after SIGTERM", { timeout: 12_000 }, async action => {
		const runner = new PfpdfRunner();
		const command = localScript("process.on('SIGTERM', () => {}); process.stdout.write('ready'); setTimeout(() => process.exit(1), 8000);");
		const request = testBuild();
		const result = await runner.build({ ...request, command, timeoutMs: action === "timeout" ? 2000 : undefined }, {
			onStdout: () => { if (action === "cancel") runner.cancel(); },
		});
		expect(result.stdout).toBe("ready");
		expect(result.signal).toBe("SIGKILL");
		expect(result.cancelled).toBe(action === "cancel");
		expect(result.classification).toMatch(action === "cancel" ? /cancelled/i : /timed out/i);
		expect(runner.isRunning()).toBe(false);
		expect((await runner.build({ ...request, command: localScript("process.exit(0);") })).success).toBe(true);
	});

	it("resolves bare 'pfpdf' via PATH and classifies exit code 2 as MathJax/content error", async () => {
		const runner = new PfpdfRunner();
		const binDir = path.resolve(process.cwd(), "node_modules", ".bin");
		const existingPath = process.env.PATH ?? process.env.Path ?? "";
		const pathWithLocalBin = `${binDir}${path.delimiter}${existingPath}`;

		const versionRes = await runner.build({
			...testBuild(), command: "pfpdf", extraArgs: "--version", env: { PATH: pathWithLocalBin },
		});

		expect(versionRes.success).toBe(true);
		expect(versionRes.exitCode).toBe(0);
		expect(versionRes.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);

		const exit2Res = await runner.build({
			...testBuild(), command: localScript("console.error('MathJax validation error'); process.exit(2);"),
		});
		expect(exit2Res.success).toBe(false);
		expect(exit2Res.exitCode).toBe(2);
		expect(exit2Res.classification).toMatch(/mathjax/i);
		expect(exit2Res.classification).toMatch(/validation/i);
	});
});
