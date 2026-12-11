import { describe, expect, it } from "vitest";
import {
	type RectLike,
	STATUS_BAR_CLEARANCE_GAP_PX,
	computeStatusBarClearance,
} from "../../src/view/layoutClearance";

function rect(
	left: number,
	top: number,
	width: number,
	height: number,
): RectLike {
	return {
		left,
		top,
		right: left + width,
		bottom: top + height,
		width,
		height,
	};
}

describe("computeStatusBarClearance", () => {
	it("computes clearance when English .status-bar spans the full width of a right split pane", () => {
		// Right split pane from x=640..1280, y=40..800
		const viewRect = rect(640, 40, 640, 760);
		// Wide English status bar extending past the left edge of the right pane
		const statusBarRect = rect(580, 772, 700, 28);

		expect(computeStatusBarClearance(viewRect, statusBarRect)).toBe(
			28 + STATUS_BAR_CLEARANCE_GAP_PX,
		);
	});

	it("computes clearance when Japanese .status-bar overlaps only the right half of a right split pane", () => {
		const viewRect = rect(640, 40, 640, 760);
		// Narrower Japanese status bar covering only the right portion of the pane
		const statusBarRect = rect(960, 771, 320, 29);

		expect(computeStatusBarClearance(viewRect, statusBarRect)).toBe(
			29 + STATUS_BAR_CLEARANCE_GAP_PX,
		);
	});

	it("returns 0 when the preview pane is in a left vertical split with no horizontal overlap", () => {
		const leftViewRect = rect(44, 40, 596, 760);
		const statusBarRect = rect(900, 772, 380, 28);

		expect(computeStatusBarClearance(leftViewRect, statusBarRect)).toBe(0);
	});

	it("returns 0 when view and status bar only touch horizontally without overlapping", () => {
		const leftViewRect = rect(0, 40, 900, 760);
		const statusBarRect = rect(900, 772, 380, 28);

		expect(computeStatusBarClearance(leftViewRect, statusBarRect)).toBe(0);
	});

	it("returns 0 when the preview pane is in an upper horizontal split above the status bar", () => {
		const upperViewRect = rect(640, 40, 640, 360);
		const statusBarRect = rect(900, 772, 380, 28);

		expect(computeStatusBarClearance(upperViewRect, statusBarRect)).toBe(0);
	});

	it("returns 0 for a docked (non-overlapping) status bar flush below the view", () => {
		const viewRect = rect(640, 40, 640, 732);
		const dockedStatusBarRect = rect(640, 772, 640, 28);

		expect(computeStatusBarClearance(viewRect, dockedStatusBarRect)).toBe(0);
	});

	it("returns 0 when the status bar lies completely above the view", () => {
		const viewRect = rect(640, 100, 640, 700);
		const topBarRect = rect(640, 40, 640, 28);

		expect(computeStatusBarClearance(viewRect, topBarRect)).toBe(0);
	});

	it("handles RTL layout where .status-bar is anchored to the bottom-left corner", () => {
		const leftPaneRect = rect(0, 40, 640, 760);
		const rightPaneRect = rect(640, 40, 640, 760);
		const rtlStatusBarRect = rect(0, 772, 360, 28);

		expect(computeStatusBarClearance(leftPaneRect, rtlStatusBarRect)).toBe(
			28 + STATUS_BAR_CLEARANCE_GAP_PX,
		);
		expect(computeStatusBarClearance(rightPaneRect, rtlStatusBarRect)).toBe(0);
	});

	it("clears floating status bars positioned above the bottom edge of the viewport", () => {
		const viewRect = rect(640, 40, 640, 760);
		// Floating status bar with bottom: 12px and height: 28px -> top = 760, bottom = 788
		const floatingStatusBarRect = rect(920, 760, 348, 28);

		// Distance from view bottom (800) to status bar top (760) is 40px
		expect(computeStatusBarClearance(viewRect, floatingStatusBarRect)).toBe(
			40 + STATUS_BAR_CLEARANCE_GAP_PX,
		);
	});

	it("handles tall custom-theme status bars", () => {
		const viewRect = rect(640, 40, 640, 760);
		const tallStatusBarRect = rect(820, 748, 460, 52);

		expect(computeStatusBarClearance(viewRect, tallStatusBarRect)).toBe(
			52 + STATUS_BAR_CLEARANCE_GAP_PX,
		);
	});

	it("rounds fractional HiDPI pixel overlaps upward to prevent subpixel clipping", () => {
		const viewRect = rect(640.25, 40, 639.75, 760.4);
		// viewRect.bottom = 800.4; overlap = 800.4 - 772.1 = 28.3 -> ceil = 29
		const statusBarRect = rect(900.5, 772.1, 379.5, 28.3);

		expect(computeStatusBarClearance(viewRect, statusBarRect)).toBe(
			29 + STATUS_BAR_CLEARANCE_GAP_PX,
		);
	});

	it("supports custom gapPx values and clamps negative gapPx to 0", () => {
		const viewRect = rect(640, 40, 640, 760);
		const statusBarRect = rect(900, 772, 380, 28);

		expect(computeStatusBarClearance(viewRect, statusBarRect, 0)).toBe(28);
		expect(computeStatusBarClearance(viewRect, statusBarRect, 10)).toBe(38);
		expect(computeStatusBarClearance(viewRect, statusBarRect, 2.2)).toBe(31);
		expect(computeStatusBarClearance(viewRect, statusBarRect, -6)).toBe(28);
	});

	it("returns 0 when statusBarRect is null or hidden (0x0 / zero-width / zero-height)", () => {
		const viewRect = rect(640, 40, 640, 760);

		expect(computeStatusBarClearance(viewRect, null)).toBe(0);
		expect(computeStatusBarClearance(viewRect, rect(0, 0, 0, 0))).toBe(0);
		expect(computeStatusBarClearance(viewRect, rect(900, 772, 0, 28))).toBe(0);
		expect(computeStatusBarClearance(viewRect, rect(900, 772, 380, 0))).toBe(0);
	});

	it("returns null when the view itself is not laid out yet (0x0 or non-positive dimensions)", () => {
		const statusBarRect = rect(900, 772, 380, 28);

		expect(computeStatusBarClearance(rect(0, 0, 0, 0), statusBarRect)).toBeNull();
		expect(
			computeStatusBarClearance(rect(640, 40, 0, 760), statusBarRect),
		).toBeNull();
		expect(
			computeStatusBarClearance(rect(640, 40, 640, 0), statusBarRect),
		).toBeNull();
		expect(
			computeStatusBarClearance(rect(640, 40, -10, 760), statusBarRect),
		).toBeNull();
	});

	it("clamps clearance to 35% of the view height for very short views", () => {
		// View height = 100 -> maxAllowed = floor(100 * 0.35) = 35
		const shortViewRect = rect(640, 700, 640, 100);
		// Tall status bar overlapping by 60px (+4px gap = 64px > 35px)
		const tallStatusBarRect = rect(800, 740, 480, 60);

		expect(computeStatusBarClearance(shortViewRect, tallStatusBarRect)).toBe(
			35,
		);

		// Tiny view height = 20 -> maxAllowed = floor(20 * 0.35) = 7
		const tinyViewRect = rect(640, 780, 640, 20);
		const normalStatusBarRect = rect(800, 772, 480, 28);
		expect(computeStatusBarClearance(tinyViewRect, normalStatusBarRect)).toBe(7);
	});
});
