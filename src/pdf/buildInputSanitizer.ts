import * as path from "node:path";
import { parseDocument, stringify } from "yaml";
import { PFPDF_ALLOWED_KEYS, isBlankFrontMatterValue } from "../core/frontmatterSchema";
import { parseFrontMatter } from "../core/frontmatter";
import { rewriteBodyRelativeAssets } from "./buildAssets";

const ALLOWED_KEY_SET = new Set<string>(PFPDF_ALLOWED_KEYS);
const ARRAY_SANITIZE_KEYS = new Set<string>(["author", "bibliography"]);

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

function stripLeadingBom(text: string): string {
	return text.startsWith("\uFEFF") ? text.slice(1) : text;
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
				value.some(isBlankFrontMatterValue)
			) {
				return true;
			}
		}
	}

	return false;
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
							(item) => !isBlankFrontMatterValue(item),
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
							if (isBlankFrontMatterValue(item)) {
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
