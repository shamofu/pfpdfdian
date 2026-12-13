import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { SourceFileInput } from "../core/collector";
import { mergeFolderFrontMatter, parseFrontMatter, type ParsedFrontMatter } from "../core/frontmatter";
import type { BuildScope } from "../core/types";
import { needsPfpdfFrontMatterSanitization, sanitizeMarkdownForPfpdfBuild } from "./buildInputSanitizer";

export interface PreparePfpdfBuildInputOptions {
	inputPath: string;
	scope: BuildScope;
	sources: readonly SourceFileInput[];
	tempDir?: string;
}

export interface PreparedPfpdfBuildInput {
	effectiveInputPath: string;
	staged: boolean;
	frontMatter?: ParsedFrontMatter;
	cleanup: () => Promise<void>;
}

/** Derive the template metadata from the exact text prepared for each chapter. */
export async function preparePfpdfBuildInput({
	inputPath, scope, sources, tempDir = os.tmpdir(),
}: PreparePfpdfBuildInputOptions): Promise<PreparedPfpdfBuildInput> {
	const folder = scope === "folder";
	const frontMatter = (chapters: ParsedFrontMatter[]) =>
		folder && chapters.length ? mergeFolderFrontMatter(chapters) : chapters[0];

	if (!sources.some(source => needsPfpdfFrontMatterSanitization(source.content))) {
		return {
			effectiveInputPath: inputPath,
			staged: false,
			frontMatter: frontMatter(sources.map(source => parseFrontMatter(source.content))),
			cleanup: async () => {},
		};
	}

	// Keep the original basename for pfpdf's title inference, even when staging.
	const stageRoot = path.join(tempDir, `pfpdfdian-stage-${randomUUID()}`);
	const effectiveInputPath = path.join(stageRoot, path.basename(path.resolve(inputPath)) || "document");
	const cleanup = () => fs.rm(stageRoot, { recursive: true, force: true });
	const originalDir = folder ? inputPath : path.dirname(inputPath);
	const chapters: ParsedFrontMatter[] = [];
	try {
		await fs.mkdir(folder ? effectiveInputPath : stageRoot, { recursive: true });
		for (const source of sources) {
			const { content } = sanitizeMarkdownForPfpdfBuild(source.content, { originalDir, isFolderScope: folder });
			const stagedPath = folder ? path.join(effectiveInputPath, path.basename(source.path)) : effectiveInputPath;
			await fs.writeFile(stagedPath, content, "utf8");
			chapters.push(parseFrontMatter(content));
		}
		return { effectiveInputPath, staged: true, frontMatter: frontMatter(chapters), cleanup };
	} catch (error) {
		await cleanup();
		throw error;
	}
}
