export const DEFAULT_PFPDF_TEMPLATE = "default";
export const DEFAULT_PFPDF_PAGE_SIZE = "A4";
export const DEFAULT_PFPDF_DIRECTION = "auto";

export const PFPDF_TEMPLATE_PRESETS = [
	DEFAULT_PFPDF_TEMPLATE,
	"academic",
	"book",
	"compact",
	"notebook",
	"pfn",
	"technical",
] as const;

export const PFPDF_PAGE_SIZES = [
	"A3",
	DEFAULT_PFPDF_PAGE_SIZE,
	"A5",
	"JIS-B4",
	"JIS-B5",
	"ISO-B4",
	"ISO-B5",
	"Letter",
	"Legal",
] as const;

export const PFPDF_DIRECTIONS = ["ltr", "rtl", DEFAULT_PFPDF_DIRECTION] as const;

export type PfpdfTemplatePreset = (typeof PFPDF_TEMPLATE_PRESETS)[number];
export type PfpdfPageSizePreset = (typeof PFPDF_PAGE_SIZES)[number];
export type PfpdfDirection = (typeof PFPDF_DIRECTIONS)[number];

export function defaultPageSize(slides: boolean): string {
	return slides ? "960pt 540pt" : DEFAULT_PFPDF_PAGE_SIZE;
}

export function isValidTemplateValue(value: unknown): value is PfpdfTemplatePreset {
	return PFPDF_TEMPLATE_PRESETS.some(preset => preset === value);
}

export function isPageSizePreset(value: unknown): value is PfpdfPageSizePreset {
	return PFPDF_PAGE_SIZES.some(size => size === value);
}

export function isPfpdfDirection(value: unknown): value is PfpdfDirection {
	return PFPDF_DIRECTIONS.some(direction => direction === value);
}
