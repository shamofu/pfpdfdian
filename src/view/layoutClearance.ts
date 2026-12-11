export interface RectLike {
	top: number;
	right: number;
	bottom: number;
	left: number;
	width: number;
	height: number;
}

/** Minimum breathing gap above an overlapping fixed Obsidian status bar (matches --size-4-1). */
export const STATUS_BAR_CLEARANCE_GAP_PX = 4;

/** Maximum fraction of the view height that may be reserved for status-bar clearance. */
const MAX_CLEARANCE_RATIO = 0.35;

/**
 * Computes how many pixels of bottom padding the preview view needs so that
 * bottom-anchored controls (BottomDrawer header & body) stay completely clear
 * of Obsidian's fixed `.status-bar`.
 *
 * Returns `null` when the view itself has no laid-out box yet (caller should
 * keep the CSS fallback value rather than overwriting with `0px`).
 */
export function computeStatusBarClearance(
	viewRect: RectLike,
	statusBarRect: RectLike | null,
	gapPx: number = STATUS_BAR_CLEARANCE_GAP_PX,
): number | null {
	if (
		!Number.isFinite(viewRect.width) ||
		!Number.isFinite(viewRect.height) ||
		viewRect.width <= 0 ||
		viewRect.height <= 0
	) {
		return null;
	}
	if (
		!statusBarRect ||
		!Number.isFinite(statusBarRect.width) ||
		!Number.isFinite(statusBarRect.height) ||
		statusBarRect.width <= 0 ||
		statusBarRect.height <= 0
	) {
		return 0;
	}

	const horizontalOverlap =
		Math.min(viewRect.right, statusBarRect.right) -
		Math.max(viewRect.left, statusBarRect.left);
	if (horizontalOverlap <= 0) {
		return 0;
	}

	// Ignore overlays that do not intersect the vertical span of this view
	if (
		statusBarRect.top >= viewRect.bottom ||
		statusBarRect.bottom <= viewRect.top
	) {
		return 0;
	}

	const verticalOverlap = viewRect.bottom - statusBarRect.top;
	if (verticalOverlap <= 0) {
		return 0;
	}

	const safeGap = Number.isFinite(gapPx)
		? Math.max(0, Math.ceil(gapPx))
		: STATUS_BAR_CLEARANCE_GAP_PX;
	const maxAllowed = Math.max(
		0,
		Math.floor(viewRect.height * MAX_CLEARANCE_RATIO),
	);
	return Math.min(Math.ceil(verticalOverlap) + safeGap, maxAllowed);
}
