import { t } from "../i18n";
import { isMap, isScalar, parseDocument } from "yaml";
import { isPfpdfDirection } from "./frontmatterPresets";
import { PFPDF_ALLOWED_KEYS, isBlankFrontMatterValue, type PfpdfFrontMatterFields } from "./frontmatterSchema";

export interface FrontMatterKeyRange {
	/** 1-based line number in the original document. */
	line: number;
	/** 0-based start offset in the original document. */
	from: number;
	/** 0-based end offset in the original document. */
	to: number;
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
	if (isPfpdfDirection(data.dir)) {
		fields.dir = data.dir;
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
