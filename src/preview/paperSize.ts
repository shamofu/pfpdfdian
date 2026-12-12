import { DEFAULT_PFPDF_PAGE_SIZE, type PfpdfPageSizePreset } from "../core/frontmatterPresets";

export interface PageDimensions {
	width: string;
	height: string;
	widthMm: number;
	heightMm: number;
	label: string;
}

type PresetPageSizes = {
	[Size in PfpdfPageSizePreset as Lowercase<Size>]: PageDimensions & { label: Size };
};

const STANDARD_PAGE_SIZES: Record<string, PageDimensions> = {
	a3: { label: "A3", width: "297mm", height: "420mm", widthMm: 297, heightMm: 420 },
	a4: { label: "A4", width: "210mm", height: "297mm", widthMm: 210, heightMm: 297 },
	a5: { label: "A5", width: "148mm", height: "210mm", widthMm: 148, heightMm: 210 },
	"jis-b4": { label: "JIS-B4", width: "257mm", height: "364mm", widthMm: 257, heightMm: 364 },
	"jis-b5": { label: "JIS-B5", width: "182mm", height: "257mm", widthMm: 182, heightMm: 257 },
	"iso-b4": { label: "ISO-B4", width: "250mm", height: "353mm", widthMm: 250, heightMm: 353 },
	"iso-b5": { label: "ISO-B5", width: "176mm", height: "250mm", widthMm: 176, heightMm: 250 },
	letter: { label: "Letter", width: "8.5in", height: "11in", widthMm: 215.9, heightMm: 279.4 },
	legal: { label: "Legal", width: "8.5in", height: "14in", widthMm: 215.9, heightMm: 355.6 },
} satisfies PresetPageSizes;

const DEFAULT_PAGE_DIMENSIONS = STANDARD_PAGE_SIZES[DEFAULT_PFPDF_PAGE_SIZE.toLowerCase()];

const CSS_LENGTH_RE = /^(\d+(?:\.\d+)?)(mm|cm|in|pt|px)$/i;

function toMillimeters(value: number, unit: string): number {
	switch (unit.toLowerCase()) {
		case "mm":
			return value;
		case "cm":
			return value * 10;
		case "in":
			return value * 25.4;
		case "pt":
			return (value * 25.4) / 72;
		case "px":
			return (value * 25.4) / 96;
		default:
			return value;
	}
}

export function resolvePageDimensions(pageSize: string): PageDimensions {
	const trimmed = (pageSize ?? "").trim();
	if (!trimmed) {
		return { ...DEFAULT_PAGE_DIMENSIONS };
	}

	const parts = trimmed.split(/\s+/);
	const firstLower = parts[0].toLowerCase();
	const preset = STANDARD_PAGE_SIZES[firstLower];
	if (preset) {
		const secondLower = parts[1]?.toLowerCase();
		if (secondLower === "landscape") {
			return {
				label: `${preset.label} landscape`,
				width: preset.height,
				height: preset.width,
				widthMm: preset.heightMm,
				heightMm: preset.widthMm,
			};
		}
		return { ...preset };
	}

	if (parts.length === 2) {
		const wMatch = CSS_LENGTH_RE.exec(parts[0]);
		const hMatch = CSS_LENGTH_RE.exec(parts[1]);
		if (wMatch && hMatch) {
			const wVal = Number.parseFloat(wMatch[1]);
			const hVal = Number.parseFloat(hMatch[1]);
			const wUnit = wMatch[2].toLowerCase();
			const hUnit = hMatch[2].toLowerCase();
			if (wVal > 0 && hVal > 0) {
				const width = `${wMatch[1]}${wUnit}`;
				const height = `${hMatch[1]}${hUnit}`;
				return {
					label: `${width} ${height}`,
					width,
					height,
					widthMm: Math.round(toMillimeters(wVal, wUnit) * 10) / 10,
					heightMm: Math.round(toMillimeters(hVal, hUnit) * 10) / 10,
				};
			}
		}
	}

	return { ...DEFAULT_PAGE_DIMENSIONS };
}
