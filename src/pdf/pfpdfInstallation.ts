import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import * as path from "node:path";

export function isLocalAbsolutePath(value: string): boolean {
	return process.platform === "win32" ? /^[a-z]:[\\/]/i.test(value) : value.startsWith("/") && !value.startsWith("//");
}

// Fingerprints of the complete npm cmd-shim 8 and pnpm 12.23 shell programs.
// The install-specific launcher and quoted dependency paths vary between installs.
const knownShims = new Set([
	"799b950d0749ce1689c516676b0cf6fa8e89322b2915fc8a00b58fed1b3835c4", // npm .cmd
	"661d8849866a3cb749aa4c2054fb42e585b9ac75d35edf608e22111695b706c3", // npm sh
	"7945f7be4e9f0075bf6db95ffa011dd0e22b8fb71ab7836d041f9130519af643", // pnpm .cmd
	"bcebef9957925436e23cb3c1bbc81c291f7e890673bf67be6b1ffaf51c3a066b", // pnpm sh generated on Windows
	"cee3104e218244f0473e26a134231e270785825286c9f717452409d4e0dc3ac5", // pnpm sh generated on Unix
]);

// pnpm on Unix repeats the same quoted, shim-relative paths in both branches.
const unixNodePathExports = /^ {2}export NODE_PATH=("\$basedir_abs"\/'[^'\r\n]+'(?::"\$basedir_abs"\/'[^'\r\n]+')*)\nelse\n {2}export NODE_PATH=\1:"\$NODE_PATH"$/m;

function generatedShim(shim: string, target: string): boolean {
	if (!/^[\p{L}\p{M}\p{N}_@./\\ +-]+$/u.test(target)) return false;
	const program = shim.replace(/\r\n/g, "\n").trimEnd().replaceAll(target, "<launcher>")
		.replace(/^( {2}@SET "NODE_PATH=)[^"%\r\n]+(?:;%NODE_PATH%)?"$/gm, '$1<paths>"')
		.replace(/^( {2}new_node_path=)'[^'\r\n]*'$/gm, "$1'<paths>'")
		.replace(unixNodePathExports, (block: string, paths: string) => block.replaceAll(paths, `"$basedir_abs"/'<paths>'`))
		.replace(/^# cmd-shim-target=[^\r\n]*$/gm, "# cmd-shim-target=<launcher>");
	return knownShims.has(createHash("sha256").update(program).digest("hex"));
}

const entryPoint = /[/\\]dist[/\\](?:launcher|cli)\.js$/;

function trackEntry(pathname: string, files?: Set<string>): void {
	if (!files) return;
	files.add(pathname);
	// Replacing a pnpm package link can leave a watch on the previous target.
	if (entryPoint.test(pathname)) {
		const dist = path.dirname(pathname);
		files.add(dist);
		files.add(path.dirname(dist));
	}
}

/** Inspect an installed entry point or npm/pnpm shim without invoking it. */
export async function readPfpdfInstallation(executable: string, files?: Set<string>) {
	if (!isLocalAbsolutePath(executable)) return;
	trackEntry(executable, files);
	const resolved = await fs.realpath(executable);
	if (!isLocalAbsolutePath(resolved)) return;
	let launcher = resolved;
	let forwarded = true;
	let shimDirectory: string | undefined;
	let nodePathPrefix: string | undefined;
	if (!entryPoint.test(launcher)) {
		if (!/^pfpdf(?:\.(?:cmd|bat|ps1))?$/i.test(path.basename(launcher))) return;
		files?.add(launcher);
		const file = await fs.stat(launcher);
		if (!file.isFile() || file.size > 64 * 1024) return;
		const shim = await fs.readFile(launcher, "utf8");
		const relative = shim.match(/(?:%~dp0|%dp0%|\$\{?basedir(?:_abs|_win)?\}?["']?)[/\\]["']?([^"'\r\n]*?[/\\]pfpdf[/\\]dist[/\\](?:launcher|cli)\.js)/i);
		if (!relative) return;
		forwarded = generatedShim(shim, relative[1]);
		const batch = /\.(?:cmd|bat)$/i.test(launcher);
		if (forwarded && batch) {
			// The pnpm shim prepends its dependency directories to the inherited NODE_PATH.
			nodePathPrefix = /^ {2}@SET "NODE_PATH=([^"%\r\n]+)"\r?$/m.exec(shim)?.[1];
		}
		const local = batch ? relative[1].replace(/\\/g, "/") : relative[1];
		shimDirectory = path.dirname(launcher);
		const target = path.resolve(shimDirectory, local);
		if (!isLocalAbsolutePath(target)) return;
		trackEntry(target, files);
		launcher = await fs.realpath(target);
		if (!isLocalAbsolutePath(launcher) || !entryPoint.test(launcher)) return;
	}
	trackEntry(launcher, files);
	if (!(await fs.stat(launcher)).isFile()) return;
	const directory = path.dirname(path.dirname(launcher));
	const manifest = path.join(directory, "package.json");
	files?.add(manifest);
	const canonical = await fs.realpath(manifest);
	if (!isLocalAbsolutePath(canonical)) return;
	files?.add(canonical);
	if (!(await fs.stat(canonical)).isFile()) return;
	const pkg: unknown = JSON.parse(await fs.readFile(canonical, "utf8"));
	if (!pkg || typeof pkg !== "object" || !("name" in pkg) || pkg.name !== "@pfnet-research/pfpdf") return;
	if (!("bin" in pkg) || !pkg.bin || typeof pkg.bin !== "object" || !("pfpdf" in pkg.bin)) return;
	if (typeof pkg.bin.pfpdf !== "string" || !pkg.bin.pfpdf) return;
	return {
		directory, executable: resolved, launcher, shimDirectory, nodePathPrefix,
		declaredLauncher: forwarded && path.resolve(directory, pkg.bin.pfpdf) === launcher,
		version: "version" in pkg && typeof pkg.version === "string" ? pkg.version : undefined,
	};
}
