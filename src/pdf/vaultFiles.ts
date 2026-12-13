import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { DataAdapter, Vault } from "obsidian";
import { comparePfpdfFilenames, type SourceFileInput } from "../core/collector";
import type { DocumentTarget } from "../core/projectScope";
import { t } from "../i18n";

type VaultReader<Method extends "read" | "readBinary"> = Pick<Vault, "getFileByPath" | Method> & {
	adapter: Pick<DataAdapter, Method>;
};

export async function readBuildSources(
	vault: VaultReader<"read">, target: DocumentTarget, inputPath: string,
): Promise<SourceFileInput[]> {
	async function readSource(name: string): Promise<SourceFileInput> {
		const file = vault.getFileByPath(name);
		const content = file ? await vault.read(file) : await vault.adapter.read(name);
		return { path: name, content };
	}

	if (target.scope === "file") {
		try {
			return [await readSource(target.path)];
		} catch {
			// Let pfpdf diagnose an inaccessible input at its original path.
			return [];
		}
	}

	// Match pfpdf's directory listing, including chapters absent from the Vault index.
	const entries = await fs.readdir(inputPath, { withFileTypes: true }).catch(() => []);
	const chapters = entries.filter(entry => entry.name.endsWith(".md"))
		.sort((a, b) => comparePfpdfFilenames(a.name, b.name));
	const sources: SourceFileInput[] = [];
	for (const entry of chapters) {
		if (!entry.isFile()) {
			if (!entry.isSymbolicLink()) continue;
			const stat = await fs.stat(path.join(inputPath, entry.name)).catch(() => undefined);
			if (!stat?.isFile()) continue;
		}
		sources.push(await readSource(path.posix.join(target.path, entry.name)));
	}
	return sources;
}

export async function readPdfBytes(vault: VaultReader<"readBinary">, vaultRoot: string | null, pdfPath: string): Promise<Uint8Array> {
	if (!vaultRoot) {
		throw new Error(t("pfpdf requires a local desktop Vault filesystem.", "pfpdf を使うには、デスクトップ版でローカルの保管庫を開いてください。"));
	}
	const relative = path.relative(vaultRoot, pdfPath);
	if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep)) {
		// PDF.js transfers the backing buffer to its worker. Never transfer a pooled Node slab.
		return new Uint8Array(await fs.readFile(pdfPath));
	}
	const name = relative.split(path.sep).join("/");
	const file = vault.getFileByPath(name);
	return new Uint8Array(file ? await vault.readBinary(file) : await vault.adapter.readBinary(name));
}
