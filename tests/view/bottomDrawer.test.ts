// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { BottomDrawer } from "../../src/view/bottomDrawer";

describe("preview build log", () => {
	it("keeps output while collapsed and preserves the newest text from an oversized write", () => {
		const container = document.createElement("div");
		const visibility = vi.fn();
		const drawer = new BottomDrawer(container, { onBuildLogVisibilityChanged: visibility });
		drawer.openTab("build-log");
		drawer.appendBuildLog("building\n", "stderr");
		drawer.setCollapsed(true);
		expect(visibility).toHaveBeenLastCalledWith(false);
		drawer.appendBuildLog("x".repeat(210_000) + "<done>", "stdout");
		drawer.openTab("build-log");
		expect(visibility).toHaveBeenLastCalledWith(true);
		const output = container.querySelector("pre")!;
		expect(output.textContent).toHaveLength(200_000);
		expect(output.textContent?.endsWith("<done>")).toBe(true);
		expect(output.querySelector("done")).toBeNull();
		drawer.openTab("problems");
		expect(drawer.isBuildLogOpen).toBe(false);
	});

	it("keeps the reader's position until they scroll back to the newest output", () => {
		const container = document.createElement("div");
		const drawer = new BottomDrawer(container);
		drawer.openTab("build-log");
		const pane = container.querySelector<HTMLElement>(".pfpdfdian-build-log-pane")!;
		Object.defineProperties(pane, { clientHeight: { value: 100 }, scrollHeight: { value: 500 } });
		pane.scrollTop = 30;
		pane.dispatchEvent(new Event("scroll"));
		drawer.appendBuildLog("line one\n", "stderr");
		expect(pane.scrollTop).toBe(30);
		drawer.setCollapsed(true);
		drawer.appendBuildLog("line two\n");
		drawer.openTab("build-log");
		expect(pane.scrollTop).toBe(30);
		pane.scrollTop = 400;
		pane.dispatchEvent(new Event("scroll"));
		drawer.appendBuildLog("line three\n");
		expect(pane.scrollTop).toBe(pane.scrollHeight);
	});
});
