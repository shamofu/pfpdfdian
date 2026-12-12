import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { BuildScope } from "../core/types";
import { needsPfpdfFrontMatterSanitization, sanitizeMarkdownForPfpdfBuild } from "./buildInputSanitizer";

export interface PreparePfpdfBuildInputOptions {
	inputPath: string;
	scope: BuildScope;
	tempDir?: string;
}

export interface PreparedPfpdfBuildInput {
	effectiveInputPath: string;
	staged: boolean;
	cleanup: () => Promise<void>;
}

/**
 * Prepares the `--input` path for `pfpdf` CLI execution without modifying any Vault files.
 * - Fast path: if no source `.md` file has empty front matter or blank `pfpdf` keys,
 *   returns the original `inputPath` untouched (`staged: false`).
 * - Staged path: creates a temporary staging directory under `os.tmpdir()` preserving
 *   the original filename or folder name (for `pfpdf` title inference fallback), writes
 *   sanitized `.md` files with resolved relative assets, and returns a `cleanup()` callback.
 */
export async function preparePfpdfBuildInput(
	options: PreparePfpdfBuildInputOptions,
): Promise<PreparedPfpdfBuildInput> {
	const noopCleanup = async (): Promise<void> => {};

	if (options.scope === "file") {
		let rawContent: string;
		try {
			rawContent = await fs.promises.readFile(options.inputPath, "utf8");
		} catch {
			return {
				effectiveInputPath: options.inputPath,
				staged: false,
				cleanup: noopCleanup,
			};
		}

		if (!needsPfpdfFrontMatterSanitization(rawContent)) {
			return {
				effectiveInputPath: options.inputPath,
				staged: false,
				cleanup: noopCleanup,
			};
		}

		const baseTemp = options.tempDir ?? os.tmpdir();
		const stageRoot = path.join(baseTemp, `pfpdfdian-stage-${randomUUID()}`);
		const originalDir = path.dirname(options.inputPath);
		const fileName = path.basename(options.inputPath);
		const stagedFilePath = path.join(stageRoot, fileName);

		await fs.promises.mkdir(stageRoot, { recursive: true });
		try {
			const sanitized = sanitizeMarkdownForPfpdfBuild(rawContent, {
				originalDir,
				isFolderScope: false,
			});
			await fs.promises.writeFile(stagedFilePath, sanitized.content, "utf8");
		} catch (err) {
			await fs.promises.rm(stageRoot, { recursive: true, force: true });
			throw err;
		}

		return {
			effectiveInputPath: stagedFilePath,
			staged: true,
			cleanup: async () => {
				await fs.promises.rm(stageRoot, { recursive: true, force: true });
			},
		};
	}

	// Folder scope: inspect all lowercase .md files directly inside inputPath
	let dirEntries: fs.Dirent[];
	try {
		dirEntries = await fs.promises.readdir(options.inputPath, {
			withFileTypes: true,
		});
	} catch {
		return {
			effectiveInputPath: options.inputPath,
			staged: false,
			cleanup: noopCleanup,
		};
	}

	const mdFiles: Array<{ name: string; fullPath: string; content: string }> =
		[];
	let anyNeedsSanitization = false;

	for (const entry of dirEntries) {
		if (!entry.name.endsWith(".md")) {
			continue;
		}
		const fullPath = path.join(options.inputPath, entry.name);
		let isFile = entry.isFile();
		if (!isFile && entry.isSymbolicLink()) {
			try {
				isFile = (await fs.promises.stat(fullPath)).isFile();
			} catch {
				isFile = false;
			}
		}
		if (!isFile) {
			continue;
		}

		const content = await fs.promises.readFile(fullPath, "utf8");
		if (needsPfpdfFrontMatterSanitization(content)) {
			anyNeedsSanitization = true;
		}
		mdFiles.push({ name: entry.name, fullPath, content });
	}

	if (!anyNeedsSanitization || mdFiles.length === 0) {
		return {
			effectiveInputPath: options.inputPath,
			staged: false,
			cleanup: noopCleanup,
		};
	}

	const baseTemp = options.tempDir ?? os.tmpdir();
	const stageRoot = path.join(baseTemp, `pfpdfdian-stage-${randomUUID()}`);
	const folderName = path.basename(path.resolve(options.inputPath)) || "document";
	const stagedFolderDir = path.join(stageRoot, folderName);

	await fs.promises.mkdir(stagedFolderDir, { recursive: true });
	try {
		for (const file of mdFiles) {
			const sanitized = sanitizeMarkdownForPfpdfBuild(file.content, {
				originalDir: options.inputPath,
				isFolderScope: true,
			});
			await fs.promises.writeFile(
				path.join(stagedFolderDir, file.name),
				sanitized.content,
				"utf8",
			);
		}
	} catch (err) {
		await fs.promises.rm(stageRoot, { recursive: true, force: true });
		throw err;
	}

	return {
		effectiveInputPath: stagedFolderDir,
		staged: true,
		cleanup: async () => {
			await fs.promises.rm(stageRoot, { recursive: true, force: true });
		},
	};
}
