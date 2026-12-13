// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmbeddedPdfViewer } from "../../src/pdf/pdfViewer";

const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock("obsidian", () => ({ loadPdfJs: async () => ({ getDocument }) }));

function pdf(widths: number[], rotations: number[] = []) {
	return {
		numPages: widths.length,
		getPage: async (n: number) => ({
			rotate: rotations[n - 1] ?? 0,
			getViewport: ({ scale }: { scale: number }) => ({
				width: widths[n - 1] * scale,
				height: 800 * scale,
			}),
			render: () => ({ promise: Promise.resolve() }),
		}),
		destroy: vi.fn(),
	};
}

describe("PDF zoom and page navigation", () => {
	let container: HTMLDivElement;
	let viewer: EmbeddedPdfViewer;
	const onPageState = vi.fn();
	const readPdf = vi.fn(async (_path: string): Promise<Uint8Array> => Uint8Array.of(1));
	let resize: () => void;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.append(container);
		Object.defineProperty(container, "clientWidth", { get: () => container.hidden ? 0 : 900 });
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
		vi.stubGlobal("ResizeObserver", class {
			constructor(callback: () => void) { resize = callback; }
			observe() {}
			disconnect() {}
		});
		getDocument.mockReturnValue({ promise: Promise.resolve(pdf([600, 750, 600])) });
		viewer = new EmbeddedPdfViewer(container, { onPageState, readPdf });
		const viewport = container.querySelector<HTMLElement>(".pfpdfdian-pdf-viewport")!;
		viewport.style.padding = "16px";
	});

	afterEach(() => {
		viewer.destroy();
		container.remove();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.clearAllMocks();
	});

	const pages = () => Array.from(container.querySelectorAll("canvas"));

	it("reads fresh bytes at the same path and keeps the previous document on failure", async () => {
		await viewer.renderPdfFile("note.pdf", "first");
		const previous = pages()[0];
		readPdf.mockRejectedValueOnce(new Error("Cannot read output"));
		await viewer.renderPdfFile("note.pdf", "missing");
		expect(viewer.getRenderedSourceHash()).toBe("first");
		expect(pages()[0]).toBe(previous);
		expect(container.querySelector(".pfpdfdian-pdf-status.is-error")?.textContent).toContain("Cannot read output");

		readPdf.mockResolvedValueOnce(Uint8Array.of(2));
		await viewer.renderPdfFile("note.pdf", "updated");
		expect(getDocument).toHaveBeenLastCalledWith({ data: Uint8Array.of(2) });
		expect(viewer.getRenderedSourceHash()).toBe("updated");
		expect(pages()[0]).not.toBe(previous);
	});

	it("ignores bytes arriving after the viewer switches documents", async () => {
		let finish!: (bytes: Uint8Array) => void;
		readPdf.mockReturnValueOnce(new Promise<Uint8Array>(resolve => { finish = resolve; }));
		const old = viewer.renderPdfFile("old.pdf", "old");
		await viewer.renderPdfFile("new.pdf", "new");
		finish(Uint8Array.of(3));
		await old;
		expect(getDocument).toHaveBeenCalledExactlyOnceWith({ data: Uint8Array.of(1) });
		expect(viewer.getCurrentPdfPath()).toBe("new.pdf");
		expect(viewer.getRenderedSourceHash()).toBe("new");
	});

	const layout = {
		body: { left: 0.1, right: 0.85 },
		first: { left: 0.25, right: 0.75 },
		pageWidth: 800,
		pageHeight: 800 * 96 / 72,
	};

	it("fits PDF body widths per page, including different margins on the first page", async () => {
		getDocument.mockReturnValue({ promise: Promise.resolve(pdf([600, 600])) });
		await viewer.renderPdfFile("note.pdf", "first", layout);
		await viewer.setZoom("fit-content");
		const [first, body] = pages();
		expect(parseFloat(first.style.width)).toBeCloseTo(868 / 0.5);
		expect(parseFloat(body.style.width)).toBeCloseTo(868 / 0.75);
		expect(parseFloat(first.parentElement!.style.width)).toBeCloseTo(868);
		expect(parseFloat(first.parentElement!.style.getPropertyValue("--pfpdfdian-content-offset"))).toBeCloseTo(-434);
		expect(parseFloat(body.parentElement!.style.getPropertyValue("--pfpdfdian-content-offset"))).toBeCloseTo(-868 / 0.75 * 0.1);
		expect(parseFloat(first.style.height) / parseFloat(first.style.width)).toBeCloseTo(800 / 600);
		viewer.jumpToPage(2);
		expect(onPageState).toHaveBeenLastCalledWith({ currentPage: 2, pageCount: 2, effectiveScale: expect.closeTo(868 / 600) });
		await viewer.setZoom("fit-width");
		expect(pages()[0].style.width).toBe("868px");
		expect(pages()[0].parentElement!.style.getPropertyValue("--pfpdfdian-content-offset")).toBe("0px");
		expect(viewer.getCurrentPage()).toBe(2);
	});

	it("falls back per page for a rotated or differently sized PDF sheet", async () => {
		getDocument.mockReturnValue({ promise: Promise.resolve(pdf([600, 750, 600], [0, 0, 180])) });
		await viewer.setZoom("fit-content");
		await viewer.renderPdfFile("note.pdf", "mixed", layout);
		expect(pages().map(canvas => parseFloat(canvas.style.width))).toEqual([1736, 868, 868]);
		viewer.jumpToPage(2);
		expect(onPageState.mock.lastCall?.[0].contentFitFallback).toMatch(/paper size/);
		viewer.jumpToPage(3);
		expect(onPageState.mock.lastCall?.[0].contentFitFallback).toMatch(/orientation/);
		viewer.jumpToPage(1);
		expect(onPageState.mock.lastCall?.[0].contentFitFallback).toBeUndefined();
	});

	it("fits alternating body boxes without overriding the first-page box", async () => {
		getDocument.mockReturnValue({ promise: Promise.resolve(pdf([600, 600, 600])) });
		await viewer.renderPdfFile("note.pdf", "book", { ...layout, alternateBody: { left: 0.2, right: 0.8 } });
		await viewer.setZoom("fit-content");
		const [first, left, right] = pages();
		expect(parseFloat(first.style.width)).toBeCloseTo(868 / 0.5);
		expect(parseFloat(left.style.width)).toBeCloseTo(868 / 0.6);
		expect(parseFloat(right.style.width)).toBeCloseTo(868 / 0.75);
	});

	it("discards the previous document's content geometry after a build without it", async () => {
		await viewer.renderPdfFile("note.pdf", "first", layout);
		await viewer.setZoom("fit-content");
		expect(pages()[0].style.width).toBe("1736px");
		await viewer.renderPdfFile("note.pdf", "next");
		expect(pages()[0].style.width).toBe("868px");
		expect(onPageState.mock.lastCall?.[0].contentFitFallback).toMatch(/margins are unknown/);
	});

	it("fits the widest page and preserves the physical size difference between pages", async () => {
		await viewer.renderPdfFile("note.pdf", "first");
		expect(parseFloat(pages()[1].style.width)).toBeCloseTo(868);
		expect(parseFloat(pages()[0].style.width)).toBeCloseTo(694.4);
		expect(onPageState).toHaveBeenLastCalledWith({
			currentPage: 1, pageCount: 3, effectiveScale: expect.closeTo(0.868),
		});
	});

	it("renders arbitrary zoom in CSS pixels and retains a selected page after zoom", async () => {
		await viewer.renderPdfFile("note.pdf", "first");
		viewer.jumpToPage(2);
		await viewer.setZoom(0.33);
		expect(pages().map((canvas) => parseFloat(canvas.style.width))).toEqual([264, 330, 264]);
		expect(onPageState).toHaveBeenLastCalledWith({
			currentPage: 2, pageCount: 3, effectiveScale: 0.33,
		});
		await viewer.clear();
		expect(onPageState).toHaveBeenLastCalledWith({
			currentPage: 0, pageCount: 0, effectiveScale: 0.33,
		});
	});

	it("applies a zoom change during a rebuild to the new PDF", async () => {
		await viewer.renderPdfFile("note.pdf", "first");
		let finish!: (doc: ReturnType<typeof pdf>) => void;
		getDocument.mockReturnValue({
			promise: new Promise<ReturnType<typeof pdf>>((resolve) => { finish = resolve; }),
		});
		const rebuilding = viewer.renderPdfFile("note.pdf", "second");
		await vi.waitFor(() => expect(getDocument).toHaveBeenCalledTimes(2));
		await viewer.setZoom(0.5);
		finish(pdf([720]));
		await rebuilding;
		expect(viewer.getRenderedSourceHash()).toBe("second");
		expect(pages()[0].style.width).toBe("480px");
	});

	it("retains geometry for the whole PDF but rasterizes only visible and nearby rows", async () => {
		getDocument.mockReturnValue({ promise: Promise.resolve(pdf(Array<number>(40).fill(600))) });
		const viewport = container.querySelector<HTMLElement>(".pfpdfdian-pdf-viewport")!;
		Object.defineProperty(viewport, "clientHeight", { value: 300 });
		vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function(this: HTMLElement) {
			return 16 + Math.floor((Number(this.dataset.pageNumber ?? 1) - 1) / 2) * 400;
		});
		vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(384);
		const painted = () => pages().map(canvas => Number(canvas.parentElement!.dataset.pageNumber));

		await viewer.renderPdfFile("note.pdf", "long");
		expect(viewer.getPageCount()).toBe(40);
		expect(container.querySelectorAll(".pfpdfdian-pdf-page-wrapper")).toHaveLength(40);
		expect(painted()).toEqual([1, 2, 3, 4]);
		const evicted = pages()[0];
		viewer.jumpToPage(40);
		await vi.waitFor(() => expect(painted()).toEqual([37, 38, 39, 40]));
		expect(evicted.width * evicted.height).toBe(0);
		viewport.scrollTop = 0;
		viewport.dispatchEvent(new Event("scroll"));
		await vi.waitFor(() => expect(painted()).toEqual([1, 2, 3, 4]));
		expect(pages()[0]).not.toBe(evicted);
	});

	it("cancels an in-flight zoom when the user returns to the already painted scale", async () => {
		const doc = pdf([600]);
		const proxy = await doc.getPage(1);
		let release: (() => void) | undefined;
		let paused = false;
		const render = () => paused ? { promise: new Promise<void>(done => { release = done; }), cancel: () => release?.() }
			: { promise: Promise.resolve() };
		getDocument.mockReturnValue({ promise: Promise.resolve({ ...doc, getPage: async () => ({ ...proxy, render }) }) });
		vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(Object.create(null));
		await viewer.renderPdfFile("note.pdf", "first");
		const original = pages()[0];
		paused = true;
		const zooming = viewer.setZoom(2);
		await vi.waitFor(() => expect(release).toBeDefined());
		await viewer.setZoom("fit-width");
		release?.();
		await zooming;
		expect(pages()[0]).toBe(original);
	});

	it("bounds HiDPI bitmap allocation even when a narrow PDF page is fitted to the pane", async () => {
		vi.stubGlobal("devicePixelRatio", 3);
		getDocument.mockReturnValue({ promise: Promise.resolve(pdf([24, 6])) });
		await viewer.renderPdfFile("note.pdf", "narrow");
		const [canvas] = pages();
		expect(parseFloat(canvas.style.width)).toBeCloseTo(868);
		expect(parseFloat(canvas.style.height)).toBeGreaterThan(20_000);
		expect(canvas.height).toBeLessThanOrEqual(8192);
		expect(canvas.width * canvas.height).toBeLessThanOrEqual(16 * 1024 * 1024);
	});

	it("defers hidden zoom changes and measures Fit Width when the pane is shown again", async () => {
		await viewer.setZoom(0.5);
		await viewer.renderPdfFile("note.pdf", "first");
		viewer.jumpToPage(2);
		const priorCanvas = pages()[1];
		container.hidden = true;
		await viewer.setZoom(0.25);
		await viewer.setZoom("fit-width");
		expect(pages()[1]).toBe(priorCanvas);
		expect(priorCanvas.width).toBe(500);
		container.hidden = false;
		resize();
		await vi.waitFor(() => expect(pages()[1].width).toBeCloseTo(868, -1));
		expect(parseFloat(pages()[1].style.width)).toBeCloseTo(868);
		expect(onPageState).toHaveBeenLastCalledWith({
			currentPage: 2, pageCount: 3, effectiveScale: expect.closeTo(0.868),
		});
	});

	it("loads a PDF built in the background and paints its pages only when the pane is shown", async () => {
		container.hidden = true;
		await viewer.renderPdfFile("note.pdf", "background");
		expect(viewer.getPageCount()).toBe(3);
		expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled();
		await viewer.setZoom(0.25);
		container.hidden = false;
		resize();
		await vi.waitFor(() => expect(pages()[1]?.width).toBe(250));
	});

	it("keeps the selected column and the relative position on its page when rows wrap", async () => {
		await viewer.setZoom(0.33);
		await viewer.renderPdfFile("note.pdf", "first");
		const viewport = container.querySelector<HTMLElement>(".pfpdfdian-pdf-viewport")!;
		let width = 900;
		Object.defineProperties(viewport, {
			clientWidth: { get: () => width },
			clientHeight: { value: 160 },
		});
		for (const [i, canvas] of pages().entries()) {
			Object.defineProperties(canvas.parentElement!, {
				offsetTop: { get: () => width === 900 ? 16 : 16 + i * 360 },
				offsetHeight: { value: 344 },
			});
		}
		viewer.jumpToPage(2);
		viewport.scrollTop = 86;
		viewport.dispatchEvent(new Event("scroll"));
		expect(viewer.getCurrentPage()).toBe(2);
		width = 400;
		resize();
		expect(viewport.scrollTop).toBe(446);
		expect(viewer.getCurrentPage()).toBe(2);
		viewport.scrollTop = 732;
		viewport.dispatchEvent(new Event("scroll"));
		expect(viewer.getCurrentPage()).toBe(3);
	});
});
