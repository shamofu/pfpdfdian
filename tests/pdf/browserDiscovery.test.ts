import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { browserLocations, discoverInstalledBrowsers } from "../../src/pdf/browserDiscovery";
import { readPfpdfInstallation } from "../../src/pdf/pfpdfInstallation";
import { readNodeArchitecture } from "../../src/pdf/nodeArchitecture";
import { PfpdfRunner } from "../../src/pdf/pfpdfRunner";
import { resolveInstalledPfpdf, resolveLocalCommand } from "../../src/pdf/pfpdfCommand";

const platform = process.platform;
const requireHere = createRequire(import.meta.url);
let root: string;

function host() {
	return { platform, arch: "x64", release: os.release(), home: root, container: false,
		env: { LOCALAPPDATA: root, XDG_CACHE_HOME: root, ProgramFiles: root, "ProgramFiles(x86)": root } };
}

async function put(file: string, data: string | Uint8Array = "") {
	await fs.mkdir(path.dirname(file), { recursive: true });
	await fs.writeFile(file, data, { mode: 0o755 });
}

async function putNode(file: string) {
	const header = Buffer.alloc(128);
	if (platform === "win32") {
		header.write("MZ");
		header.writeUInt32LE(64, 0x3c);
		header.write("PE", 64);
		header.writeUInt16LE(0x8664, 68);
		header.writeUInt16LE(2, 84);
		header.writeUInt16LE(2, 86);
		header.writeUInt16LE(0x20b, 88);
	} else if (platform === "darwin") {
		header.writeUInt32LE(0xfeedfacf);
		header.writeUInt32LE(0x01000007, 4);
		header.writeUInt32LE(2, 12);
	} else {
		header.write("\x7fELF");
		header.set([2, 1, 1], 4);
		header.writeUInt16LE(2, 16);
		header.writeUInt16LE(62, 18);
	}
	await put(file, header);
}

async function installation(version = "0.8.0", renderer = "11.5.0", puppeteer = "3.2.2") {
	const dir = path.join(root, "node_modules", "@pfnet-research", "pfpdf");
	const launcher = path.join(dir, "dist", "launcher.js");
	await put(launcher, "throw Error('discovery executed the CLI')");
	await put(path.join(dir, "package.json"), JSON.stringify({name:"@pfnet-research/pfpdf", version, bin:{pfpdf:"dist/launcher.js"}}));
	const cli = path.join(dir, "node_modules", "@vivliostyle", "cli");
	await put(path.join(cli, "package.json"), JSON.stringify({name:"@vivliostyle/cli", version:renderer}));
	const browsers = path.join(cli, "node_modules", "@puppeteer", "browsers");
	await put(path.join(browsers, "package.json"), JSON.stringify({name:"@puppeteer/browsers", version:puppeteer, main:"lib/main.js"}));
	await put(path.join(browsers, "lib", "main.js"), "throw Error('discovery executed a dependency')");
	const node = path.join(root, "runtime", platform === "win32" ? "node.exe" : "node");
	await putNode(node);
	return '"' + node + '" "' + launcher + '"';
}

async function installNpmShim(launcher: string) {
	let from = requireHere;
	for (const id of ["@pfnet-research/pfpdf/package.json", "@vivliostyle/cli/package.json", "@npmcli/arborist", "bin-links"]) {
		from = createRequire(from.resolve(id));
	}
	const cmdShim = from("cmd-shim") as (source: string, dest: string) => Promise<void>;
	const shim = path.join(root, "pfpdf");
	await cmdShim(launcher, shim);
	return shim;
}

beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "pfpdf-browser-")); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe("browser discovery", () => {
	it("uses the renderer associated with the configured launcher and ignores other cached builds", async () => {
		const command = await installation();
		const current = host();
		const exact = browserLocations(current).managed!;
		await put(exact.replace("157.0.8103.78", "156.0.0.0"));
		expect((await discoverInstalledBrowsers(command, current)).defaultStatus).toBe("missing");
		await put(exact);
		const found = await discoverInstalledBrowsers(command, current);
		expect(found.defaultStatus).toBe("installed");
		expect(found.candidates[0]).toEqual({ kind: "managed", name: "pfpdf default · Chrome for Testing", path: exact });
		expect(found.candidates.filter(candidate => candidate.kind === "managed")).toHaveLength(1);
		for (const [pfpdf, renderer, puppeteer] of [["0.8.0", "11.6.0", "3.2.2"], ["0.7.0", "11.5.0", "3.2.2"], ["0.8.0", "11.5.0", "3.0.4"]]) {
			const other = await installation(pfpdf, renderer, puppeteer);
			expect((await discoverInstalledBrowsers(other, current)).defaultStatus).toBe("unknown");
		}
	});

	it.skipIf(platform === "win32")("runs a linked POSIX shim from the directory whose target was verified", async () => {
		await installation();
		const launcher = path.join(root, "node_modules", "@pfnet-research", "pfpdf", "dist", "launcher.js");
		await put(launcher, "#!/usr/bin/env node\nthrow Error('unexpected execution')");
		const shim = await installNpmShim(launcher);
		const alias = path.join(root, "alias.js");
		await fs.symlink(shim, alias);
		const resolved = await resolveInstalledPfpdf('"' + alias + '"');
		expect(resolved.command.command).toBe(await fs.realpath(shim));
		await expect(resolveInstalledPfpdf('node "' + alias + '"')).rejects.toThrow(/could not verify/i);
	});

	it("recognizes the installed npm/pnpm launcher without running its code", async () => {
		const name = platform === "win32" ? "pfpdf.cmd" : "pfpdf";
		const shim = path.resolve("node_modules", ".bin", name);
		const current = host();
		const result = await discoverInstalledBrowsers('"' + shim + '"', current);
		const install = await readPfpdfInstallation(shim);
		expect(install?.declaredLauncher).toBe(true);
		const files = new Set<string>();
		const resolved = await resolveInstalledPfpdf('"' + shim + '"', undefined, files);
		expect(resolved.directory).toBe(install?.directory);
		expect(files).toContain(shim);
		expect(files).toContain(install?.launcher);
		expect(files).toContain(path.join(resolved.directory, "package.json"));
		if (platform === "win32" && (await fs.readFile(shim, "utf8")).includes("@SET \"NODE_PATH=")) {
			const inherited = path.join(root, "existing node modules");
			const resolved = await resolveLocalCommand('"' + shim + '"', { ...process.env, NODE_PATH: inherited });
			const paths = resolved.env.NODE_PATH?.split(path.delimiter) ?? [];
			expect(paths.slice(0, -1).some(dir => path.basename(dir) === "node_modules")).toBe(true);
			expect(paths.at(-1)).toBe(inherited);
		}
		const adjacent = path.join(path.dirname(shim), platform === "win32" ? "node.exe" : "node");
		const node = await fs.access(adjacent).then(() => adjacent, async () => (await resolveLocalCommand('node "' + install!.launcher + '"')).command);
		const arch = await readNodeArchitecture(node);
		expect(result.defaultStatus).toBe(arch && browserLocations({ ...current, arch }).managed ? "missing" : "unknown");
	});

	it("rejects changes to the installed pnpm shell launcher's environment and arguments", async ({ skip }) => {
		const bin = path.resolve("node_modules", ".bin");
		const installed = await fs.readFile(path.join(bin, "pfpdf"), "utf8");
		const marker = installed.match(/^# cmd-shim-target=(.+)$/m)?.[1];
		if (!marker) return skip(true, "Requires a pnpm shell launcher");
		const target = path.relative(bin, path.resolve(bin, marker)).split(path.sep).join("/");
		await installation();
		const relocated = installed.replaceAll(target, "../@pfnet-research/pfpdf/dist/launcher.js");
		const shim = path.join(root, "node_modules", ".bin", "pfpdf");
		await put(shim, relocated);
		expect((await readPfpdfInstallation(shim))?.declaredLauncher).toBe(true);
		for (const changed of [
			relocated.replace(/\$NODE_PATH"$/m, '$PATH"'),
			relocated.replace(/ "\$@"$/gm, ' --version "$@"'),
		]) {
			await put(shim, changed);
			expect((await readPfpdfInstallation(shim))?.declaredLauncher).toBe(false);
		}
	});

	it("recognizes npm's global shims and rejects wrappers that change their commands or arguments", async () => {
		await installation();
		const launcher = path.join(root, "node_modules", "@pfnet-research", "pfpdf", "dist", "launcher.js");
		await put(launcher, "#!/usr/bin/env node\nthrow Error('discovery executed the CLI')");
		const shim = await installNpmShim(launcher);
		const batch = shim + ".cmd";
		expect((await readPfpdfInstallation(batch))?.declaredLauncher).toBe(true);
		expect((await readPfpdfInstallation(shim))?.declaredLauncher).toBe(true);
		const selected = platform === "win32" ? batch : shim;
		const adjacent = path.join(root, platform === "win32" ? "node.exe" : "node");
		await putNode(adjacent);
		if (platform === "win32") expect((await resolveLocalCommand('"' + batch + '"')).command).toBe(await fs.realpath(adjacent));
		expect((await discoverInstalledBrowsers('"' + selected + '"', host())).defaultStatus).toBe("missing");
		const npm = await fs.readFile(batch, "utf8");
		for (const custom of [npm.replace(" %*", ' --browser-path "custom" %*'), "@call other.cmd\r\n" + npm,
			'@echo "%dp0%\\node_modules\\@pfnet-research\\pfpdf\\dist\\launcher.js" %*']) {
			await put(batch, custom);
			expect((await readPfpdfInstallation(batch))?.declaredLauncher).toBe(false);
		}
		await put(adjacent, "custom runtime of unknown architecture");
		await put(batch, npm);
		expect((await discoverInstalledBrowsers('"' + selected + '"', host())).defaultStatus).toBe("unknown");
	});

	it.runIf(platform === "win32")("runs diagnostics through the Node entry point declared by a global npm installation", async () => {
		await installation();
		const launcher = path.join(root, "node_modules", "@pfnet-research", "pfpdf", "dist", "launcher.js");
		await put(launcher, "#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify(process.argv.slice(1)))");
		const shim = await installNpmShim(launcher);
		const result = await new PfpdfRunner().runDoctor('"' + shim + '.cmd" --host-fonts', root);
		expect(result.success).toBe(true);
		expect(path.basename(result.command).toLowerCase()).toBe("node.exe");
		expect(JSON.parse(result.stdout)).toEqual([await fs.realpath(launcher), "--doctor", "--host-fonts"]);
	});

	it("returns unknown for a custom wrapper, malformed command, or unapproved runtime", async () => {
		const current = host();
		const wrapper = path.join(root, platform === "win32" ? "wrapper.cmd" : "wrapper");
		await put(wrapper);
		for (const command of ['"' + wrapper + '"', 'npx @pfnet-research/pfpdf', 'node "unterminated']) {
			const result = await discoverInstalledBrowsers(command, current);
			expect(result.defaultStatus).toBe("unknown");
			expect(result.candidates.every(candidate => candidate.kind === "system")).toBe(true);
		}
	});

	it("matches the version and path computed by the renderer installed beside the test pfpdf", async () => {
		const pfpdf = requireHere.resolve("@pfnet-research/pfpdf/package.json");
		const v = createRequire(pfpdf).resolve("@vivliostyle/cli/package.json");
		const versions = await import(pathToFileURL(path.join(path.dirname(v), "dist", "constants.js")).href);
		const puppeteer = await import(pathToFileURL(createRequire(v).resolve("@puppeteer/browsers")).href);
		const current = host();
		current.arch = process.arch;
		current.release = os.release();
		const managed = browserLocations(current).managed!;
		const target = puppeteer.detectBrowserPlatform();
		const cacheDir = platform === "darwin" ? path.join(root, "Library", "Caches", "vivliostyle", "browsers")
			: path.join(root, "vivliostyle", "browsers");
		expect(managed).toBe(puppeteer.computeExecutablePath({ browser: "chrome", platform: target, cacheDir,
			buildId: versions.DEFAULT_BROWSER_VERSIONS.chrome[target] }));
	});

	it("matches Windows, macOS, and Linux ARM cache layouts", () => {
		const current = host();
		const windows = {...current, platform: "win32" as const, arch: "arm64", release:"10.0.22621", env: { LOCALAPPDATA: "D:\\Local" }};
		expect(browserLocations(windows).managed).toBe("D:\\Local\\vivliostyle\\browsers\\chrome\\win64-157.0.8103.78\\chrome-win64\\chrome.exe");
		expect(browserLocations({...windows, release:"10.0.19041"}).managed).toContain("\\win32-157.");
		expect(browserLocations({...current, platform:"darwin", arch:"arm64", home:"/Users/person"}).managed)
			.toBe("/Users/person/Library/Caches/vivliostyle/browsers/chrome/mac_arm-157.0.8103.78/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
		expect(browserLocations({...current, platform:"linux", arch:"arm64", env:{ XDG_CACHE_HOME:"/tmp/cache" }}).managed)
			.toBe("/tmp/cache/vivliostyle/browsers/chrome/linux_arm-157.0.8103.78/chrome-linux-arm64/chrome");
		expect(browserLocations({...current, platform:"linux", container:true}).managed).toMatch(/^\/opt\/puppeteer\/chrome\//);
		expect(browserLocations({...current, platform:"freebsd"}).managed).toBeUndefined();
	});

	it("preserves desktop candidate paths and rejects directories", async () => {
		const current = host();
		// User Applications and per-user Windows installs can be exercised in a temporary directory.
		if (platform !== "win32") current.platform = "darwin";
		const candidates = browserLocations(current).system.filter(candidate => candidate.path.startsWith(root));
		const chrome = candidates.find(candidate => candidate.name === "Google Chrome")!;
		await put(chrome.path);
		const edge = candidates.find(candidate => candidate.name === "Microsoft Edge")!;
		await fs.mkdir(edge.path, { recursive: true });
		if (platform === "win32") {
			current.env["ProgramFiles(x86)"] = root.toUpperCase();
		} else {
			const chromium = candidates.find(candidate => candidate.name === "Chromium")!;
			await fs.mkdir(path.dirname(chromium.path), { recursive: true });
			await fs.symlink(chrome.path, chromium.path);
		}
		const found = await discoverInstalledBrowsers("no-such-wrapper", current);
		expect(found.candidates.filter(candidate => candidate.path.toLowerCase().startsWith(root.toLowerCase()))).toEqual([chrome]);
	});
});
