import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { isExecutableFile, isLocalAbsolutePath, parseLocalCommand } from "./pfpdfRunner";
import { readPfpdfInstallation } from "./pfpdfInstallation";
import { readNodeArchitecture } from "./nodeArchitecture";

export interface BrowserCandidate {
	name: string;
	path: string;
	kind: "managed" | "system";
}

export interface BrowserDiscoveryResult {
	defaultStatus: "installed" | "missing" | "unknown";
	candidates: BrowserCandidate[];
}

interface BrowserHost {
	platform: NodeJS.Platform;
	arch: string;
	release: string;
	home: string;
	env: NodeJS.ProcessEnv;
	container: boolean;
}

// Vivliostyle CLI 11.5.0's DEFAULT_BROWSER_VERSIONS.chrome for pfpdf 0.8.0.
const chromeForTesting = "157.0.8103.78";

function windowsPlatform(arch: string, release: string): string | undefined {
	if (arch === "x64") return "win64";
	if (arch === "ia32") return "win32";
	if (arch !== "arm64") return;
	const [major, minor, build] = release.split(".").map(Number);
	const emulatesX64 = major > 10 || (major === 10 && (minor > 0 || build >= 22000));
	return emulatesX64 ? "win64" : "win32";
}

/** Known desktop installation locations. No directory or PATH-wide browser search. */
export function browserLocations(host: BrowserHost) {
	const { platform, arch, home, env } = host;
	const locations: BrowserCandidate[] = [];
	const paths = platform === "win32" ? path.win32 : path.posix;
	let cache: string | undefined;
	let product: string | undefined;
	let executable: string | undefined;
	const system = (name: string, file: string) => locations.push({ name, path: file, kind: "system" });
	if (platform === "win32") {
		const local = env.LOCALAPPDATA || paths.join(home, "AppData", "Local");
		cache = paths.join(local, "vivliostyle", "browsers");
		product = windowsPlatform(arch, host.release);
		if (product) executable = paths.join("chrome-" + product, "chrome.exe");
		for (const root of new Set([env.ProgramFiles, env["ProgramFiles(x86)"], env.ProgramW6432, local])) {
			if (!root) continue;
			system("Google Chrome", paths.join(root, "Google", "Chrome", "Application", "chrome.exe"));
			system("Microsoft Edge", paths.join(root, "Microsoft", "Edge", "Application", "msedge.exe"));
			system("Chromium", paths.join(root, "Chromium", "Application", "chrome.exe"));
		}
	} else if (platform === "darwin") {
		cache = paths.join(home, "Library", "Caches", "vivliostyle", "browsers");
		if (arch === "x64" || arch === "arm64") {
			product = arch === "arm64" ? "mac_arm" : "mac";
			executable = paths.join("chrome-mac-" + arch, "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing");
		}
		for (const root of ["/Applications", paths.join(home, "Applications")]) {
			for (const name of ["Google Chrome", "Microsoft Edge", "Chromium"]) {
				system(name, paths.join(root, name + ".app", "Contents", "MacOS", name));
			}
		}
	} else if (platform === "linux") {
		cache = host.container ? "/opt/puppeteer" : paths.join(env.XDG_CACHE_HOME || paths.join(home, ".cache"), "vivliostyle", "browsers");
		if (arch === "x64" || arch === "arm64") {
			product = arch === "arm64" ? "linux_arm" : "linux";
			executable = arch === "arm64" ? "chrome-linux-arm64/chrome" : "chrome-linux64/chrome";
		}
		system("Google Chrome", "/usr/bin/google-chrome-stable");
		system("Google Chrome", "/usr/bin/google-chrome");
		system("Google Chrome", "/opt/google/chrome/google-chrome");
		system("Microsoft Edge", "/usr/bin/microsoft-edge-stable");
		system("Microsoft Edge", "/usr/bin/microsoft-edge");
		system("Microsoft Edge", "/opt/microsoft/msedge/microsoft-edge");
		system("Chromium", "/usr/bin/chromium");
		system("Chromium", "/usr/bin/chromium-browser");
		system("Chromium", "/snap/bin/chromium");
	}
	const managed = cache && product && executable ? paths.join(cache, "chrome", product + "-" + chromeForTesting, executable) : undefined;
	return { managed, system: locations };
}

// Stop at the first ambiguous search directory. A PATH lookup past it could
// identify a different executable than the one the configured command launches.
function localCommandEnvironment() {
	const env = { ...process.env };
	const key = Object.keys(env).find(key => process.platform === "win32" ? key.toUpperCase() === "PATH" : key === "PATH") ?? "PATH";
	const prefix: string[] = [];
	for (const entry of (env[key] ?? "").split(path.delimiter)) {
		const dir = process.platform === "win32" ? entry.trim().replace(/^"(.*)"$/, "$1") : entry;
		if (process.platform === "win32" && !dir) continue;
		if (!isLocalAbsolutePath(dir)) break;
		prefix.push(dir);
	}
	env[key] = prefix.join(path.delimiter);
	return env;
}

async function matchesPackage(file: string, name: string, version: string) {
	const resolved = await fs.realpath(file);
	if (!isLocalAbsolutePath(resolved)) return false;
	const manifest: unknown = JSON.parse(await fs.readFile(resolved, "utf8"));
	return Boolean(manifest && typeof manifest === "object" && "name" in manifest && manifest.name === name &&
		"version" in manifest && manifest.version === version);
}

async function rendererArchitecture(command: string) {
	try {
		const env = localCommandEnvironment();
		const parsed = parseLocalCommand(command, env);
		const installation = await readPfpdfInstallation(parsed.baseArgs[0] ?? parsed.command);
		if (!installation?.declaredLauncher || installation.version !== "0.8.0") return;
		// Resolve from the user's selected pfpdf package, exactly as its renderer does.
		const renderer = createRequire(installation.launcher).resolve("@vivliostyle/cli/package.json");
		if (!isLocalAbsolutePath(renderer) || !await matchesPackage(renderer, "@vivliostyle/cli", "11.5.0")) return;
		const puppeteer = createRequire(renderer).resolve("@puppeteer/browsers");
		if (!isLocalAbsolutePath(puppeteer) || !await matchesPackage(path.resolve(path.dirname(puppeteer), "../package.json"), "@puppeteer/browsers", "3.2.2")) return;
		let node = parsed.command;
		if (!parsed.baseArgs.length) {
			// npm/pnpm shims prefer the adjacent Node; the Unix entry's env shebang uses PATH.
			const adjacent = installation.shimDirectory && path.join(installation.shimDirectory, process.platform === "win32" ? "node.exe" : "node");
			if (adjacent && isExecutableFile(adjacent)) node = adjacent;
			else {
				if (!adjacent && (process.platform === "win32" || !(await fs.readFile(installation.launcher, "utf8")).startsWith("#!/usr/bin/env node\n"))) return;
				node = parseLocalCommand('node "' + installation.launcher + '"', env).command;
			}
		}
		const executable = await fs.realpath(node);
		if (!isLocalAbsolutePath(executable)) return;
		return await readNodeArchitecture(executable);
	} catch {
		return undefined;
	}
}

export async function discoverInstalledBrowsers(
	command: string,
	host: Omit<BrowserHost, "arch"> = {
		platform: process.platform, release: os.release(), home: os.homedir(), env: process.env,
		container: process.platform === "linux" && existsSync("/opt/vivliostyle-cli/.vs-cli-version"),
	},
): Promise<BrowserDiscoveryResult> {
	const arch = await rendererArchitecture(command);
	const { managed, system } = browserLocations({ ...host, arch: arch ?? "" });
	const known = Boolean(managed && isLocalAbsolutePath(managed));
	const locations: BrowserCandidate[] = managed && known ? [{ kind: "managed", name: "pfpdf default · Chrome for Testing", path: managed }, ...system] : system;
	const candidates: BrowserCandidate[] = [];
	const seen = new Set<string>();
	for (const candidate of locations) {
		if (!isLocalAbsolutePath(candidate.path) || !isExecutableFile(candidate.path)) continue;
		const resolved = await fs.realpath(candidate.path).catch(() => undefined);
		if (!resolved || !isLocalAbsolutePath(resolved)) continue;
		const key = host.platform === "win32" ? resolved.toLowerCase() : resolved;
		if (!seen.has(key)) {
			seen.add(key);
			candidates.push(candidate);
		}
	}
	const installed = candidates.some(candidate => candidate.kind === "managed");
	return { defaultStatus: installed ? "installed" : known ? "missing" : "unknown", candidates };
}
