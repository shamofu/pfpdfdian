import { t } from "../i18n";
import { isMap, isScalar, parseDocument } from "yaml";
import type {
	DiagnosticItem,
	PfpdfDirection,
	PfpdfPageSizePreset,
	PfpdfTemplatePreset,
} from "./types";

export const PFPDF_TEMPLATE_PRESETS: readonly PfpdfTemplatePreset[] = [
	"default",
	"academic",
	"book",
	"compact",
	"notebook",
	"pfn",
	"technical",
] as const;

export const PFPDF_PAGE_SIZES: readonly PfpdfPageSizePreset[] = [
	"A3",
	"A4",
	"A5",
	"JIS-B4",
	"JIS-B5",
	"ISO-B4",
	"ISO-B5",
	"Letter",
	"Legal",
] as const;

export const PFPDF_DIRECTIONS: readonly PfpdfDirection[] = [
	"ltr",
	"rtl",
	"auto",
] as const;

export const PFPDF_FRONTMATTER_KEYS = [
	"title",
	"author",
	"date",
	"series",
	"template",
	"lang",
	"toc",
	"logo",
	"page_size",
	"confidential",
	"dir",
	"bibliography",
] as const;

export type PfpdfFrontMatterKey = (typeof PFPDF_FRONTMATTER_KEYS)[number];

/**
 * Full set of front matter keys recognized by `@pfnet-research/pfpdf`.
 */
export const PFPDF_ALLOWED_KEYS = [
	"title",
	"author",
	"series",
	"subtitle",
	"date",
	"page_size",
	"confidential",
	"lang",
	"dir",
	"bibliography",
	"template",
	"toc",
	"cover",
	"logo",
	"slides",
	"section_covers",
	"slide_font_size",
] as const;

export type PfpdfAllowedFrontMatterKey = (typeof PFPDF_ALLOWED_KEYS)[number];

export function isBlankFrontMatterValue(value: unknown): boolean {
	return (
		value === undefined ||
		value === null ||
		(typeof value === "string" && value.trim().length === 0)
	);
}

export interface FrontMatterKeyRange {
	/** 1-based line number in the original document. */
	line: number;
	/** 0-based start offset in the original document. */
	from: number;
	/** 0-based end offset in the original document. */
	to: number;
}

export interface PfpdfFrontMatterFields {
	title?: string;
	author?: string;
	date?: string;
	series?: string;
	template?: string;
	lang?: string;
	toc?: boolean;
	logo?: string | false;
	page_size?: string;
	confidential?: boolean;
	dir?: PfpdfDirection;
	bibliography?: string[];
}

export interface FrontMatterParseError {
	message: string;
	line: number;
	from: number;
	to: number;
}

export interface ParsedFrontMatter {
	hasFrontMatter: boolean;
	rawYaml: string;
	rawStartOffset: number;
	rawEndOffset: number;
	yamlStartOffset: number;
	yamlEndOffset: number;
	/** 1-based line number where the Markdown body begins. */
	bodyStartLine: number;
	body: string;
	data: Record<string, unknown>;
	fields: PfpdfFrontMatterFields;
	keyRanges: Record<string, FrontMatterKeyRange>;
	parseError: FrontMatterParseError | null;
}

export interface FrontMatterValidationContext {
	filePath: string;
	isEligible: boolean;
	isNonFirstInFolder: boolean;
	bibliographyExists?: (relPath: string) => boolean;
}

const TEMPLATE_PRESET_SET = new Set<string>(PFPDF_TEMPLATE_PRESETS);
const PAGE_SIZE_SET = new Set<string>(PFPDF_PAGE_SIZES);
const DIRECTION_SET = new Set<string>(PFPDF_DIRECTIONS);

const CSS_LENGTH_TOKEN = "(?:\\d+(?:\\.\\d+)?)(?:mm|cm|in|pt|pc|px)";
const CSS_PAGE_SIZE_RE = new RegExp(
	`^${CSS_LENGTH_TOKEN}(?:\\s+${CSS_LENGTH_TOKEN})?$`,
	"i",
);

function offsetToLine(text: string, offset: number): number {
	const clamped = Math.max(0, Math.min(offset, text.length));
	let line = 1;
	for (let i = 0; i < clamped; i++) {
		if (text.charCodeAt(i) === 10) {
			line++;
		}
	}
	return line;
}

function emptyParsedFrontMatter(markdown: string): ParsedFrontMatter {
	return {
		hasFrontMatter: false,
		rawYaml: "",
		rawStartOffset: 0,
		rawEndOffset: 0,
		yamlStartOffset: 0,
		yamlEndOffset: 0,
		bodyStartLine: 1,
		body: markdown,
		data: {},
		fields: {},
		keyRanges: {},
		parseError: null,
	};
}

function extractFields(data: Record<string, unknown>): PfpdfFrontMatterFields {
	const fields: PfpdfFrontMatterFields = {};

	if (typeof data.title === "string" && data.title.trim().length > 0) {
		fields.title = data.title;
	}
	if (typeof data.author === "string" && data.author.trim().length > 0) {
		fields.author = data.author;
	}
	if (typeof data.date === "string" && data.date.trim().length > 0) {
		fields.date = data.date;
	} else if (typeof data.date === "number") {
		fields.date = String(data.date);
	} else if (data.date instanceof Date && !Number.isNaN(data.date.getTime())) {
		fields.date = data.date.toISOString().slice(0, 10);
	}
	if (typeof data.series === "string" && data.series.trim().length > 0) {
		fields.series = data.series;
	}
	if (typeof data.template === "string" && data.template.trim().length > 0) {
		fields.template = data.template;
	}
	if (typeof data.lang === "string" && data.lang.trim().length > 0) {
		fields.lang = data.lang;
	}
	if (typeof data.toc === "boolean") {
		fields.toc = data.toc;
	}
	if (data.logo === false) {
		fields.logo = false;
	} else if (typeof data.logo === "string" && data.logo.trim().length > 0) {
		fields.logo = data.logo;
	}
	if (typeof data.page_size === "string" && data.page_size.trim().length > 0) {
		fields.page_size = data.page_size;
	}
	if (typeof data.confidential === "boolean") {
		fields.confidential = data.confidential;
	}
	if (typeof data.dir === "string" && DIRECTION_SET.has(data.dir)) {
		fields.dir = data.dir as PfpdfDirection;
	}
	if (typeof data.bibliography === "string") {
		const trimmed = data.bibliography.trim();
		if (trimmed.length > 0) {
			fields.bibliography = [trimmed];
		}
	} else if (Array.isArray(data.bibliography)) {
		const paths = data.bibliography
			.filter((item): item is string => typeof item === "string")
			.map((item) => item.trim())
			.filter((item) => item.length > 0);
		if (paths.length > 0) {
			fields.bibliography = paths;
		}
	}

	return fields;
}

export function isValidTemplateValue(value: string): boolean {
	return TEMPLATE_PRESET_SET.has(value);
}

/** Chapters are supplied in pfPDF filename order. Blank properties are omitted during PDF staging. */
export function mergeFolderFrontMatter(chapters: readonly ParsedFrontMatter[]): ParsedFrontMatter {
	const primary = chapters.find(chapter => chapter.hasFrontMatter) ?? emptyParsedFrontMatter("");
	const values = new Map<string, unknown>();
	for (const chapter of chapters) {
		for (const key of PFPDF_ALLOWED_KEYS) {
			const value = chapter.data[key];
			if (!values.has(key) && !isBlankFrontMatterValue(value)) values.set(key, value);
		}
	}
	const data: Record<string, unknown> = Object.fromEntries(values);
	return { ...primary, data, fields: extractFields(data) };
}

export function isValidPageSizeValue(value: string): boolean {
	const trimmed = value.trim();
	if (trimmed.length === 0) {
		return false;
	}
	if (PAGE_SIZE_SET.has(trimmed)) {
		return true;
	}
	const orientedMatch = /^(\S+)\s+(portrait|landscape)$/i.exec(trimmed);
	if (orientedMatch && PAGE_SIZE_SET.has(orientedMatch[1])) {
		return true;
	}
	if (CSS_PAGE_SIZE_RE.test(trimmed)) {
		const nums = trimmed.match(/\d+(?:\.\d+)?/g) ?? [];
		return nums.length > 0 && nums.every((n) => Number.parseFloat(n) > 0);
	}
	return false;
}

export function parseFrontMatter(markdown: string): ParsedFrontMatter {
	const startOffset = markdown.startsWith("\uFEFF") ? 1 : 0;
	const openMatch = /^---[ \t]*(?:\r\n|\n)/.exec(markdown.slice(startOffset));
	if (!openMatch) {
		return emptyParsedFrontMatter(markdown);
	}

	const yamlStartOffset = startOffset + openMatch[0].length;
	let pos = yamlStartOffset;
	let currentLine = 2;
	let foundClose = false;
	let yamlEndOffset = yamlStartOffset;
	let rawEndOffset = markdown.length;
	let bodyStartLine = 2;

	while (pos <= markdown.length) {
		const lfIndex = markdown.indexOf("\n", pos);
		const lineEnd = lfIndex === -1 ? markdown.length : lfIndex;
		const nextPos = lfIndex === -1 ? markdown.length + 1 : lfIndex + 1;
		const lineNoCr =
			lineEnd > pos && markdown.charCodeAt(lineEnd - 1) === 13
				? markdown.slice(pos, lineEnd - 1)
				: markdown.slice(pos, lineEnd);

		if (/^(?:---|\.\.\.)[ \t]*$/.test(lineNoCr)) {
			foundClose = true;
			yamlEndOffset = pos;
			if (
				yamlEndOffset > yamlStartOffset &&
				markdown.charCodeAt(yamlEndOffset - 1) === 10
			) {
				yamlEndOffset--;
				if (
					yamlEndOffset > yamlStartOffset &&
					markdown.charCodeAt(yamlEndOffset - 1) === 13
				) {
					yamlEndOffset--;
				}
			}
			rawEndOffset = lfIndex === -1 ? markdown.length : lfIndex + 1;
			bodyStartLine = currentLine + 1;
			break;
		}

		if (lfIndex === -1) {
			break;
		}
		pos = nextPos;
		currentLine++;
	}

	if (!foundClose) {
		return emptyParsedFrontMatter(markdown);
	}

	const rawYaml = markdown.slice(yamlStartOffset, yamlEndOffset);
	const body = markdown.slice(rawEndOffset);
	const keyRanges: Record<string, FrontMatterKeyRange> = {};

	if (rawYaml.trim().length === 0) {
		return {
			hasFrontMatter: true,
			rawYaml,
			rawStartOffset: startOffset,
			rawEndOffset,
			yamlStartOffset,
			yamlEndOffset,
			bodyStartLine,
			body,
			data: {},
			fields: {},
			keyRanges,
			parseError: null,
		};
	}

	const doc = parseDocument(rawYaml, { prettyErrors: false });

	if (doc.errors.length > 0) {
		const firstErr = doc.errors[0];
		const relFrom = firstErr.pos?.[0] ?? 0;
		const relTo = firstErr.pos?.[1] ?? relFrom;
		const absFrom = yamlStartOffset + relFrom;
		const absTo = Math.max(absFrom, yamlStartOffset + relTo);
		return {
			hasFrontMatter: true,
			rawYaml,
			rawStartOffset: startOffset,
			rawEndOffset,
			yamlStartOffset,
			yamlEndOffset,
			bodyStartLine,
			body,
			data: {},
			fields: {},
			keyRanges,
			parseError: {
				message: t("Invalid YAML in front matter: {message}", "フロントマターの YAML に誤りがあります。{message}", { message: firstErr.message }),
				line: offsetToLine(markdown, absFrom),
				from: absFrom,
				to: absTo,
			},
		};
	}

	const contents = doc.contents;
	if (contents && isMap(contents)) {
		for (const item of contents.items) {
			if (isScalar(item.key) && item.key.value != null) {
				const keyName = String(item.key.value);
				const keyRange = item.key.range;
				const valRange =
					item.value && typeof item.value === "object" && "range" in item.value
						? (item.value.range as [number, number, number] | null | undefined)
						: null;

				if (keyRange) {
					const absFrom = yamlStartOffset + keyRange[0];
					const relEnd = valRange ? valRange[1] : keyRange[1];
					const absTo = Math.max(absFrom, yamlStartOffset + relEnd);
					keyRanges[keyName] = {
						line: offsetToLine(markdown, absFrom),
						from: absFrom,
						to: absTo,
					};
				}
			}
		}
	}

	const jsValue: unknown = doc.toJS();
	if (jsValue !== null && jsValue !== undefined) {
		if (typeof jsValue !== "object" || Array.isArray(jsValue)) {
			return {
				hasFrontMatter: true,
				rawYaml,
				rawStartOffset: startOffset,
				rawEndOffset,
				yamlStartOffset,
				yamlEndOffset,
				bodyStartLine,
				body,
				data: {},
				fields: {},
				keyRanges,
				parseError: {
					message: t("Front matter must be a YAML key-value mapping.", "フロントマターには YAML のキーと値の組を指定してください。"),
					line: offsetToLine(markdown, yamlStartOffset),
					from: yamlStartOffset,
					to: Math.max(yamlStartOffset, yamlEndOffset),
				},
			};
		}
	}

	const data = (jsValue ?? {}) as Record<string, unknown>;
	return {
		hasFrontMatter: true,
		rawYaml,
		rawStartOffset: startOffset,
		rawEndOffset,
		yamlStartOffset,
		yamlEndOffset,
		bodyStartLine,
		body,
		data,
		fields: extractFields(data),
		keyRanges,
		parseError: null,
	};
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
		if (
			typeof data.template !== "string" ||
			!isValidTemplateValue(data.template)
		) {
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
		if (typeof data.dir !== "string" || !DIRECTION_SET.has(data.dir)) {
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
