import { t } from "../i18n";
import {
	DEFAULT_PFPDF_DIRECTION,
	DEFAULT_PFPDF_PAGE_SIZE,
	DEFAULT_PFPDF_TEMPLATE,
	PFPDF_DIRECTIONS,
	PFPDF_PAGE_SIZES,
	PFPDF_TEMPLATE_PRESETS,
} from "../core/frontmatterPresets";

export type PfpdfFrontMatterKeyType =
	| "string"
	| "boolean"
	| "enum"
	| "string-or-array"
	| "string-or-false";

export interface PfpdfFrontMatterKeySpec {
	key: string;
	description: () => string;
	type: PfpdfFrontMatterKeyType;
	enumValues?: readonly string[];
	defaultValue?: string;
}

function defaultFirst<T>(values: readonly T[], defaultValue: NoInfer<T>): readonly T[] {
	return [defaultValue, ...values.filter(value => value !== defaultValue)];
}

export const PFPDF_TEMPLATE_OPTIONS = PFPDF_TEMPLATE_PRESETS;
export const PFPDF_PAGE_SIZE_OPTIONS = defaultFirst(PFPDF_PAGE_SIZES, DEFAULT_PFPDF_PAGE_SIZE);
export const PFPDF_DIR_OPTIONS = defaultFirst(PFPDF_DIRECTIONS, DEFAULT_PFPDF_DIRECTION);

export const PFPDF_FM_KEY_SPECS: readonly PfpdfFrontMatterKeySpec[] = [
	{
		key: "title",
		description: () => t("Document cover title (supports <br> line breaks)", "表紙のタイトル（<br> で改行）"),
		type: "string",
	},
	{
		key: "author",
		description: () => t("Document author name(s)", "文書の著者名"),
		type: "string",
	},
	{
		key: "date",
		description: () => t("Publication or revision date", "公開日または改訂日"),
		type: "string",
	},
	{
		key: "series",
		description: () => t("Document series or report label", "文書のシリーズ名または報告書名"),
		type: "string",
	},
	{
		key: "template",
		description: () => t("Bundled pfpdf template preset", "pfpdf に付属するテンプレート"),
		type: "enum",
		enumValues: PFPDF_TEMPLATE_OPTIONS,
		defaultValue: DEFAULT_PFPDF_TEMPLATE,
	},
	{
		key: "page_size",
		description: () => t("Page size preset or explicit CSS dimensions (e.g. 210mm 297mm)", "用紙サイズのプリセットまたは CSS で指定する寸法（例 210mm 297mm）"),
		type: "enum",
		enumValues: PFPDF_PAGE_SIZE_OPTIONS,
		defaultValue: DEFAULT_PFPDF_PAGE_SIZE,
	},
	{
		key: "lang",
		description: () => t("BCP 47 document language tag", "文書の言語を示す BCP 47 タグ"),
		type: "enum",
		enumValues: ["ja", "en", "en-US", "zh", "ko"],
		defaultValue: "ja",
	},
	{
		key: "dir",
		description: () => t("Document text direction", "文書の書字方向"),
		type: "enum",
		enumValues: PFPDF_DIR_OPTIONS,
		defaultValue: DEFAULT_PFPDF_DIRECTION,
	},
	{
		key: "toc",
		description: () => t("Generate automatic table of contents", "目次を自動生成する"),
		type: "boolean",
		enumValues: ["true", "false"],
		defaultValue: "true",
	},
	{
		key: "confidential",
		description: () => t("Display confidential watermark/badge", "機密文書を示す透かしやバッジを表示する"),
		type: "boolean",
		enumValues: ["true", "false"],
		defaultValue: "false",
	},
	{
		key: "logo",
		description: () => t("Cover logo image path or false to hide", "表紙のロゴ画像のパス（false で非表示）"),
		type: "string-or-false",
		enumValues: ["false"],
	},
	{
		key: "bibliography",
		description: () => t("BibTeX .bib file path or list of paths for \\cite{}", "\\cite{} で使う BibTeX ファイルのパスまたはパスのリスト"),
		type: "string-or-array",
	},
];
