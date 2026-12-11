import { t } from "../i18n";
import { createHtmlElement } from "../core/dom";
import * as fs from "node:fs";
import { loadPdfJs } from "obsidian";
import type { PageContentBox, PreviewContentLayout, PreviewPageState, PreviewZoom } from "../core/previewZoom";

const CSS_PIXELS_PER_POINT = 96 / 72;
const MAX_CANVAS_PIXELS = 16 * 1024 * 1024;
const MAX_CANVAS_SIDE = 8192;

export interface EmbeddedPdfViewerOptions {
	initialZoom?: PreviewZoom;
	onPageState?: (state: PreviewPageState) => void;
}

interface PdfJsViewport {
	width: number;
	height: number;
	rotation?: number;
}

interface PdfJsRenderTask {
	promise: Promise<void>;
	cancel?: () => void;
}

interface PdfJsPageProxy {
	rotate?: number;
	getViewport(params: { scale: number }): PdfJsViewport;
	render(params: {
		canvasContext: CanvasRenderingContext2D;
		viewport: PdfJsViewport;
	}): PdfJsRenderTask;
	cleanup?: () => void;
}

interface PdfJsDocumentProxy {
	numPages: number;
	getPage(pageNumber: number): Promise<PdfJsPageProxy>;
	destroy(): Promise<void> | void;
}

interface PdfJsLoadingTask {
	promise: Promise<PdfJsDocumentProxy>;
	destroy?: () => Promise<void> | void;
}

interface PdfJsLib {
	getDocument(src: { data: Uint8Array }): PdfJsLoadingTask;
}

interface PageView {
	proxy: PdfJsPageProxy;
	size: PdfJsViewport;
	el: HTMLDivElement;
	content: PageContentBox | string;
	scale: number;
	paintedScale: number;
}

/** Chromium rounds physical page sizes when producing a PDF (up to about one point). */
const PAGE_SIZE_TOLERANCE_PX = 2;

function resolvePageContent(
	layout: PreviewContentLayout | undefined, page: number, size: PdfJsViewport, rotation: number | undefined,
): PageContentBox | string {
	if (!layout) return t("Using page width because the PDF's content margins are unknown.", "PDF の本文の余白を取得できないため、用紙の幅に合わせて表示します。");
	if (rotation === undefined || !Number.isFinite(rotation) || rotation % 360 !== 0) {
		return t("Using page width because this PDF page has a rotated or unknown orientation.", "PDF のページが回転しているか、向きを判別できないため、用紙の幅に合わせて表示します。");
	}
	if (!(Math.abs(size.width - layout.pageWidth) <= PAGE_SIZE_TOLERANCE_PX &&
		Math.abs(size.height - layout.pageHeight) <= PAGE_SIZE_TOLERANCE_PX)) {
		return t("Using page width because this PDF page has a different paper size.", "PDF のページの用紙サイズが異なるため、用紙の幅に合わせて表示します。");
	}
	const box = (page === 1 ? layout.first : page % 2 === 0 ? layout.alternateBody : undefined) ?? layout.body;
	if (!box || !(box.left >= 0 && box.left < box.right && box.right <= 1)) {
		return t("Using page width because this page has no usable content margins.", "このページの余白から本文の幅を求められないため、用紙の幅に合わせて表示します。");
	}
	return { left: box.left, right: box.right };
}

interface PageAnchor {
	page: number;
	topFraction: number;
	leftFraction: number;
}

export class EmbeddedPdfViewer {
	private readonly rootEl: HTMLDivElement;
	private readonly outdatedBannerEl: HTMLDivElement;
	private readonly statusEl: HTMLDivElement;
	private readonly viewportEl: HTMLDivElement;
	private readonly pagesEl: HTMLDivElement;
	private readonly onPageState?: (state: PreviewPageState) => void;
	private zoomMode: PreviewZoom;
	private widestPage = 0;
	private lastWidth = 0;
	private repaintWhenVisible = false;
	private pages: PageView[] = [];
	private anchor: PageAnchor = { page: 0, topFraction: 0, leftFraction: 0 };
	private lastScrollTop = 0;
	private lastScrollLeft = 0;

	private pdfJsPromise: Promise<PdfJsLib> | null = null;
	private pdfDoc: PdfJsDocumentProxy | null = null;
	private currentPdfPath: string | null = null;
	private renderedSourceHash: string | null = null;
	private outdated = false;
	private renderGeneration = 0;
	private loadingFile = false;
	private paintWindow: PageView[] = [];
	private paintZoom: PreviewZoom = "fit-width";
	private paintWidth = 0;
	private pendingPaint: Promise<void> = Promise.resolve();
	private activeRenderTask: PdfJsRenderTask | null = null;
	private activeLoadingTask: PdfJsLoadingTask | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private cancelResize: (() => void) | null = null;
	private destroyed = false;

	constructor(
		private readonly containerEl: HTMLElement,
		options: EmbeddedPdfViewerOptions = {},
	) {
		this.zoomMode = options.initialZoom ?? "fit-width";
		this.onPageState = options.onPageState;
		const doc = containerEl.ownerDocument;
		this.rootEl = createHtmlElement(doc, "div");
		this.rootEl.className = "pfpdfdian-pdf-viewer";

		this.outdatedBannerEl = createHtmlElement(doc, "div");
		this.outdatedBannerEl.className = "pfpdfdian-pdf-outdated-banner";
		const outdatedText = createHtmlElement(doc, "span");
		outdatedText.className = "pfpdfdian-pdf-outdated-text";
		outdatedText.textContent = t("PDF Outdated — Source has changed since the last build.", "PDF の作成後に元の文書が変更されました。");
		this.outdatedBannerEl.append(outdatedText);
		this.outdatedBannerEl.hidden = true;
		this.statusEl = createHtmlElement(doc, "div");
		this.statusEl.className = "pfpdfdian-pdf-status";
		this.showEmptyStatus();

		this.viewportEl = createHtmlElement(doc, "div");
		this.viewportEl.className = "pfpdfdian-pdf-viewport";
		this.viewportEl.hidden = true;
		this.pagesEl = createHtmlElement(doc, "div");
		this.pagesEl.className = "pfpdfdian-pdf-pages";
		this.viewportEl.append(this.pagesEl);
		this.rootEl.append(this.outdatedBannerEl, this.statusEl, this.viewportEl);
		containerEl.append(this.rootEl);

		this.viewportEl.addEventListener("scroll", this.trackScroll, { passive: true });
		this.pagesEl.addEventListener("pointerdown", (event) => {
			const wrapper = (event.target as HTMLElement).closest<HTMLElement>("[data-page-number]");
			if (wrapper) this.rememberPage(Number(wrapper.dataset.pageNumber));
		});
		const Observer = doc.defaultView?.ResizeObserver;
		if (Observer) {
			this.resizeObserver = new Observer(() => this.onResize());
			this.resizeObserver.observe(this.viewportEl);
		}
		this.notifyPageState();
	}

	public isOutdated(): boolean { return this.outdated; }
	public getRenderedSourceHash(): string | null { return this.renderedSourceHash; }
	public getCurrentPdfPath(): string | null { return this.currentPdfPath; }
	public getZoom(): PreviewZoom { return this.zoomMode; }
	public getPageCount(): number { return this.pages.length; }
	public getCurrentPage(): number { return this.anchor.page; }

	public setOutdated(outdated: boolean): void {
		this.outdated = outdated;
		this.outdatedBannerEl.hidden = !outdated;
		this.outdatedBannerEl.classList.toggle("is-visible", outdated);
	}

	public updateSourceHash(currentSourceHash: string): void {
		if (this.renderedSourceHash !== null) {
			this.setOutdated(currentSourceHash !== this.renderedSourceHash);
		}
	}

	public async setZoom(mode: PreviewZoom): Promise<void> {
		if (this.destroyed || this.zoomMode === mode) return;
		if (typeof mode === "number" && (!Number.isFinite(mode) || mode < 0.1 || mode > 2)) return;
		this.trackScroll();
		this.zoomMode = mode;
		this.applyLayout();
		if (this.pdfDoc && !this.loadingFile && !this.repaintWhenVisible) await this.repaintCurrentPages();
	}

	public jumpToPage(pageNumber: number): void {
		if (!this.pages.length || !Number.isFinite(pageNumber)) return;
		const page = Math.max(1, Math.min(this.pages.length, Math.trunc(pageNumber)));
		this.anchor = { page, topFraction: 0, leftFraction: 0 };
		this.restoreAnchor();
		this.notifyPageState();
		void this.repaintCurrentPages();
	}

	public async renderPdfFile(pdfPath: string, sourceHash: string, layout?: PreviewContentLayout): Promise<void> {
		if (this.destroyed) return;
		const generation = ++this.renderGeneration;
		this.cancelActiveTasks();
		this.loadingFile = true;
		if (!this.pdfDoc) this.showStatus(t("Loading PDF...", "PDF を読み込み中…"));

		let nextDoc: PdfJsDocumentProxy | null = null;
		let needsRepaint = false;
		try {
			const [lib, buffer] = await Promise.all([this.ensurePdfJs(), fs.promises.readFile(pdfPath)]);
			if (this.isStale(generation)) return;
			// PDF.js transfers the backing buffer to its worker. Do not transfer Node's pooled slab.
			const task = lib.getDocument({ data: new Uint8Array(buffer) });
			this.activeLoadingTask = task;
			nextDoc = await task.promise;
			if (this.activeLoadingTask === task) this.activeLoadingTask = null;
			if (this.isStale(generation)) return;

			const nextPages: PageView[] = [];
			let widest = 0;
			for (let number = 1; number <= nextDoc.numPages; number++) {
				const proxy = await nextDoc.getPage(number);
				if (this.isStale(generation)) return;
				const size = proxy.getViewport({ scale: CSS_PIXELS_PER_POINT });
				widest = Math.max(widest, size.width);
				const el = createHtmlElement(this.pagesEl.ownerDocument, "div");
				el.className = "pfpdfdian-pdf-page-wrapper";
				el.dataset.pageNumber = String(number);
				const content = resolvePageContent(layout, number, size, size.rotation ?? proxy.rotate);
				nextPages.push({ proxy, el, size, content, scale: 1, paintedScale: 0 });
			}
			// Keep the previous document visible until the new anchor page is ready.
			const anchorIndex = Math.max(0, Math.min(this.anchor.page - 1, nextPages.length - 1));
			await this.paintPages(nextPages.slice(anchorIndex, anchorIndex + 1), widest, generation);
			if (this.isStale(generation)) return;

			this.trackScroll();
			const previous = this.pdfDoc;
			this.pdfDoc = nextDoc;
			this.currentPdfPath = pdfPath;
			this.renderedSourceHash = sourceHash;
			this.widestPage = widest;
			this.pages = nextPages;
			this.anchor.page = Math.min(nextPages.length, Math.max(1, this.anchor.page));
			this.statusEl.hidden = true;
			this.viewportEl.hidden = false;
			this.pagesEl.replaceChildren(...nextPages.map((page) => page.el));
			this.applyLayout();
			this.setOutdated(false);
			this.paintWindow = nextPages.slice(anchorIndex, anchorIndex + 1);
			needsRepaint = true;
			if (previous && previous !== nextDoc) void this.safeDestroyDoc(previous);
		} catch (err) {
			if (!this.isStale(generation)) {
				this.showStatus(t("Failed to render PDF: {message}", "PDF を表示できませんでした。{message}", { message: err instanceof Error ? err.message : String(err) }), true);
			}
		} finally {
			if (nextDoc && nextDoc !== this.pdfDoc) void this.safeDestroyDoc(nextDoc);
			if (!this.isStale(generation)) this.loadingFile = false;
		}
		if (needsRepaint && !this.isStale(generation)) await this.repaintCurrentPages();
	}

	public async clear(): Promise<void> {
		this.renderGeneration++;
		this.cancelActiveTasks();
		this.loadingFile = false;
		this.repaintWhenVisible = false;
		const previous = this.pdfDoc;
		this.pdfDoc = null;
		this.currentPdfPath = null;
		this.renderedSourceHash = null;
		this.widestPage = 0;
		this.pages = [];
		this.paintWindow = [];
		this.anchor = { page: 0, topFraction: 0, leftFraction: 0 };
		this.pagesEl.replaceChildren();
		this.viewportEl.hidden = true;
		this.setOutdated(false);
		this.showEmptyStatus();
		this.notifyPageState();
		if (previous) await this.safeDestroyDoc(previous);
	}

	public destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.renderGeneration++;
		this.cancelActiveTasks();
		this.cancelResize?.();
		this.resizeObserver?.disconnect();
		this.viewportEl.removeEventListener("scroll", this.trackScroll);
		if (this.pdfDoc) void this.safeDestroyDoc(this.pdfDoc);
		this.pdfDoc = null;
		this.pages = [];
		this.paintWindow = [];
		this.rootEl.remove();
	}

	private get viewportStyle(): CSSStyleDeclaration {
		return (this.viewportEl.ownerDocument.defaultView ?? window).getComputedStyle(this.viewportEl);
	}

	private availableWidth(): number {
		return this.viewportEl.clientWidth || this.rootEl.clientWidth || this.containerEl.clientWidth;
	}

	private paperAreaWidth(): number {
		const width = this.availableWidth();
		if (!width) return 0;
		const style = this.viewportStyle;
		const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
		return Math.max(1, width - padding);
	}

	private pageScale(page: PageView, widest: number, available: number, mode: PreviewZoom): number {
		if (typeof mode === "number") return mode;
		let width = widest;
		if (mode === "fit-content") {
			width = page.size.width;
			if (typeof page.content !== "string") width *= page.content.right - page.content.left;
		}
		return available > 0 && width > 0 ? available / width : page.scale;
	}

	private reportedScale(): number {
		return this.pages[this.anchor.page - 1]?.scale ?? (typeof this.zoomMode === "number" ? this.zoomMode : 1);
	}

	private cropFor(page: PageView): PageContentBox | null {
		return this.zoomMode === "fit-content" && typeof page.content !== "string" ? page.content : null;
	}

	private applyLayout(): void {
		const width = this.availableWidth();
		if (!width) {
			// A hidden workspace pane has no fit width or measurable page offsets.
			this.repaintWhenVisible = true;
			this.notifyPageState();
			return;
		}
		this.repaintWhenVisible = false;
		this.lastWidth = width;
		const available = this.paperAreaWidth();
		this.pagesEl.classList.toggle("is-fit-width", typeof this.zoomMode !== "number");
		this.pagesEl.classList.toggle("is-fit-content", this.zoomMode === "fit-content");
		for (const page of this.pages) {
			// Reserve paper geometry even if this page was loaded in a background pane.
			page.scale = this.pageScale(page, this.widestPage, available, this.zoomMode);
			const width = page.size.width * page.scale;
			const crop = this.cropFor(page);
			page.el.style.width = (crop ? width * (crop.right - crop.left) : width) + "px";
			page.el.style.height = page.size.height * page.scale + "px";
			page.el.style.setProperty("--pfpdfdian-content-offset", (crop ? -width * crop.left : 0) + "px");
			const canvas = page.el.firstElementChild as HTMLCanvasElement | null;
			if (canvas) {
				canvas.style.width = width + "px";
				canvas.style.height = page.el.style.height;
			}
		}
		this.restoreAnchor();
		this.notifyPageState();
	}

	private onResize(): void {
		if (this.destroyed || !this.pages.length) return;
		const width = this.availableWidth();
		const deferred = this.repaintWhenVisible;
		if (width <= 0) return;
		if (width === this.lastWidth && !deferred) {
			void this.repaintCurrentPages();
			return;
		}
		const previousScale = this.reportedScale();
		this.applyLayout();
		if (previousScale === this.reportedScale() && !deferred) {
			void this.repaintCurrentPages();
			return;
		}
		this.cancelResize?.();
		const win = this.viewportEl.ownerDocument.defaultView;
		if (!win) return;
		const timer = win.setTimeout(() => {
			this.cancelResize = null;
			if (!this.destroyed && !this.loadingFile && this.pages.length) void this.repaintCurrentPages();
		}, 120);
		this.cancelResize = () => win.clearTimeout(timer);
	}

	private async repaintCurrentPages(): Promise<void> {
		if (this.loadingFile || this.destroyed || !this.pages.length) return;
		if (!this.availableWidth()) {
			this.repaintWhenVisible = true;
			return;
		}
		const top = this.viewportEl.scrollTop;
		const height = this.viewportEl.clientHeight;
		const visible: PageView[] = [];
		const nearby: PageView[] = [];
		for (const page of this.pages) {
			const y = page.el.offsetTop;
			const bottom = y + page.el.offsetHeight;
			if (bottom >= top && y <= top + height) visible.push(page);
			else if (bottom >= top - height && y <= top + 2 * height) nearby.push(page);
		}
		const wanted = [...visible, ...nearby];
		const sameWindow = wanted.length === this.paintWindow.length && wanted.every((p, i) => this.paintWindow[i] === p);
		if (sameWindow && this.paintZoom === this.zoomMode && this.paintWidth === this.lastWidth) {
			if (this.activeRenderTask) return this.pendingPaint;
			if (wanted.every(page => page.paintedScale === page.scale)) return;
		}
		for (const old of this.paintWindow) {
			if (wanted.includes(old)) continue;
			const canvas = old.el.querySelector("canvas");
			if (canvas) {
				canvas.width = canvas.height = 0;
				canvas.remove();
			}
			old.paintedScale = 0;
		}
		this.paintWindow = wanted;
		this.paintZoom = this.zoomMode;
		this.paintWidth = this.lastWidth;
		const generation = ++this.renderGeneration;
		this.cancelActiveRenderTask();
		this.pendingPaint = this.paintWindowPages(wanted, generation);
		return this.pendingPaint;
	}

	private async paintWindowPages(wanted: PageView[], generation: number): Promise<void> {
		try {
			const painted = await this.paintPages(wanted, this.widestPage, generation);
			if (!painted && !this.isStale(generation)) this.repaintWhenVisible = true;
		} catch (err) {
			if (!this.isStale(generation)) {
				this.showStatus(t("Failed to render PDF: {message}", "PDF を表示できませんでした。{message}", { message: err instanceof Error ? err.message : String(err) }), true);
			}
		}
	}

	private async paintPages(pages: PageView[], widest: number, generation: number): Promise<boolean> {
		const dpr = Math.max(this.pagesEl.ownerDocument.defaultView?.devicePixelRatio ?? 1, 1);
		const available = this.paperAreaWidth();
		const zoom = this.zoomMode;
		for (const page of pages) {
			if (this.isStale(generation) || !this.availableWidth()) return false;
			// Bound the backing bitmap while retaining the requested on-screen paper size.
			const { width, height } = page.size;
			const scale = this.pageScale(page, widest, available, zoom);
			if (page.paintedScale === scale) continue;
			const canvas = createHtmlElement(this.pagesEl.ownerDocument, "canvas");
			canvas.className = "pfpdfdian-pdf-canvas";
			const rasterScale = Math.min(scale * dpr, MAX_CANVAS_SIDE / Math.max(width, height),
				Math.sqrt(MAX_CANVAS_PIXELS / (width * height)));
			const viewport = page.proxy.getViewport({ scale: CSS_PIXELS_PER_POINT * rasterScale });
			canvas.width = Math.max(1, Math.floor(viewport.width));
			canvas.height = Math.max(1, Math.floor(viewport.height));
			const ctx = canvas.getContext("2d");
			if (ctx) {
				const task = page.proxy.render({ canvasContext: ctx, viewport });
				this.activeRenderTask = task;
				try {
					await task.promise;
				} finally {
					if (this.activeRenderTask === task) this.activeRenderTask = null;
					page.proxy.cleanup?.();
				}
			}
			if (this.isStale(generation)) return false;
			// A resize can change display geometry while this page is rasterizing.
			page.paintedScale = scale;
			const displayScale = page.scale || scale;
			canvas.style.width = page.size.width * displayScale + "px";
			canvas.style.height = page.size.height * displayScale + "px";
			page.el.replaceChildren(canvas);
		}
		return true;
	}

	private restoreAnchor(): void {
		const page = this.pages[this.anchor.page - 1];
		if (!page) return;
		const { el } = page;
		const style = this.viewportStyle;
		const topPadding = parseFloat(style.paddingTop) || 0;
		const leftPadding = parseFloat(style.paddingLeft) || 0;
		this.viewportEl.scrollTop = Math.max(0, el.offsetTop - topPadding + this.anchor.topFraction * el.offsetHeight);
		const leftFraction = this.anchor.leftFraction - (this.cropFor(page)?.left ?? 0);
		this.viewportEl.scrollLeft = Math.max(0, el.offsetLeft - leftPadding + leftFraction * page.size.width * page.scale);
		this.lastScrollTop = this.viewportEl.scrollTop;
		this.lastScrollLeft = this.viewportEl.scrollLeft;
	}

	private readonly trackScroll = (): void => {
		const { scrollTop, scrollLeft, clientHeight } = this.viewportEl;
		if (!this.pages.length || !clientHeight) return;
		// Reflow may have clamped scrollTop before ResizeObserver restores the previous anchor.
		if (this.availableWidth() !== this.lastWidth) return;
		if (scrollTop === this.lastScrollTop && scrollLeft === this.lastScrollLeft) return;
		this.lastScrollTop = scrollTop;
		this.lastScrollLeft = scrollLeft;
		const top = scrollTop + (parseFloat(this.viewportStyle.paddingTop) || 0);
		let firstInRow = 0;
		for (let i = 1; i < this.pages.length; i++) {
			const rowTop = this.pages[i].el.offsetTop;
			if (rowTop > top + 1) break;
			if (rowTop > this.pages[firstInRow].el.offsetTop + 1) firstInRow = i;
		}
		const selected = this.pages[this.anchor.page - 1];
		const sameRow = selected && selected.el.offsetTop === this.pages[firstInRow].el.offsetTop;
		this.rememberPage(sameRow ? this.anchor.page : firstInRow + 1);
		void this.repaintCurrentPages();
	};

	private rememberPage(number: number): void {
		const page = this.pages[number - 1];
		if (!page) return;
		const { el } = page;
		const style = this.viewportStyle;
		const top = this.viewportEl.scrollTop + (parseFloat(style.paddingTop) || 0);
		const left = this.viewportEl.scrollLeft + (parseFloat(style.paddingLeft) || 0);
		const fraction = (delta: number, size: number) => size > 0 ? Math.max(0, Math.min(1, delta / size)) : 0;
		const changed = number !== this.anchor.page;
		this.anchor = {
			page: number,
			topFraction: fraction(top - el.offsetTop, el.offsetHeight),
			leftFraction: (this.cropFor(page)?.left ?? 0) + fraction(left - el.offsetLeft, page.size.width * page.scale),
		};
		if (changed) this.notifyPageState();
	}

	private notifyPageState(): void {
		const page = this.pages[this.anchor.page - 1];
		const fallback = page ? (typeof page.content === "string" ? page.content : undefined)
			: t("Build a PDF to fit its content width.", "本文の幅に合わせて表示するには、先に PDF を作成してください。");
		this.onPageState?.({
			currentPage: this.anchor.page,
			pageCount: this.pages.length,
			effectiveScale: this.reportedScale(),
			...(this.zoomMode === "fit-content" && fallback ? { contentFitFallback: fallback } : {}),
		});
	}

	private showEmptyStatus(): void {
		this.showStatus(t("No PDF built yet. Use Build PDF to compile it.", "PDF はまだありません。「PDF をビルド」で作成できます。"));
	}

	private showStatus(message: string, error = false): void {
		const el = createHtmlElement(this.statusEl.ownerDocument, "p");
		el.className = "pfpdfdian-pdf-status-message";
		el.textContent = message;
		this.statusEl.replaceChildren(el);
		this.statusEl.classList.toggle("is-error", error);
		this.statusEl.hidden = false;
	}

	private async ensurePdfJs(): Promise<PdfJsLib> {
		if (!this.pdfJsPromise) {
			this.pdfJsPromise = (loadPdfJs() as Promise<PdfJsLib>).catch((err) => {
				this.pdfJsPromise = null;
				throw err;
			});
		}
		return this.pdfJsPromise;
	}

	private isStale(generation: number): boolean {
		return this.destroyed || generation !== this.renderGeneration;
	}

	private cancelActiveRenderTask(): void {
		if (this.activeRenderTask) {
			try {
				this.activeRenderTask.cancel?.();
			} catch {
				// Ignore cancellation errors.
			}
			this.activeRenderTask = null;
		}
	}

	private cancelActiveTasks(): void {
		this.cancelActiveRenderTask();
		if (this.activeLoadingTask) {
			try {
				void this.activeLoadingTask.destroy?.();
			} catch {
				// Ignore cancellation errors.
			}
			this.activeLoadingTask = null;
		}
	}

	private async safeDestroyDoc(doc: PdfJsDocumentProxy): Promise<void> {
		try {
			await doc.destroy();
		} catch {
			// Ignore already-destroyed errors.
		}
	}
}
