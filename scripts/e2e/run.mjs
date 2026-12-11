import { spawn } from "node:child_process";
import { access, copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	distDirectory,
	hashFile,
	hashRuntimeFiles,
	runtimeFiles,
	verifyRuntimeFiles,
} from "./artifact-identity.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN_ID = "pfpdfdian";
const defaultInstall = process.platform === "linux" ? "/opt/Obsidian" : join(process.env.LOCALAPPDATA ?? "", "Programs/Obsidian");

async function assertPathAccessible(targetPath, label, envVarName) {
	try {
		await access(targetPath);
	} catch (error) {
		throw new Error(
			`${label} not found at "${targetPath}". Install Obsidian Desktop or set ${envVarName}.`,
			{ cause: error },
		);
	}
}

export async function prepareProbe({
	runtime = join(root, ".test-runtime"),
	cleanInstall = false,
	bundleDirectory = distDirectory,
	executable = process.env.OBSIDIAN_EXECUTABLE ?? join(defaultInstall, process.platform === "linux" ? "obsidian" : "Obsidian.exe"),
	archive = process.env.OBSIDIAN_ARCHIVE ?? join(defaultInstall, "resources", "obsidian.asar"),
} = {}) {
	const profile = join(runtime, "profile");
	const vault = join(runtime, "Pfpdfdian Test Vault");
	const plugin = join(vault, ".obsidian", "plugins", PLUGIN_ID);

	await assertPathAccessible(executable, "Obsidian executable", "OBSIDIAN_EXECUTABLE");
	await assertPathAccessible(archive, "Obsidian archive", "OBSIDIAN_ARCHIVE");

	const runtimeIdentity = {
		executable: { path: executable, sha256: await hashFile(executable) },
		archive: { path: archive, sha256: await hashFile(archive) },
	};

	await mkdir(profile, { recursive: true });
	await mkdir(plugin, { recursive: true });

	const candidateHashes = await hashRuntimeFiles(bundleDirectory);
	for (const file of runtimeFiles) {
		const target = join(plugin, file);
		await mkdir(dirname(target), { recursive: true });
		await copyFile(join(bundleDirectory, file), target);
	}
	const installedHashes = await verifyRuntimeFiles(candidateHashes, plugin);

	const archiveName = basename(archive);
	if (/^obsidian-\d+\.\d+\.\d+\.asar$/i.test(archiveName)) {
		await copyFile(archive, join(profile, archiveName));
	} else if (/^\d+\.\d+\.\d+$/.test(process.env.OBSIDIAN_VERSION ?? "")) {
		await copyFile(archive, join(profile, `obsidian-${process.env.OBSIDIAN_VERSION}.asar`));
	} else if (process.platform === "win32") {
		// Refresh the archive name used by existing Windows probe profiles.
		await copyFile(archive, join(profile, "obsidian-1.15.1.asar"));
	} else if (resolve(archive) !== resolve(dirname(executable), "resources", "obsidian.asar")) {
		throw new Error("Set OBSIDIAN_VERSION to the version of the custom Obsidian archive.");
	}

	const config = {
		vaults: {
			"0000000000000017": {
				path: vault,
				ts: Date.now(),
				open: true,
			},
		},
		updateDisabled: true,
	};
	await writeFile(
		join(profile, "obsidian.json"),
		JSON.stringify(config, null, 2),
	);

	if (cleanInstall) {
		await rm(join(plugin, "data.json"), { force: true });
	}

	await writeFile(
		join(vault, ".obsidian", "community-plugins.json"),
		JSON.stringify([PLUGIN_ID]),
	);
	await writeFile(
		join(vault, ".obsidian", "app.json"),
		JSON.stringify({ livePreview: true }),
	);
	await rm(join(vault, ".obsidian", "core-plugins.json"), { force: true });

	if (!cleanInstall) {
		const fixture = join(root, "tests", "e2e", "fixtures", "Sample.md");
		await copyFile(fixture, join(vault, "Sample.md"));
	}

	return {
		executable,
		archive,
		profile,
		vault,
		runtime,
		plugin,
		candidateHashes,
		installedHashes,
		runtimeIdentity,
	};
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
	const { executable, profile, vault } = await prepareProbe();
	if (process.argv.includes("--prepare-only")) {
		console.log(`Prepared isolated vault: ${vault}`);
	} else {
		const child = spawn(executable, [`--user-data-dir=${profile}`], {
			detached: true,
			stdio: "ignore",
			windowsHide: false,
		});
		child.on("error", (error) => {
			console.error(error);
			process.exitCode = 1;
		});
		child.unref();
		console.log(
			`Launched isolated Obsidian probe, pid=${child.pid}, vault=${vault}`,
		);
	}
}
