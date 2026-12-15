import { copyFile, cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const installed = fileURLToPath(new URL("../../node_modules/@pfnet-research/pfpdf/", import.meta.url));
const launcher = "dist/launcher.js";

export function pfpdfCommand(directory = installed) {
	return `"${process.execPath}" "${join(directory, launcher)}"`;
}

export async function installStubPfpdf(directory) {
	await mkdir(join(directory, "dist"), { recursive: true });
	await writeFile(join(directory, "package.json"), JSON.stringify({
		name: "@pfnet-research/pfpdf", type: "module", bin: { pfpdf: launcher },
	}));
	await cp(join(installed, "resources/templates"), join(directory, "resources/templates"), { recursive: true });
	await copyFile(new URL("./stub-pfpdf.mjs", import.meta.url), join(directory, launcher));
	return pfpdfCommand(directory);
}
