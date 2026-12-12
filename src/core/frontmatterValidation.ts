import { t } from "../i18n";
import {
	isPageSizePreset,
	isPfpdfDirection,
	isValidTemplateValue,
	PFPDF_DIRECTIONS,
	PFPDF_PAGE_SIZES,
	PFPDF_TEMPLATE_PRESETS,
} from "./frontmatterPresets";
import type { DiagnosticItem } from "./types";
import { isBlankFrontMatterValue } from "./frontmatterSchema";
import type { FrontMatterKeyRange, ParsedFrontMatter } from "./frontmatter";

export interface FrontMatterValidationContext {
	filePath: string;
	isEligible: boolean;
	isNonFirstInFolder: boolean;
	bibliographyExists?: (relPath: string) => boolean;
}

const CSS_LENGTH_TOKEN = "(?:\\d+(?:\\.\\d+)?)(?:mm|cm|in|pt|pc|px)";
const CSS_PAGE_SIZE_RE = new RegExp(
	`^${CSS_LENGTH_TOKEN}(?:\\s+${CSS_LENGTH_TOKEN})?$`,
	"i",
);

export function isValidPageSizeValue(value: string): boolean {
	const trimmed = value.trim();
	if (trimmed.length === 0) {
		return false;
	}
	if (isPageSizePreset(trimmed)) {
		return true;
	}
	const orientedMatch = /^(\S+)\s+(portrait|landscape)$/i.exec(trimmed);
	if (orientedMatch && isPageSizePreset(orientedMatch[1])) {
		return true;
	}
	if (CSS_PAGE_SIZE_RE.test(trimmed)) {
		const nums = trimmed.match(/\d+(?:\.\d+)?/g) ?? [];
		return nums.length > 0 && nums.every((n) => Number.parseFloat(n) > 0);
	}
	return false;
}

function getKeyRange(
	parsed: ParsedFrontMatter,
	key: string,
): FrontMatterKeyRange {
	const found = parsed.keyRanges[key];
	if (found) {
		return found;
	}
	return {
		line: 1,
		from: parsed.rawStartOffset,
		to: parsed.hasFrontMatter ? parsed.rawStartOffset + 3 : 0,
	};
}

export function validateFrontMatter(
	parsed: ParsedFrontMatter,
	ctx: FrontMatterValidationContext,
): DiagnosticItem[] {
	if (!ctx.isEligible) {
		return [];
	}

	const diagnostics: DiagnosticItem[] = [];

	if (parsed.parseError) {
		diagnostics.push({
			severity: "error",
			source: "frontmatter",
			message: parsed.parseError.message,
			line: parsed.parseError.line,
			from: parsed.parseError.from,
			to: parsed.parseError.to,
			filePath: ctx.filePath,
		});
		return diagnostics;
	}

	const { data } = parsed;

	// title (recommended in pfpdf)
	const missingTitle = isBlankFrontMatterValue(data.title);
	if (!ctx.isNonFirstInFolder && missingTitle) {
		const range = getKeyRange(parsed, "title");
		diagnostics.push({
			severity: "warning",
			source: "frontmatter",
			message: t("Missing 'title' in pfpdf front matter.", "pfpdf のフロントマターに title がありません。"),
			line: range.line,
			from: range.from,
			to: range.to,
			filePath: ctx.filePath,
		});
	} else if (!missingTitle && typeof data.title !== "string") {
		const range = getKeyRange(parsed, "title");
		diagnostics.push({
			severity: "error",
			source: "frontmatter",
			message: t("'title' must be a string.", "title には文字列を指定してください。"),
			line: range.line,
			from: range.from,
			to: range.to,
			filePath: ctx.filePath,
		});
	}

	// author, series, lang
	for (const stringKey of ["author", "series", "lang"] as const) {
		const value = data[stringKey];
		if (value !== undefined && value !== null && typeof value !== "string") {
			const range = getKeyRange(parsed, stringKey);
			diagnostics.push({
				severity: "error",
				source: "frontmatter",
				message: t("'{key}' must be a string.", "{key} には文字列を指定してください。", { key: stringKey }),
				line: range.line,
				from: range.from,
				to: range.to,
				filePath: ctx.filePath,
			});
		}
	}

	// date
	if (data.date !== undefined && data.date !== null) {
		const validDate =
			typeof data.date === "string" ||
			typeof data.date === "number" ||
			data.date instanceof Date;
		if (!validDate) {
			const range = getKeyRange(parsed, "date");
			diagnostics.push({
				severity: "error",
				source: "frontmatter",
				message: t("'date' must be a string.", "date には文字列を指定してください。"),
				line: range.line,
				from: range.from,
				to: range.to,
				filePath: ctx.filePath,
			});
		}
	}

	// template
	if (!isBlankFrontMatterValue(data.template)) {
		const range = getKeyRange(parsed, "template");
		if (!isValidTemplateValue(data.template)) {
			diagnostics.push({
				severity: "error",
				source: "frontmatter",
				message: t("The 'template' property accepts a bundled preset ({presets}). Select a local directory from the preview header or configure a Git template in plugin settings.", "template には付属のプリセット（{presets}）を指定できます。ローカルのフォルダーはプレビュー上部で、Git テンプレートはプラグイン設定で選んでください。", { presets: PFPDF_TEMPLATE_PRESETS.join(", ") }),
				line: range.line,
				from: range.from,
				to: range.to,
				filePath: ctx.filePath,
			});
		}
	}

	// page_size
	if (!isBlankFrontMatterValue(data.page_size)) {
		const range = getKeyRange(parsed, "page_size");
		if (
			typeof data.page_size !== "string" ||
			!isValidPageSizeValue(data.page_size)
		) {
			diagnostics.push({
				severity: "error",
				source: "frontmatter",
				message: t("Invalid 'page_size' value. Use a preset ({sizes}) or explicit CSS dimensions (e.g. \"210mm 297mm\").", "page_size の値に誤りがあります。プリセット（{sizes}）か、CSS の単位を付けた寸法（例 210mm 297mm）を指定してください。", { sizes: PFPDF_PAGE_SIZES.join(", ") }),
				line: range.line,
				from: range.from,
				to: range.to,
				filePath: ctx.filePath,
			});
		}
	}

	// dir
	if (!isBlankFrontMatterValue(data.dir)) {
		const range = getKeyRange(parsed, "dir");
		if (!isPfpdfDirection(data.dir)) {
			diagnostics.push({
				severity: "error",
				source: "frontmatter",
				message: t("Invalid 'dir' value. Expected one of: {directions}.", "dir の値に誤りがあります。{directions} のいずれかを指定してください。", { directions: PFPDF_DIRECTIONS.join(", ") }),
				line: range.line,
				from: range.from,
				to: range.to,
				filePath: ctx.filePath,
			});
		}
	}

	// toc, confidential
	for (const boolKey of ["toc", "confidential"] as const) {
		if (
			!isBlankFrontMatterValue(data[boolKey]) &&
			typeof data[boolKey] !== "boolean"
		) {
			const range = getKeyRange(parsed, boolKey);
			diagnostics.push({
				severity: "error",
				source: "frontmatter",
				message: t("'{key}' must be a boolean (true or false).", "{key} には真偽値（true または false）を指定してください。", { key: boolKey }),
				line: range.line,
				from: range.from,
				to: range.to,
				filePath: ctx.filePath,
			});
		}
	}

	// logo (path string or false)
	if (!isBlankFrontMatterValue(data.logo)) {
		const validLogo =
			data.logo === false ||
			(typeof data.logo === "string" && data.logo.trim().length > 0);
		if (!validLogo) {
			const range = getKeyRange(parsed, "logo");
			diagnostics.push({
				severity: "error",
				source: "frontmatter",
				message: t("'logo' must be a non-empty file path string or false.", "logo には空でないファイルパスか false を指定してください。"),
				line: range.line,
				from: range.from,
				to: range.to,
				filePath: ctx.filePath,
			});
		}
	}

	// bibliography (path string or string[])
	if (!isBlankFrontMatterValue(data.bibliography)) {
		const range = getKeyRange(parsed, "bibliography");
		const bibPaths: string[] = [];
		let invalidBib = false;

		if (typeof data.bibliography === "string") {
			const trimmed = data.bibliography.trim();
			if (trimmed.length > 0) {
				bibPaths.push(trimmed);
			}
		} else if (Array.isArray(data.bibliography)) {
			if (data.bibliography.length === 0) {
				invalidBib = true;
			} else {
				for (const entry of data.bibliography) {
					if (isBlankFrontMatterValue(entry)) {
						continue;
					}
					if (typeof entry !== "string") {
						invalidBib = true;
					} else {
						bibPaths.push(entry.trim());
					}
				}
			}
		} else {
			invalidBib = true;
		}

		if (invalidBib) {
			diagnostics.push({
				severity: "error",
				source: "frontmatter",
				message:
					t("'bibliography' must be a non-empty path string or an array of path strings.", "bibliography には空でないパス文字列か、パス文字列の配列を指定してください。"),
				line: range.line,
				from: range.from,
				to: range.to,
				filePath: ctx.filePath,
			});
		} else if (ctx.bibliographyExists) {
			for (const bibPath of bibPaths) {
				if (!ctx.bibliographyExists(bibPath)) {
					diagnostics.push({
						severity: "warning",
						source: "frontmatter",
						message: t("Bibliography file not found: \"{path}\".", "参考文献ファイル「{path}」が見つかりません。", { path: bibPath }),
						line: range.line,
						from: range.from,
						to: range.to,
						filePath: ctx.filePath,
					});
				}
			}
		}
	}

	return diagnostics;
}
