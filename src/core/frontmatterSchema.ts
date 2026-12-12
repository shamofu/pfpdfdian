import type { PfpdfDirection } from "./frontmatterPresets";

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
