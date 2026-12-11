import { createHtmlElement } from "../core/dom";
import type { ConsoleEntry, DiagnosticItem } from "../core/types";
import type { PreviewRuntimeError } from "../preview/livePreviewHost";
import { t } from "../i18n";

export type BottomDrawerTab = "console" | "problems" | "build-log";

export interface BottomDrawerOptions {
	onJumpToProblem?: (item: DiagnosticItem) => void;
	onProblemsChanged?: (count: number) => void;
	onConsoleErrorsChanged?: (count: number) => void;
	onClose?: (tab: BottomDrawerTab) => void;
	onBuildLogVisibilityChanged?: (visible: boolean) => void;
	initialCollapsed?: boolean;
}

interface ConsoleDisplayItem {
	level: ConsoleEntry["level"];
	message: string;
	stack?: string;
	timestamp: number;
}

const MAX_CONSOLE_ENTRIES = 500;
const MAX_BUILD_LOG_CHARS = 200_000;

const SEVERITY_ORDER: Record<DiagnosticItem["severity"], number> = {
	error: 0,
	warning: 1,
	info: 2,
};

function formatTime(ts: number): string {
	const d = new Date(ts);
	const hh = String(d.getHours()).padStart(2, "0");
	const mm = String(d.getMinutes()).padStart(2, "0");
	const ss = String(d.getSeconds()).padStart(2, "0");
	return `${hh}:${mm}:${ss}`;
}

function levelLabel(level: ConsoleEntry["level"] | DiagnosticItem["severity"]): string {
	switch (level) {
		case "error": return t("ERROR", "エラー");
		case "warn": return t("WARN", "警告");
		case "warning": return t("WARNING", "警告");
		case "info": return t("INFO", "情報");
		case "log": return t("LOG", "ログ");
	}
}

function sourceLabel(source: DiagnosticItem["source"]): string {
	switch (source) {
		case "frontmatter": return t("frontmatter", "フロントマター");
		case "html": return t("html", "HTML");
		case "script": return t("script", "スクリプト");
		case "style": return t("style", "スタイル");
		case "citation": return t("citation", "引用");
		case "obsidian": return t("obsidian", "Obsidian");
		case "preview": return t("preview", "プレビュー");
		case "asset": return t("asset", "リソース");
		case "pdf": return t("pdf", "PDF");
		default: return source;
	}
}

export class BottomDrawer {
	private readonly containerEl: HTMLElement;
	private readonly rootEl: HTMLDivElement;
	private readonly headerEl: HTMLDivElement;
	private readonly bodyEl: HTMLDivElement;
	private readonly toggleBtn: HTMLButtonElement;
	private readonly clearBtn: HTMLButtonElement;

	private readonly tabButtons: Record<BottomDrawerTab, HTMLButtonElement>;
	private readonly consoleBadgeEl: HTMLSpanElement;
	private readonly problemsBadgeEl: HTMLSpanElement;

	private readonly consolePaneEl: HTMLDivElement;
	private readonly problemsPaneEl: HTMLDivElement;
	private readonly buildLogPaneEl: HTMLDivElement;
	private readonly buildLogPreEl: HTMLPreElement;

	private readonly onJumpToProblem?: (item: DiagnosticItem) => void;
	private readonly onProblemsChanged?: (count: number) => void;
	private readonly onConsoleErrorsChanged?: (count: number) => void;
	private readonly onClose?: (tab: BottomDrawerTab) => void;
	private readonly onBuildLogVisibilityChanged?: (visible: boolean) => void;

	private activeTab: BottomDrawerTab = "console";
	private collapsed: boolean;
	private consoleItems: ConsoleDisplayItem[] = [];
	private readonly editorDiagnostics = new Map<string, DiagnosticItem[]>();
	private previewDiagnostics: DiagnosticItem[] = [];
	private buildLogLength = 0;
	private followLog = true;

	constructor(containerEl: HTMLElement, options: BottomDrawerOptions = {}) {
		this.containerEl = containerEl;
		this.onJumpToProblem = options.onJumpToProblem;
		this.onProblemsChanged = options.onProblemsChanged;
		this.onConsoleErrorsChanged = options.onConsoleErrorsChanged;
		this.onClose = options.onClose;
		this.onBuildLogVisibilityChanged = options.onBuildLogVisibilityChanged;
		this.collapsed = options.initialCollapsed ?? true;

		const doc = containerEl.ownerDocument;
		this.rootEl = createHtmlElement(doc, "div");
		this.rootEl.className = "pfpdfdian-drawer";

		this.headerEl = createHtmlElement(doc, "div");
		this.headerEl.className = "pfpdfdian-drawer-header";

		const tabsEl = createHtmlElement(doc, "div");
		tabsEl.className = "pfpdfdian-drawer-tabs";

		const consoleBtn = this.createTabButton("console", t("Console", "コンソール"));
		this.consoleBadgeEl = createHtmlElement(doc, "span");
		this.consoleBadgeEl.className = "pfpdfdian-drawer-badge";
		this.consoleBadgeEl.textContent = "0";
		consoleBtn.appendChild(this.consoleBadgeEl);

		const problemsBtn = this.createTabButton("problems", t("Problems", "問題"));
		this.problemsBadgeEl = createHtmlElement(doc, "span");
		this.problemsBadgeEl.className = "pfpdfdian-drawer-badge";
		this.problemsBadgeEl.textContent = "0";
		problemsBtn.appendChild(this.problemsBadgeEl);

		const buildLogBtn = this.createTabButton("build-log", t("Build Log", "ビルドログ"));

		this.tabButtons = {
			console: consoleBtn,
			problems: problemsBtn,
			"build-log": buildLogBtn,
		};

		tabsEl.append(consoleBtn, problemsBtn, buildLogBtn);

		const actionsEl = createHtmlElement(doc, "div");
		actionsEl.className = "pfpdfdian-drawer-actions";

		this.clearBtn = createHtmlElement(doc, "button");
		this.clearBtn.type = "button";
		this.clearBtn.className = "pfpdfdian-drawer-action-btn";
		this.clearBtn.textContent = t("Clear", "消去");
		this.clearBtn.title = t("Clear active drawer tab", "表示中のタブの内容を消去");
		this.clearBtn.addEventListener("click", () => {
			if (this.activeTab === "console") {
				this.clearConsole();
			} else if (this.activeTab === "build-log") {
				this.clearBuildLog();
			} else {
				this.previewDiagnostics = [];
				this.renderProblems();
			}
		});

		this.toggleBtn = createHtmlElement(doc, "button");
		this.toggleBtn.type = "button";
		this.toggleBtn.className = "pfpdfdian-drawer-action-btn";
		this.toggleBtn.title = t("Close drawer", "パネルを閉じる");
		this.toggleBtn.setAttribute("aria-label", this.toggleBtn.title);
		this.toggleBtn.addEventListener("click", () => {
			this.setCollapsed(!this.collapsed);
		});

		actionsEl.append(this.clearBtn, this.toggleBtn);
		this.headerEl.append(tabsEl, actionsEl);

		this.bodyEl = createHtmlElement(doc, "div");
		this.bodyEl.className = "pfpdfdian-drawer-body";

		this.consolePaneEl = createHtmlElement(doc, "div");
		this.consolePaneEl.className = "pfpdfdian-console-list";

		this.problemsPaneEl = createHtmlElement(doc, "div");
		this.problemsPaneEl.className = "pfpdfdian-problems-list";

		this.buildLogPaneEl = createHtmlElement(doc, "div");
		this.buildLogPaneEl.className = "pfpdfdian-build-log-pane";
		this.buildLogPaneEl.tabIndex = 0;
		this.buildLogPaneEl.setAttribute("aria-label", t("Build Log", "ビルドログ"));
		this.buildLogPaneEl.setAttribute("role", "region");
		this.buildLogPaneEl.addEventListener("scroll", () => {
			const pane = this.buildLogPaneEl;
			if (this.isBuildLogOpen && pane.clientHeight > 0) {
				this.followLog = pane.scrollHeight - pane.clientHeight - pane.scrollTop <= 2;
			}
		});

		this.buildLogPreEl = createHtmlElement(doc, "pre");
		this.buildLogPreEl.className = "pfpdfdian-build-log";
		this.buildLogPaneEl.appendChild(this.buildLogPreEl);

		this.bodyEl.append(
			this.consolePaneEl,
			this.problemsPaneEl,
			this.buildLogPaneEl,
		);
		this.rootEl.append(this.createResizer(), this.headerEl, this.bodyEl);
		this.containerEl.appendChild(this.rootEl);

		this.renderConsole();
		this.renderProblems();
		this.renderBuildLogEmptyIfNeeded();
		this.syncLayoutState();
	}

	public get isBuildLogOpen(): boolean {
		return !this.collapsed && this.activeTab === "build-log";
	}

	public openTab(tab: BottomDrawerTab, focus = false): void {
		this.activeTab = tab;
		this.collapsed = false;
		this.syncLayoutState();
		if (this.isBuildLogOpen && this.followLog) this.buildLogPaneEl.scrollTop = this.buildLogPaneEl.scrollHeight;
		if (focus) this.tabButtons[tab].focus({ preventScroll: true });
	}

	public setCollapsed(collapsed: boolean): void {
		const returnFocus = collapsed && this.rootEl.contains(this.rootEl.ownerDocument.activeElement);
		this.collapsed = collapsed;
		this.syncLayoutState();
		if (returnFocus) this.onClose?.(this.activeTab);
	}

	private createResizer(): HTMLElement {
		const handle = createHtmlElement(this.rootEl.ownerDocument, "div");
		handle.className = "pfpdfdian-drawer-resizer";
		handle.tabIndex = 0;
		handle.setAttribute("role", "separator");
		handle.setAttribute("aria-label", t("Resize drawer", "パネルの高さを調整"));
		handle.setAttribute("aria-orientation", "horizontal");
		const min = 15, max = 60;
		let height = 28;
		handle.setAttribute("aria-valuemin", String(min));
		handle.setAttribute("aria-valuemax", String(max));
		handle.setAttribute("aria-controls", this.containerEl.id);
		const resize = (percent: number) => {
			height = Math.round(Math.max(min, Math.min(max, percent)));
			this.containerEl.style.setProperty("--pfpdfdian-drawer-height", height + "%");
			handle.setAttribute("aria-valuenow", String(height));
			handle.setAttribute("aria-valuetext", height + "%");
		};
		resize(height);
		handle.addEventListener("keydown", event => {
			const heights: Record<string, number> = { ArrowUp: height + 5, ArrowDown: height - 5, Home: min, End: max };
			if (!Object.hasOwn(heights, event.key)) return;
			event.preventDefault();
			resize(heights[event.key]);
		});
		let startY = 0, startHeight = 0, availableHeight = 0;
		handle.addEventListener("pointerdown", event => {
			if (event.button !== 0 || !event.isPrimary) return;
			startY = event.clientY;
			startHeight = height;
			availableHeight = this.containerEl.getBoundingClientRect().height * 100 / height;
			if (!availableHeight) return;
			handle.setPointerCapture(event.pointerId);
			this.containerEl.classList.add("is-resizing");
		});
		handle.addEventListener("pointermove", event => {
			if (handle.hasPointerCapture(event.pointerId)) resize(startHeight + 100 * (startY - event.clientY) / availableHeight);
		});
		handle.addEventListener("lostpointercapture", () => this.containerEl.classList.remove("is-resizing"));
		return handle;
	}

	public addConsoleEntry(entry: ConsoleEntry): void {
		this.consoleItems.push({
			level: entry.level,
			message: entry.message,
			timestamp: entry.timestamp,
		});
		if (this.consoleItems.length > MAX_CONSOLE_ENTRIES) {
			this.consoleItems.splice(0, this.consoleItems.length - MAX_CONSOLE_ENTRIES);
		}
		this.renderConsole();
	}

	public addRuntimeError(error: PreviewRuntimeError): void {
		let locSuffix = "";
		if (error.line !== undefined) {
			locSuffix = error.column === undefined
				? t(" (line {line})", "（{line} 行）", { line: error.line })
				: t(" (line {line}:{column})", "（{line} 行 {column} 列）", { line: error.line, column: error.column });
		}
		this.consoleItems.push({
			level: "error",
			message: `${error.message}${locSuffix}`,
			stack: error.stack,
			timestamp: error.timestamp,
		});
		if (this.consoleItems.length > MAX_CONSOLE_ENTRIES) {
			this.consoleItems.splice(0, this.consoleItems.length - MAX_CONSOLE_ENTRIES);
		}
		this.renderConsole();
	}

	public clearConsole(): void {
		this.consoleItems = [];
		this.renderConsole();
	}

	public setEditorDiagnostics(
		filePath: string,
		items: readonly DiagnosticItem[],
	): void {
		if (items.length === 0) {
			this.editorDiagnostics.delete(filePath);
		} else {
			this.editorDiagnostics.set(filePath, [...items]);
		}
		this.renderProblems();
	}

	public retainEditorDiagnosticsForFiles(filePaths: ReadonlySet<string>): void {
		for (const key of Array.from(this.editorDiagnostics.keys())) {
			if (!filePaths.has(key)) {
				this.editorDiagnostics.delete(key);
			}
		}
		this.renderProblems();
	}

	public setPreviewDiagnostics(items: readonly DiagnosticItem[]): void {
		this.previewDiagnostics = [...items];
		this.renderProblems();
	}

	public clearDiagnostics(): void {
		this.editorDiagnostics.clear();
		this.previewDiagnostics = [];
		this.renderProblems();
	}

	public appendBuildLog(
		text: string,
		stream: "stdout" | "stderr" | "system" | "failure" = "stdout",
	): void {
		if (!text) {
			return;
		}
		if (this.buildLogLength === 0) {
			this.buildLogPreEl.replaceChildren();
		}
		text = text.slice(-MAX_BUILD_LOG_CHARS);
		const span = createHtmlElement(this.rootEl.ownerDocument, "span");
		span.className = `pfpdfdian-build-log-${stream}`;
		span.textContent = text;
		this.buildLogPreEl.appendChild(span);
		this.buildLogLength += text.length;

		if (this.buildLogLength > MAX_BUILD_LOG_CHARS) {
			while (
				this.buildLogLength > MAX_BUILD_LOG_CHARS * 0.8 &&
				this.buildLogPreEl.firstChild && this.buildLogPreEl.firstChild !== span
			) {
				const removedLen = this.buildLogPreEl.firstChild.textContent?.length ?? 0;
				this.buildLogPreEl.removeChild(this.buildLogPreEl.firstChild);
				this.buildLogLength = Math.max(0, this.buildLogLength - removedLen);
			}
		}

		if (this.isBuildLogOpen && this.followLog) this.buildLogPaneEl.scrollTop = this.buildLogPaneEl.scrollHeight;
	}

	public clearBuildLog(): void {
		this.buildLogPreEl.replaceChildren();
		this.buildLogLength = 0;
		this.followLog = true;
		this.renderBuildLogEmptyIfNeeded();
	}

	public destroy(): void {
		this.rootEl.remove();
	}

	private createTabButton(
		tab: BottomDrawerTab,
		label: string,
	): HTMLButtonElement {
		const btn = createHtmlElement(this.rootEl.ownerDocument, "button");
		btn.type = "button";
		btn.className = "pfpdfdian-drawer-tab";
		btn.dataset.tab = tab;

		const labelSpan = createHtmlElement(this.rootEl.ownerDocument, "span");
		labelSpan.textContent = label;
		btn.appendChild(labelSpan);

		btn.addEventListener("click", () => {
			if (this.activeTab === tab && !this.collapsed) {
				this.setCollapsed(true);
			} else {
				this.openTab(tab);
			}
		});
		return btn;
	}

	private syncLayoutState(): void {
		this.containerEl.classList.toggle("is-collapsed", this.collapsed);
		this.containerEl.inert = this.collapsed;
		this.onBuildLogVisibilityChanged?.(this.isBuildLogOpen);
		this.toggleBtn.textContent = "×";
		this.toggleBtn.setAttribute(
			"aria-expanded",
			this.collapsed ? "false" : "true",
		);

		for (const tab of ["console", "problems", "build-log"] as const) {
			const isActive = this.activeTab === tab;
			this.tabButtons[tab].classList.toggle("is-active", isActive);
			this.tabButtons[tab].setAttribute("aria-pressed", String(isActive));
		}

		this.consolePaneEl.hidden = this.activeTab !== "console";
		this.problemsPaneEl.hidden = this.activeTab !== "problems";
		this.buildLogPaneEl.hidden = this.activeTab !== "build-log";
	}

	private renderConsole(): void {
		this.consolePaneEl.replaceChildren();

		const errorCount = this.consoleItems.filter(
			(item) => item.level === "error",
		).length;
		this.onConsoleErrorsChanged?.(errorCount);
		this.consoleBadgeEl.textContent = String(this.consoleItems.length);
		this.consoleBadgeEl.hidden = this.consoleItems.length === 0;
		this.consoleBadgeEl.classList.toggle("has-errors", errorCount > 0);

		if (this.consoleItems.length === 0) {
			const empty = createHtmlElement(this.rootEl.ownerDocument, "div");
			empty.className = "pfpdfdian-drawer-empty";
			empty.textContent = t("No console output from Live Preview.", "ライブプレビューのコンソール出力はありません。");
			this.consolePaneEl.appendChild(empty);
			return;
		}

		for (const item of this.consoleItems) {
			const row = createHtmlElement(this.rootEl.ownerDocument, "div");
			row.className = `pfpdfdian-console-row pfpdfdian-console-${item.level}`;

			const meta = createHtmlElement(this.rootEl.ownerDocument, "span");
			meta.className = "pfpdfdian-console-meta";
			meta.textContent = `[${formatTime(item.timestamp)}] ${levelLabel(item.level)}`;

			const msg = createHtmlElement(this.rootEl.ownerDocument, "span");
			msg.className = "pfpdfdian-console-message";
			msg.textContent = item.message;

			row.append(meta, msg);

			if (item.stack) {
				const stackEl = createHtmlElement(this.rootEl.ownerDocument, "pre");
				stackEl.className = "pfpdfdian-console-stack";
				stackEl.textContent = item.stack;
				row.appendChild(stackEl);
			}

			this.consolePaneEl.appendChild(row);
		}

		this.consolePaneEl.scrollTop = this.consolePaneEl.scrollHeight;
	}

	private collectMergedDiagnostics(): DiagnosticItem[] {
		const merged: DiagnosticItem[] = [];
		const seen = new Set<string>();

		const pushUnique = (item: DiagnosticItem): void => {
			const key = `${item.severity}|${item.source}|${item.filePath ?? ""}|${item.line}|${item.message}`;
			if (!seen.has(key)) {
				seen.add(key);
				merged.push(item);
			}
		};

		for (const items of this.editorDiagnostics.values()) {
			for (const item of items) {
				pushUnique(item);
			}
		}
		for (const item of this.previewDiagnostics) {
			pushUnique(item);
		}

		merged.sort((a, b) => {
			const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
			if (sevDiff !== 0) return sevDiff;
			const fileA = a.filePath ?? "";
			const fileB = b.filePath ?? "";
			if (fileA !== fileB) return fileA < fileB ? -1 : 1;
			return a.line - b.line;
		});

		return merged;
	}

	private renderProblems(): void {
		this.problemsPaneEl.replaceChildren();
		const items = this.collectMergedDiagnostics();

		const errorCount = items.filter((item) => item.severity === "error").length;
		const warnCount = items.filter(
			(item) => item.severity === "warning",
		).length;

		this.problemsBadgeEl.textContent = String(items.length);
		this.problemsBadgeEl.hidden = items.length === 0;
		this.onProblemsChanged?.(errorCount + warnCount);
		this.problemsBadgeEl.classList.toggle("has-errors", errorCount > 0);
		this.problemsBadgeEl.classList.toggle(
			"has-warnings",
			errorCount === 0 && warnCount > 0,
		);

		if (items.length === 0) {
			const empty = createHtmlElement(this.rootEl.ownerDocument, "div");
			empty.className = "pfpdfdian-drawer-empty";
			empty.textContent = t("No problems detected.", "問題は見つかりませんでした。");
			this.problemsPaneEl.appendChild(empty);
			return;
		}

		for (const item of items) {
			const row = createHtmlElement(this.rootEl.ownerDocument, "button");
			row.type = "button";
			row.className = `pfpdfdian-problem-row pfpdfdian-problem-${item.severity}`;

			const sev = createHtmlElement(this.rootEl.ownerDocument, "span");
			sev.className = "pfpdfdian-problem-severity";
			sev.textContent = levelLabel(item.severity);

			const msg = createHtmlElement(this.rootEl.ownerDocument, "span");
			msg.className = "pfpdfdian-problem-message";
			msg.textContent = item.message;

			const loc = createHtmlElement(this.rootEl.ownerDocument, "span");
			loc.className = "pfpdfdian-problem-loc";
			const fileLabel = item.filePath
				? item.filePath.split("/").pop() ?? item.filePath
				: "";
			const source = sourceLabel(item.source);
			loc.textContent = fileLabel
				? t("{file}:{line} ({source})", "{file}:{line}（{source}）", { file: fileLabel, line: item.line, source })
				: t("L{line} ({source})", "{line} 行（{source}）", { line: item.line, source });

			row.append(sev, msg, loc);
			row.addEventListener("click", () => {
				this.onJumpToProblem?.(item);
			});
			this.problemsPaneEl.appendChild(row);
		}
	}

	private renderBuildLogEmptyIfNeeded(): void {
		if (this.buildLogLength > 0) {
			return;
		}
		const placeholder = createHtmlElement(this.rootEl.ownerDocument, "span");
		placeholder.className = "pfpdfdian-build-log-system";
		placeholder.textContent =
			t("No pfpdf build executed yet. Click Build PDF to compile on demand.", "「PDF をビルド」を選ぶと、ここにログが表示されます。");
		this.buildLogPreEl.appendChild(placeholder);
	}
}
