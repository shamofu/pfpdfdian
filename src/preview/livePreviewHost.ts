import { t } from "../i18n";
import { createHtmlElement } from "../core/dom";
import type { ConsoleEntry } from "../core/types";
import type { PreviewPageState, PreviewZoom } from "../core/previewZoom";
import type { InlinedPreviewDocument } from "./assetInliner";
import { computePreviewUpdatePlan } from "./blockDiff";
import { buildPreviewSrcdoc, stripUserScripts } from "./iframeBridge";
import type { HostToIframeMessage, IframeToHostMessage } from "./iframeBridgeMessages";

export interface PreviewRuntimeError {
	message: string;
	stack?: string;
	line?: number;
	column?: number;
	timestamp: number;
}

export interface PreviewInverseSyncLocation {
	filePath: string;
	line: number;
}

export interface LivePreviewHostOptions {
	container: HTMLElement;
	enableScripts: boolean;
	allowExternalResources: boolean;
	liveDebounceMs: number;
	scriptDebounceMs: number;
	isCursorSyncEnabled?: () => boolean;
	onConsole?: (entry: ConsoleEntry) => void;
	onError?: (error: PreviewRuntimeError) => void;
	onInverseSync?: (location: PreviewInverseSyncLocation) => void;
	onReady?: () => void;
	onPageState?: (state: PreviewPageState) => void;
}

interface SavedScrollState {
	scrollTop: number;
	scrollRatio: number;
	sourceFile?: string;
	sourceLine?: number;
}

let nextInstanceSeq = 1;

function createInstanceId(): string {
	const seq = nextInstanceSeq++;
	const rand = Math.random().toString(36).slice(2, 10);
	return `pfpdf-${seq}-${rand}`;
}

/**
 * Manages the isolated `<iframe sandbox="allow-scripts">` Live Preview host:
 * - Strictly omits `allow-same-origin` so user Markdown scripts cannot reach
 *   Obsidian's `window.app` or Electron/Node APIs.
 * - Uses dual debounce (`liveDebounceMs` for incremental DOM patches vs.
 *   `scriptDebounceMs` for full reloads when `<script>`/`<style>`/shell changes).
 * - Preserves top-visible source line and scroll ratio across full reloads.
 * - Verifies `event.source`, opaque origin, and `instanceId` on every message.
 */
export class LivePreviewHost {
	private readonly hostWindow: Window;
	private readonly iframe: HTMLIFrameElement;
	private enableScripts: boolean;
	private allowExternalResources: boolean;
	private liveDebounceMs: number;
	private scriptDebounceMs: number;
	private readonly isCursorSyncEnabled?: () => boolean;

	private readonly onConsole?: (entry: ConsoleEntry) => void;
	private readonly onError?: (error: PreviewRuntimeError) => void;
	private readonly onInverseSync?: (location: PreviewInverseSyncLocation) => void;
	private readonly onReady?: () => void;
	private readonly onPageState?: (state: PreviewPageState) => void;
	private zoom: PreviewZoom = "fit-width";
	private loadedZoom: PreviewZoom = "fit-width";
	private pendingPage: number | null = null;

	private instanceId: string = createInstanceId();
	private renderedDoc: InlinedPreviewDocument | null = null;
	private pendingDoc: InlinedPreviewDocument | null = null;
	private debounceTimer: number | null = null;
	private iframeReady = false;
	private destroyed = false;

	private lastScrollState: SavedScrollState | null = null;
	private pendingScrollRestore: SavedScrollState | null = null;
	private pendingForwardSync: { line: number; filePath?: string } | null = null;

	private readonly boundHandleMessage: (event: MessageEvent) => void;

	constructor(options: LivePreviewHostOptions) {
		this.enableScripts = options.enableScripts;
		this.allowExternalResources = options.allowExternalResources;
		this.liveDebounceMs = Math.max(0, options.liveDebounceMs);
		this.scriptDebounceMs = Math.max(0, options.scriptDebounceMs);
		this.isCursorSyncEnabled = options.isCursorSyncEnabled;
		this.onConsole = options.onConsole;
		this.onError = options.onError;
		this.onInverseSync = options.onInverseSync;
		this.onReady = options.onReady;
		this.onPageState = options.onPageState;

		const doc = options.container.ownerDocument;
		this.hostWindow = doc.defaultView ?? window;
		this.iframe = createHtmlElement(doc, "iframe");
		this.iframe.className = "pfpdf-live-iframe";
		// CRITICAL SECURITY INVARIANT: allow-scripts ONLY — NEVER allow-same-origin.
		this.iframe.setAttribute("sandbox", "allow-scripts");
		this.iframe.setAttribute("title", t("pfpdf Live Preview", "pfpdf ライブプレビュー"));
		options.container.appendChild(this.iframe);

		this.boundHandleMessage = this.handleWindowMessage.bind(this);
		this.hostWindow.addEventListener("message", this.boundHandleMessage);
	}

	getIframe(): HTMLIFrameElement {
		return this.iframe;
	}

	getLastDocument(): InlinedPreviewDocument | null {
		return this.renderedDoc;
	}

	setZoom(mode: PreviewZoom): void {
		if (mode !== "fit-width" && mode !== "fit-content" && (!Number.isFinite(mode) || mode <= 0)) return;
		this.zoom = mode;
		if (this.iframeReady && !this.destroyed) {
			this.postToIframe({ type: "pfpdf:zoom", instanceId: this.instanceId, mode });
		}
	}

	jumpToPage(page: number): void {
		if (this.destroyed || !Number.isFinite(page)) return;
		if (!this.iframeReady) {
			this.pendingPage = page;
			return;
		}
		this.postToIframe({ type: "pfpdf:jump-page", instanceId: this.instanceId, page });
	}

	clearDocument(): void {
		if (this.destroyed) return;
		this.cancelDebounce();
		this.pendingDoc = null;
		this.renderedDoc = null;
		this.iframeReady = false;
		this.instanceId = createInstanceId();
		this.lastScrollState = null;
		this.pendingScrollRestore = null;
		this.pendingForwardSync = null;
		this.pendingPage = null;
		this.iframe.srcdoc = "";
	}

	update(
		doc: InlinedPreviewDocument,
		opts: { immediate?: boolean; forceFullReload?: boolean } = {},
	): void {
		if (this.destroyed) {
			return;
		}
		this.pendingDoc = doc;
		this.cancelDebounce();

		const plan = opts.forceFullReload
			? ({ kind: "full" } as const)
			: computePreviewUpdatePlan(this.renderedDoc, doc);

		if (opts.immediate || this.renderedDoc === null) {
			this.commitUpdate(doc, opts.forceFullReload ?? false);
			return;
		}

		const delay =
			plan.kind === "full" ? this.scriptDebounceMs : this.liveDebounceMs;

		if (delay <= 0) {
			this.commitUpdate(doc, opts.forceFullReload ?? false);
			return;
		}

		this.debounceTimer = this.hostWindow.setTimeout(() => {
			this.debounceTimer = null;
			if (!this.destroyed && this.pendingDoc) {
				this.commitUpdate(this.pendingDoc, opts.forceFullReload ?? false);
			}
		}, delay);
	}

	rerunScripts(): void {
		if (this.destroyed) {
			return;
		}
		const target = this.pendingDoc ?? this.renderedDoc;
		if (!target) {
			return;
		}
		this.cancelDebounce();
		this.commitUpdate(target, true);
	}

	scrollToLine(line: number, filePath?: string): void {
		if (this.destroyed) {
			return;
		}
		if (!this.iframeReady) {
			this.pendingForwardSync = { line, filePath };
			return;
		}
		this.postToIframe({
			type: "pfpdf:scroll-to-line",
			instanceId: this.instanceId,
			filePath,
			line,
		});
	}

	setOptions(
		patch: Partial<
			Pick<
				LivePreviewHostOptions,
				| "enableScripts"
				| "allowExternalResources"
				| "liveDebounceMs"
				| "scriptDebounceMs"
			>
		>,
	): void {
		if (this.destroyed) {
			return;
		}
		let requiresReload = false;
		if (
			patch.enableScripts !== undefined &&
			patch.enableScripts !== this.enableScripts
		) {
			this.enableScripts = patch.enableScripts;
			requiresReload = true;
		}
		if (
			patch.allowExternalResources !== undefined &&
			patch.allowExternalResources !== this.allowExternalResources
		) {
			this.allowExternalResources = patch.allowExternalResources;
			requiresReload = true;
		}
		if (patch.liveDebounceMs !== undefined) {
			this.liveDebounceMs = Math.max(0, patch.liveDebounceMs);
		}
		if (patch.scriptDebounceMs !== undefined) {
			this.scriptDebounceMs = Math.max(0, patch.scriptDebounceMs);
		}

		if (requiresReload) this.rerunScripts();
	}

	destroy(): void {
		if (this.destroyed) {
			return;
		}
		this.destroyed = true;
		this.cancelDebounce();
		this.hostWindow.removeEventListener("message", this.boundHandleMessage);
		this.iframe.remove();
		this.renderedDoc = null;
		this.pendingDoc = null;
	}

	private cancelDebounce(): void {
		if (this.debounceTimer === null) return;
		this.hostWindow.clearTimeout(this.debounceTimer);
		this.debounceTimer = null;
	}

	private commitUpdate(
		doc: InlinedPreviewDocument,
		forceFullReload: boolean,
	): void {
		const plan =
			forceFullReload || !this.iframeReady
				? ({ kind: "full" } as const)
				: computePreviewUpdatePlan(this.renderedDoc, doc);

		if (plan.kind === "patch") {
			this.renderedDoc = doc;
			if (plan.ops.length > 0) {
				this.postToIframe({
					type: "pfpdf:patch",
					instanceId: this.instanceId,
					syncCursor: this.isCursorSyncEnabled?.(),
					ops: this.enableScripts ? plan.ops : plan.ops.map(op =>
						"block" in op ? { ...op, block: { ...op.block, html: stripUserScripts(op.block.html) } } : op),
				});
			}
			return;
		}

		// Full reload: rotate instanceId, snapshot scroll state, and replace srcdoc
		if (this.lastScrollState) {
			this.pendingScrollRestore = { ...this.lastScrollState };
		}
		this.iframeReady = false;
		this.instanceId = createInstanceId();
		this.renderedDoc = doc;

		this.loadedZoom = this.zoom;
		const srcdoc = buildPreviewSrcdoc(doc, {
			zoom: this.loadedZoom,
			enableScripts: this.enableScripts,
			allowExternalResources: this.allowExternalResources,
			instanceId: this.instanceId,
		});
		this.iframe.srcdoc = srcdoc;
	}

	private postToIframe(message: HostToIframeMessage): void {
		const targetWindow = this.iframe.contentWindow;
		if (!targetWindow) {
			return;
		}
		// Sandboxed opaque-origin iframe requires targetOrigin "*"
		targetWindow.postMessage(message, "*");
	}

	private handleWindowMessage(event: MessageEvent): void {
		if (this.destroyed) {
			return;
		}
		// 1. Verify source matches our exact iframe contentWindow
		if (
			!this.iframe.contentWindow ||
			event.source !== this.iframe.contentWindow
		) {
			return;
		}
		// 2. Verify sandboxed opaque origin ("null") — reject arbitrary remote origins
		if (event.origin !== "null" && event.origin !== "") {
			return;
		}

		const data = event.data as Partial<IframeToHostMessage> | null;
		if (
			!data ||
			typeof data !== "object" ||
			typeof data.type !== "string" ||
			data.instanceId !== this.instanceId
		) {
			return;
		}

		switch (data.type) {
			case "pfpdf:ready": {
				this.iframeReady = true;
				if (this.loadedZoom !== this.zoom) this.setZoom(this.zoom);
				if (this.pendingScrollRestore) {
					const saved = this.pendingScrollRestore;
					this.pendingScrollRestore = null;
					this.postToIframe({
						type: "pfpdf:restore-scroll",
						instanceId: this.instanceId,
						scrollTop: saved.scrollTop,
						scrollRatio: saved.scrollRatio,
						sourceFile: saved.sourceFile,
						sourceLine: saved.sourceLine,
					});
				}
				if (this.pendingForwardSync) {
					const sync = this.pendingForwardSync;
					this.pendingForwardSync = null;
					this.postToIframe({
						type: "pfpdf:scroll-to-line",
						instanceId: this.instanceId,
						filePath: sync.filePath,
						line: sync.line,
					});
				}
				if (this.pendingPage !== null) {
					this.jumpToPage(this.pendingPage);
					this.pendingPage = null;
				}
				this.onReady?.();
				break;
			}
			case "pfpdf:page-state": {
				const { currentPage, pageCount, effectiveScale } = data;
				if (typeof currentPage === "number" && Number.isInteger(currentPage) && currentPage >= 1 &&
					typeof pageCount === "number" && Number.isInteger(pageCount) && pageCount >= currentPage &&
					typeof effectiveScale === "number" && Number.isFinite(effectiveScale) && effectiveScale > 0) {
					const state: PreviewPageState = { currentPage, pageCount, effectiveScale };
					if (typeof data.contentFitFallback === "string") state.contentFitFallback = data.contentFitFallback;
					this.onPageState?.(state);
				}
				break;
			}
			case "pfpdf:console": {
				if (typeof data.message === "string" && data.level) {
					this.onConsole?.({
						level: data.level,
						message: data.message,
						timestamp:
							typeof data.timestamp === "number" ? data.timestamp : Date.now(),
					});
				}
				break;
			}
			case "pfpdf:error": {
				if (typeof data.message === "string") {
					this.onError?.({
						message: data.message,
						stack: typeof data.stack === "string" ? data.stack : undefined,
						line: typeof data.line === "number" ? data.line : undefined,
						column: typeof data.column === "number" ? data.column : undefined,
						timestamp:
							typeof data.timestamp === "number" ? data.timestamp : Date.now(),
					});
				}
				break;
			}
			case "pfpdf:inverse-sync": {
				if (
					typeof data.filePath === "string" &&
					typeof data.line === "number" &&
					data.line > 0
				) {
					this.onInverseSync?.({
						filePath: data.filePath,
						line: data.line,
					});
				}
				break;
			}
			case "pfpdf:scroll-state": {
				if (
					typeof data.scrollTop === "number" &&
					typeof data.scrollRatio === "number"
				) {
					this.lastScrollState = {
						scrollTop: data.scrollTop,
						scrollRatio: data.scrollRatio,
						sourceFile:
							typeof data.sourceFile === "string" ? data.sourceFile : undefined,
						sourceLine:
							typeof data.sourceLine === "number" ? data.sourceLine : undefined,
					};
				}
				break;
			}
			case "pfpdf:patch-applied":
				break;
			default:
				break;
		}
	}
}
