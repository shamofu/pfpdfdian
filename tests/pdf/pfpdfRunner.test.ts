import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PfpdfRunner } from "../../src/pdf/pfpdfRunner";
import { resolveInstalledPfpdf } from "../../src/pdf/pfpdfCommand";

describe("PfpdfRunner", () => {
	const tempDirs: string[] = [];

	function testBuild() {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pfpdf-runner-build-"));
		tempDirs.push(dir);
		return { inputPath: path.join(dir, "input.md"), outputPath: path.join(dir, "output.pdf"),
			cwd: dir, browserPath: process.execPath };
	}

	function installedCli(source: string, dir = testBuild().cwd): string {
		const pkg = path.join(dir, "node_modules", "@pfnet-research", "pfpdf");
		const script = path.join(pkg, "dist", "launcher.js");
		fs.mkdirSync(path.dirname(script), { recursive: true });
		fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({
			name: "@pfnet-research/pfpdf", bin: { pfpdf: "dist/launcher.js" },
		}));
		fs.writeFileSync(script, source);
		return '"' + process.execPath + '" "' + script + '"';
	}

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("checks the installed package without executing the launcher or pinning its version", async () => {
		const { cwd } = testBuild();
		const marker = path.join(cwd, "executed");
		const command = installedCli("require('fs').writeFileSync(" + JSON.stringify(marker) + ", '');", cwd);
		const pkg = await fs.promises.realpath(path.join(cwd, "node_modules", "@pfnet-research", "pfpdf"));
		const manifest = path.join(pkg, "package.json");
		const launcher = path.join(pkg, "dist", "launcher.js");
		fs.writeFileSync(manifest, JSON.stringify({
			name: "@pfnet-research/pfpdf", version: "1.2.3", bin: { pfpdf: "./dist/launcher.js" },
		}));
		const files = new Set<string>();
		const resolved = await resolveInstalledPfpdf(command + " --host-fonts", undefined, files);
		expect(resolved.directory).toBe(pkg);
		expect(resolved.command.options).toEqual(["--host-fonts"]);
		expect(files).toContain(process.execPath);
		expect(files).toContain(pkg);
		expect(files).toContain(path.dirname(launcher));
		expect(files).toContain(launcher);
		expect(files).toContain(manifest);
		expect(fs.existsSync(marker)).toBe(false);
		fs.unlinkSync(launcher);
		await expect(resolveInstalledPfpdf(command)).rejects.toThrow(/entry point is missing/);
		await expect(resolveInstalledPfpdf("pfpdf", { PATH: cwd })).rejects.toThrow(/could not find/i);
	});

	it("rejects missing, malformed, renamed and mismatched manifests", async () => {
		const { cwd } = testBuild();
		const command = installedCli("process.exit(0);", cwd);
		const manifest = path.join(cwd, "node_modules", "@pfnet-research", "pfpdf", "package.json");
		fs.unlinkSync(manifest);
		await expect(resolveInstalledPfpdf(command)).rejects.toThrow(/could not verify/i);
		for (const contents of [
			"{",
			JSON.stringify({ name: "other", bin: { pfpdf: "dist/launcher.js" } }),
			JSON.stringify({ name: "@pfnet-research/pfpdf" }),
			JSON.stringify({ name: "@pfnet-research/pfpdf", bin: { pfpdf: "dist/cli.js" } }),
		]) {
			fs.writeFileSync(manifest, contents);
			await expect(resolveInstalledPfpdf(command)).rejects.toThrow(/could not verify/i);
		}
	});

	it("never runs standalone executables or custom scripts for builds or diagnostics", async () => {
		const request = testBuild();
		const script = path.join(request.cwd, "wrapper.js");
		const executable = path.join(request.cwd, process.platform === "win32" ? "pfpdf.exe" : "pfpdf");
		fs.writeFileSync(script, "process.exit(0);");
		fs.writeFileSync(executable, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
		for (const command of ['"' + process.execPath + '" "' + script + '"', '"' + executable + '"']) {
			const runner = new PfpdfRunner();
			await expect(resolveInstalledPfpdf(command)).rejects.toThrow(/@pfnet-research\/pfpdf/);
			const build = await runner.build({ ...request, command });
			const doctor = await runner.runDoctor(command, request.cwd);
			for (const failure of [build, doctor]) {
				expect(failure.success).toBe(false);
				expect(failure.exitCode).toBeNull();
				expect(failure.error).toMatch(/@pfnet-research\/pfpdf/);
			}
		}
	});

	it("requires one existing browser and leaves the output directory untouched on setup errors", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pfpdf-browser-settings-"));
		tempDirs.push(dir);
		const request = {
			command: installedCli("process.exit(42);"),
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
		const command = installedCli("process.stdout.write(JSON.stringify(process.argv.slice(2)));");
		const runner = new PfpdfRunner();
		const plain = await runner.runDoctor(command, process.cwd());
		expect(JSON.parse(plain.stdout)).toEqual(["--doctor"]);
		const legacy = await runner.runDoctor(command, process.cwd(), undefined, {
			extraArgs: '--browser-path "' + process.execPath + '" --template custom',
		});
		expect(JSON.parse(legacy.stdout)).toEqual(["--doctor", "--browser-path", process.execPath]);
		const git = "git::https://example.invalid/template.git";
		const configured = await runner.runDoctor(command + " --template " + git + " --logo " + git + " --input note.md", process.cwd());
		expect(JSON.parse(configured.stdout)).toEqual(["--doctor"]);
	});

	it.runIf(process.platform === "win32").each(["cmd", "bat"])("rejects a custom .%s before building or running diagnostics", async ext => {
		const request = testBuild();
		const launcher = path.join(request.cwd, "pfpdf." + ext);
		fs.writeFileSync(launcher, "@echo custom wrapper\r\n");
		const command = '"' + launcher + '"';
		const outputPath = path.join(request.cwd, "out", "file.pdf");
		const runner = new PfpdfRunner();
		await expect(resolveInstalledPfpdf(command)).rejects.toThrow(/unrecognized Windows batch launcher/i);
		const build = await runner.build({ ...request, command, outputPath });
		const doctor = await runner.runDoctor(command, request.cwd);
		for (const result of [build, doctor]) {
			expect(result.exitCode).toBeNull();
			expect(result.error).toMatch(/unrecognized Windows batch launcher/i);
		}
		expect(fs.existsSync(path.dirname(outputPath))).toBe(false);
	});

	it("preserves saved command options and streams doctor output with the same local browser", async () => {
		const cli = installedCli("process.stdout.write(JSON.stringify(process.argv.slice(2)));");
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

		const commandStr = installedCli("process.stdout.write(JSON.stringify(process.argv.slice(2)));", tmpDir);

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
		const command = installedCli("setTimeout(() => {}, 15000);");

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
		const command = installedCli("process.on('SIGTERM', () => {}); process.stdout.write('ready'); setTimeout(() => process.exit(1), 8000);");
		const request = testBuild();
		const result = await runner.build({ ...request, command, timeoutMs: action === "timeout" ? 2000 : undefined }, {
			onStdout: () => { if (action === "cancel") runner.cancel(); },
		});
		expect(result.stdout).toBe("ready");
		expect(result.signal).toBe("SIGKILL");
		expect(result.cancelled).toBe(action === "cancel");
		expect(result.classification).toMatch(action === "cancel" ? /cancelled/i : /timed out/i);
		expect(runner.isRunning()).toBe(false);
		expect((await runner.build({ ...request, command: installedCli("process.exit(0);") })).success).toBe(true);
	});

	it("resolves bare 'pfpdf' via PATH and classifies exit code 2 as MathJax/content error", async () => {
		const runner = new PfpdfRunner();
		const binDir = path.resolve(process.cwd(), "node_modules", ".bin");
		const existingPath = process.env.PATH ?? process.env.Path ?? "";
		const pathWithLocalBin = [".", binDir, existingPath].join(path.delimiter);

		const versionRes = await runner.build({
			...testBuild(), command: "pfpdf", extraArgs: "--version", env: { PATH: pathWithLocalBin },
		});

		expect(versionRes.success).toBe(true);
		expect(versionRes.exitCode).toBe(0);
		expect(versionRes.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);

		const exit2Res = await runner.build({
			...testBuild(), command: installedCli("console.error('MathJax validation error'); process.exit(2);"),
		});
		expect(exit2Res.success).toBe(false);
		expect(exit2Res.exitCode).toBe(2);
		expect(exit2Res.classification).toMatch(/mathjax/i);
		expect(exit2Res.classification).toMatch(/validation/i);
	});
});
