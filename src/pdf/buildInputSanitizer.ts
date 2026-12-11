import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { parseDocument, stringify } from "yaml";
import {
	PFPDF_ALLOWED_KEYS,
	isBlankFrontMatterValue,
	parseFrontMatter,
} from "../core/frontmatter";
import type { BuildScope } from "../core/types";
import { scanHtmlDocument } from "../editor/htmlContext";

const ALLOWED_KEY_SET = new Set<string>(PFPDF_ALLOWED_KEYS);
const ARRAY_SANITIZE_KEYS = new Set<string>(["author", "bibliography"]);

const HTML_FETCH_ATTRS: Readonly<Record<string, readonly string[]>> = {
	img: ["src"],
	script: ["src"],
	link: ["href"],
	source: ["src"],
	video: ["src", "poster"],
	audio: ["src"],
	track: ["src"],
	embed: ["src"],
	object: ["data"],
	input: ["src"],
	image: ["href"],
	use: ["href"],
};

const FETCH_LINK_RELS = new Set([
	"stylesheet",
	"icon",
	"preload",
	"modulepreload",
	"manifest",
	"apple-touch-icon",
	"mask-icon",
]);

export interface SanitizeMarkdownOptions {
	/** Original directory containing the Markdown file (used to resolve relative local assets). */
	originalDir: string;
	/** True when staging a multi-file folder build so intra-folder `.md` links remain relative. */
	isFolderScope?: boolean;
}

export interface SanitizeMarkdownResult {
	content: string;
	modified: boolean;
}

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

interface TextReplacement {
	from: number;
	to: number;
	text: string;
}

function stripLeadingBom(text: string): string {
	return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

function isBlankArrayElement(value: unknown): boolean {
	return isBlankFrontMatterValue(value);
}

/**
 * Returns `true` when `markdown` contains front matter that would cause
 * `@pfnet-research/pfpdf` to fail due to empty front matter (`---\n---`)
 * or blank/null values on recognized `pfpdf` front matter keys.
 */
export function needsPfpdfFrontMatterSanitization(markdown: string): boolean {
	const parsed = parseFrontMatter(markdown);
	if (!parsed.hasFrontMatter || parsed.parseError !== null) {
		return false;
	}

	if (parsed.rawYaml.trim().length === 0) {
		return true;
	}

	const doc = parseDocument(parsed.rawYaml, { prettyErrors: false });
	if (doc.errors.length > 0) {
		return false;
	}

	const jsValue: unknown = doc.toJS();
	if (jsValue === null || jsValue === undefined) {
		// Comment-only or explicit null front matter (`---\n# comment\n---`)
		return true;
	}
	if (typeof jsValue !== "object" || Array.isArray(jsValue)) {
		return false;
	}

	const data = jsValue as Record<string, unknown>;
	for (const [key, value] of Object.entries(data)) {
		if (!ALLOWED_KEY_SET.has(key)) {
			continue;
		}
		if (isBlankFrontMatterValue(value)) {
			return true;
		}
		if (ARRAY_SANITIZE_KEYS.has(key) && Array.isArray(value)) {
			if (
				value.length === 0 ||
				value.some((entry) => isBlankArrayElement(entry))
			) {
				return true;
			}
		}
	}

	return false;
}

function safeDecodeUrlPath(rawPath: string): string {
	try {
		return decodeURIComponent(rawPath);
	} catch {
		return rawPath;
	}
}

function resolveLocalAssetToFileUrl(
	rawUrl: string,
	originalDir: string,
	preserveMarkdownLinks: boolean,
): string | null {
	const trimmed = rawUrl.trim();
	if (
		trimmed.length === 0 ||
		trimmed.startsWith("#") ||
		trimmed.startsWith("//")
	) {
		return null;
	}

	// Skip URLs with explicit schemes (http:, https:, data:, file:, mailto:, etc.)
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
		return null;
	}

	const splitMatch = /^([^?#]*)([?#].*)?$/.exec(trimmed);
	const cleanPath = splitMatch?.[1] ?? trimmed;
	const suffix = splitMatch?.[2] ?? "";
	if (cleanPath.length === 0) {
		return null;
	}

	const decoded = safeDecodeUrlPath(cleanPath);
	if (preserveMarkdownLinks && /\.md$/i.test(decoded)) {
		return null;
	}

	const absPath = path.resolve(originalDir, decoded);
	return `${pathToFileURL(absPath).href}${suffix}`;
}

function rewriteSrcsetValue(
	srcset: string,
	originalDir: string,
	preserveMarkdownLinks: boolean,
): string {
	const parts: string[] = [];
	let cursor = 0;

	while (cursor < srcset.length) {
		while (cursor < srcset.length && /[\t\n\f\r ,]/.test(srcset[cursor])) {
			cursor++;
		}
		if (cursor >= srcset.length) {
			break;
		}

		const start = cursor;
		const isDataUrl =
			srcset.slice(cursor, cursor + 5).toLowerCase() === "data:";
		while (
			cursor < srcset.length &&
			!/[\t\n\f\r ]/.test(srcset[cursor]) &&
			(isDataUrl || srcset[cursor] !== ",")
		) {
			cursor++;
		}
		const url = srcset.slice(start, cursor);

		while (cursor < srcset.length && /[\t\n\f\r ]/.test(srcset[cursor])) {
			cursor++;
		}
		const descStart = cursor;
		while (cursor < srcset.length && srcset[cursor] !== ",") {
			cursor++;
		}
		const descriptor = srcset.slice(descStart, cursor).trim();
		if (cursor < srcset.length) {
			cursor++;
		}

		const rewritten =
			resolveLocalAssetToFileUrl(url, originalDir, preserveMarkdownLinks) ??
			url;
		parts.push(descriptor ? `${rewritten} ${descriptor}` : rewritten);
	}

	return parts.join(", ");
}

function rewriteCssUrls(css: string, originalDir: string): string {
	// 1. Rewrite @import "..." / @import '...'
	let out = css.replace(
		/(@import\s+)(["'])([^"']+)\2/gi,
		(full, prefix: string, quote: string, target: string) => {
			const rewritten = resolveLocalAssetToFileUrl(target, originalDir, false);
			return rewritten ? `${prefix}${quote}${rewritten}${quote}` : full;
		},
	);

	// 2. Rewrite url(...)
	out = out.replace(
		/(url\(\s*)(?:"([^"]*)"|'([^']*)'|([^)\s"']+))(\s*\))/gi,
		(
			full,
			open: string,
			dq: string | undefined,
			sq: string | undefined,
			bare: string | undefined,
			close: string,
		) => {
			const target = dq ?? sq ?? bare ?? "";
			const rewritten = resolveLocalAssetToFileUrl(target, originalDir, false);
			if (!rewritten) {
				return full;
			}
			const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '"';
			return `${open}${quote}${rewritten}${quote}${close}`;
		},
	);

	return out;
}

function shouldRewriteTagFetchAttr(
	lowerTagName: string,
	attrName: string,
	attrs: Record<string, string>,
): boolean {
	const allowed = HTML_FETCH_ATTRS[lowerTagName];
	if (!allowed || !allowed.includes(attrName)) {
		return false;
	}
	if (lowerTagName === "link" && attrName === "href") {
		const relTokens = (attrs.rel ?? "")
			.toLowerCase()
			.split(/\s+/)
			.filter(Boolean);
		return relTokens.some((tok) => FETCH_LINK_RELS.has(tok));
	}
	if (lowerTagName === "input" && attrName === "src") {
		return (attrs.type ?? "").toLowerCase() === "image";
	}
	return true;
}

function rewriteHtmlOpenTagAssets(
	rawTag: string,
	lowerTagName: string,
	attrs: Record<string, string>,
	originalDir: string,
	preserveMarkdownLinks: boolean,
): string {
	const nameMatch = /^<[a-zA-Z][a-zA-Z0-9-]*/.exec(rawTag);
	if (!nameMatch) {
		return rawTag;
	}
	const attrStartOffset = nameMatch[0].length;
	const attrRegion = rawTag.slice(attrStartOffset);

	const attrRe =
		/([a-zA-Z_:][a-zA-Z0-9_.:-]*)(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`/]+))/g;

	const rewrittenAttrRegion = attrRegion.replace(
		attrRe,
		(
			full,
			rawName: string,
			eqPart: string,
			dq: string | undefined,
			sq: string | undefined,
			bare: string | undefined,
		) => {
			const attrName = rawName.toLowerCase();
			const value = dq ?? sq ?? bare ?? "";
			const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '"';

			if (shouldRewriteTagFetchAttr(lowerTagName, attrName, attrs)) {
				const next = resolveLocalAssetToFileUrl(
					value,
					originalDir,
					preserveMarkdownLinks,
				);
				if (next) {
					return `${rawName}${eqPart}${quote}${next}${quote}`;
				}
				return full;
			}

			if (attrName === "srcset") {
				const next = rewriteSrcsetValue(
					value,
					originalDir,
					preserveMarkdownLinks,
				);
				if (next !== value) {
					return `${rawName}${eqPart}${quote}${next}${quote}`;
				}
				return full;
			}

			if (attrName === "style") {
				const next = rewriteCssUrls(value, originalDir);
				if (next !== value) {
					return `${rawName}${eqPart}${quote}${next}${quote}`;
				}
				return full;
			}

			return full;
		},
	);

	return rawTag.slice(0, attrStartOffset) + rewrittenAttrRegion;
}

function isRangeOverlapping(
	from: number,
	to: number,
	ranges: ReadonlyArray<{ from: number; to: number }>,
): boolean {
	for (const r of ranges) {
		if (from < r.to && to > r.from) {
			return true;
		}
	}
	return false;
}

function applyReplacements(
	source: string,
	replacements: TextReplacement[],
): string {
	if (replacements.length === 0) {
		return source;
	}
	replacements.sort((a, b) => a.from - b.from);
	let out = "";
	let cursor = 0;
	for (const rep of replacements) {
		if (rep.from < cursor) {
			continue;
		}
		out += source.slice(cursor, rep.from) + rep.text;
		cursor = rep.to;
	}
	out += source.slice(cursor);
	return out;
}

function rewriteBodyRelativeAssets(
	body: string,
	originalDir: string,
	preserveMarkdownLinks: boolean,
): string {
	if (body.length === 0) {
		return body;
	}

	const scan = scanHtmlDocument(body);
	const replacements: TextReplacement[] = [];

	// Protected ranges where Markdown image/reference syntax must NOT be rewritten
	const protectedRanges: Array<{ from: number; to: number }> = [
		...scan.excludedRanges.map((r) => ({ from: r.from, to: r.to })),
		...scan.tags.map((t) => ({ from: t.from, to: t.to })),
		...scan.embeddedBlocks.map((b) => ({
			from: b.openTagFrom,
			to: b.closeTagTo,
		})),
	];

	// 1. Rewrite HTML tag fetch attributes, srcset, and inline style url()
	for (const tag of scan.tags) {
		if (
			tag.kind === "open" ||
			tag.kind === "void" ||
			tag.kind === "self-closing"
		) {
			const rawTag = body.slice(tag.from, tag.to);
			const nextTag = rewriteHtmlOpenTagAssets(
				rawTag,
				tag.lowerTagName,
				tag.attrs,
				originalDir,
				preserveMarkdownLinks,
			);
			if (nextTag !== rawTag) {
				replacements.push({ from: tag.from, to: tag.to, text: nextTag });
			}
		}
	}

	// 2. Rewrite CSS url() and @import inside <style> blocks
	for (const block of scan.embeddedBlocks) {
		if (block.kind === "style" && block.contentTo > block.contentFrom) {
			const rawCss = body.slice(block.contentFrom, block.contentTo);
			const nextCss = rewriteCssUrls(rawCss, originalDir);
			if (nextCss !== rawCss) {
				replacements.push({
					from: block.contentFrom,
					to: block.contentTo,
					text: nextCss,
				});
			}
		}
	}

	// 3. Rewrite Markdown inline images: ![alt](<url> "title") and ![alt](url "title")
	const mdImageRe =
		/(!\[(?:[^\]\\]|\\.)*\]\([ \t]*)(?:<([^>\r\n]+)>|([^\r\n()<>]+?))([ \t]*(?:(?:"[^"]*"|'[^']*'|\([^)]*\))[ \t]*)?\))/g;
	let match: RegExpExecArray | null;
	while ((match = mdImageRe.exec(body)) !== null) {
		const from = match.index;
		const to = from + match[0].length;
		if (isRangeOverlapping(from, to, protectedRanges)) {
			continue;
		}
		const prefix = match[1];
		const bracketedUrl = match[2];
		const bareUrl = match[3];
		const suffix = match[4];
		const rawUrl = bracketedUrl ?? bareUrl ?? "";

		// For unbracketed destinations containing a title separator, isolate destination token
		let dest = rawUrl;
		let trailingTitle = "";
		if (bracketedUrl === undefined) {
			const titleSplit = /^(\S+)([ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))$/.exec(
				rawUrl.trimEnd(),
			);
			if (titleSplit) {
				dest = titleSplit[1];
				trailingTitle = titleSplit[2];
			} else {
				dest = rawUrl.trim();
			}
		}

		const rewritten = resolveLocalAssetToFileUrl(
			dest,
			originalDir,
			preserveMarkdownLinks,
		);
		if (rewritten) {
			replacements.push({
				from,
				to,
				text: `${prefix}${rewritten}${trailingTitle}${suffix}`,
			});
		}
	}

	// 4. Rewrite Markdown reference definitions: [label]: ./path/to/asset.png
	const refDefRe =
		/^([ ]{0,3}\[(?:[^\]\\]|\\.)+\]:[ \t]*)(?:<([^>\r\n]+)>|([^\s\r\n]+))/gm;
	while ((match = refDefRe.exec(body)) !== null) {
		const from = match.index;
		const to = from + match[0].length;
		if (isRangeOverlapping(from, to, protectedRanges)) {
			continue;
		}
		const prefix = match[1];
		const rawUrl = match[2] ?? match[3] ?? "";
		const rewritten = resolveLocalAssetToFileUrl(
			rawUrl,
			originalDir,
			preserveMarkdownLinks,
		);
		if (rewritten) {
			replacements.push({
				from,
				to,
				text: `${prefix}${rewritten}`,
			});
		}
	}

	return applyReplacements(body, replacements);
}

function sanitizeFrontMatterForStaging(
	markdown: string,
	originalDir: string,
): { frontMatterBlock: string; body: string; modified: boolean } {
	const cleanedInput = stripLeadingBom(markdown);
	const parsed = parseFrontMatter(cleanedInput);

	if (!parsed.hasFrontMatter || parsed.parseError !== null) {
		return {
			frontMatterBlock: "",
			body: cleanedInput,
			modified: false,
		};
	}

	const originalFmSlice = cleanedInput.slice(
		parsed.rawStartOffset,
		parsed.rawEndOffset,
	);
	const cleanedData: Record<string, unknown> = {};
	let fmChanged = false;

	if (parsed.rawYaml.trim().length === 0) {
		fmChanged = true;
	} else {
		const doc = parseDocument(parsed.rawYaml, { prettyErrors: false });
		const jsValue: unknown = doc.errors.length === 0 ? doc.toJS() : null;

		if (jsValue === null || jsValue === undefined) {
			fmChanged = true;
		} else if (typeof jsValue === "object" && !Array.isArray(jsValue)) {
			const data = jsValue as Record<string, unknown>;
			for (const [key, value] of Object.entries(data)) {
				if (!ALLOWED_KEY_SET.has(key)) {
					cleanedData[key] = value;
					continue;
				}

				if (isBlankFrontMatterValue(value)) {
					fmChanged = true;
					continue;
				}

				if (key === "author") {
					if (Array.isArray(value)) {
						const filtered = value.filter(
							(item) => !isBlankArrayElement(item),
						);
						if (filtered.length !== value.length) {
							fmChanged = true;
						}
						if (filtered.length === 0) {
							fmChanged = true;
							continue;
						}
						cleanedData[key] = filtered;
					} else {
						cleanedData[key] = value;
					}
					continue;
				}

				if (key === "bibliography") {
					if (typeof value === "string") {
						const trimmed = value.trim();
						const resolved = path.isAbsolute(trimmed)
							? trimmed
							: path.resolve(originalDir, trimmed);
						if (resolved !== value) {
							fmChanged = true;
						}
						cleanedData[key] = resolved;
					} else if (Array.isArray(value)) {
						const filtered: unknown[] = [];
						for (const item of value) {
							if (isBlankArrayElement(item)) {
								fmChanged = true;
								continue;
							}
							if (typeof item === "string") {
								const trimmed = item.trim();
								const resolved = path.isAbsolute(trimmed)
									? trimmed
									: path.resolve(originalDir, trimmed);
								if (resolved !== item) {
									fmChanged = true;
								}
								filtered.push(resolved);
							} else {
								filtered.push(item);
							}
						}
						if (filtered.length === 0) {
							fmChanged = true;
							continue;
						}
						cleanedData[key] = filtered;
					} else {
						cleanedData[key] = value;
					}
					continue;
				}

				if (key === "logo" && typeof value === "string") {
					const trimmed = value.trim();
					const resolved =
						trimmed.startsWith("git::") || path.isAbsolute(trimmed)
							? trimmed
							: path.resolve(originalDir, trimmed);
					if (resolved !== value) {
						fmChanged = true;
					}
					cleanedData[key] = resolved;
					continue;
				}

				cleanedData[key] = value;
			}
		} else {
			return {
				frontMatterBlock: originalFmSlice,
				body: parsed.body,
				modified: false,
			};
		}
	}

	if (!fmChanged) {
		return {
			frontMatterBlock: originalFmSlice,
			body: parsed.body,
			modified: false,
		};
	}

	const serializedYaml =
		Object.keys(cleanedData).length === 0
			? "{}"
			: stringify(cleanedData, { lineWidth: 0 }).trimEnd();
	const frontMatterBlock = `---\n${serializedYaml}\n---\n`;

	return {
		frontMatterBlock,
		body: parsed.body,
		modified: true,
	};
}

/**
 * Produces a staged copy of a Markdown document whose front matter is safe for
 * `@pfnet-research/pfpdf` (removing empty/null `pfpdf` keys or converting empty
 * front matter to `{}`) while resolving local relative assets against `originalDir`.
 */
export function sanitizeMarkdownForPfpdfBuild(
	markdown: string,
	options: SanitizeMarkdownOptions,
): SanitizeMarkdownResult {
	const preserveMarkdownLinks = Boolean(options.isFolderScope);
	const fmResult = sanitizeFrontMatterForStaging(markdown, options.originalDir);
	const rewrittenBody = rewriteBodyRelativeAssets(
		fmResult.body,
		options.originalDir,
		preserveMarkdownLinks,
	);
	const nextContent = `${fmResult.frontMatterBlock}${rewrittenBody}`;

	return {
		content: nextContent,
		modified: fmResult.modified || rewrittenBody !== fmResult.body,
	};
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
