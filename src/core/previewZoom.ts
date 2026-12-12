export type PreviewMode = "live" | "pdf";

/** Numeric zoom uses CSS pixels per CSS pixel at 100%. */
export type PreviewZoom = "fit-width" | "fit-content" | number;

/** Horizontal edges of the printable content, expressed as fractions of paper width. */
export interface PageContentBox {
	left: number;
	right: number;
}

export interface PreviewContentLayout {
	body: PageContentBox;
	first?: PageContentBox;
	alternateBody?: PageContentBox;
	/** Physical paper dimensions in unscaled CSS pixels. */
	pageWidth: number;
	pageHeight: number;
}

export interface PreviewPageState {
	currentPage: number;
	pageCount: number;
	effectiveScale: number;
	contentFitFallback?: string;
}

const ZOOM_STEPS = [0.1, 0.125, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2];

export function stepPreviewZoom(currentScale: number, direction: -1 | 1): number {
	if (direction === 1) {
		return ZOOM_STEPS.find((step) => step > currentScale + 0.0001) ?? 2;
	}
	for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
		if (ZOOM_STEPS[i] < currentScale - 0.0001) return ZOOM_STEPS[i];
	}
	return 0.1;
}

export function parsePreviewZoomPercent(text: string): number | null {
	const value = text.trim().replace(/%$/, "").trim();
	if (!/^\d+(?:\.\d+)?$/.test(value)) return null;
	const percent = Number(value);
	return percent >= 10 && percent <= 200 ? percent / 100 : null;
}
