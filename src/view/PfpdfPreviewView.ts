import { ItemView, MarkdownView, Notice, TFile, type WorkspaceLeaf } from "obsidian";
import type { BibEntry } from "../core/bibtex";
import type { PreviewMode, PreviewPageState, PreviewZoom } from "../core/previewZoom";
import { fnv1aHash } from "../core/hash";
import {
	getParentFolder,
	normalizeVaultPath,
	resolveDocumentTarget,
	setFolderScope,
	type DocumentTarget,
	type SavedTemplate,
} from "../core/projectScope";
import { getDocumentTemplate, setDocumentTemplate } from "../core/settings";
import type { BuildScope, DiagnosticItem } from "../core/types";
import { t } from "../i18n";
import type { PfpdfBuildResult } from "../pdf/pfpdfResult";
import { EmbeddedPdfViewer } from "../pdf/pdfViewer";
import { readPdfBytes } from "../pdf/vaultFiles";
import type { PdfBuildOptions } from "../pdfBuildController";
import type { InlinedPreviewDocument } from "../preview/assetInliner";
import { LivePreviewHost } from "../preview/livePreviewHost";
import { BottomDrawer } from "./bottomDrawer";
import { computeStatusBarClearance } from "./layoutClearance";
import { PreviewControls } from "./previewControls";
import { PreviewDocumentSession } from "./PreviewDocumentSession";
import { PreviewRenderer, type PreviewRendererHost, type RefreshOptions } from "./PreviewRenderer";
import { PreviewSourceWatcher } from "./PreviewSourceWatcher";
import { PreviewSync } from "./PreviewSync";
import { TemplateDirectoryModal } from "./templateDirectoryModal";

export const VIEW_TYPE_PFPDF_PREVIEW = "pfpdfdian-preview";

export interface PfpdfPreviewPluginHost extends PreviewRendererHost {
	getFirstFolderMarkdownFile(folderPath: string): TFile | null;
	canFollowFile(view: PfpdfPreviewView, file: TFile): boolean;
	notifySettingsChanged(target?: DocumentTarget): void;
	setLivePreviewScripts(enabled: boolean): Promise<boolean>;
	folderScopeChanged(folder: string, origin: PfpdfPreviewView): void;
	saveSettings(): Promise<void>;
	getEditorDiagnosticsForFiles(
		filePaths: readonly string[],
	): Map<string, DiagnosticItem[]>;
	buildPdfOnDemand(options?: PdfBuildOptions): Promise<PfpdfBuildResult | null>;
	cancelPdfBuild(): boolean;
	isPdfBuilding(): boolean;
	openFrontMatterModal(file: TFile, onSaved?: () => void): void;
}

export class PfpdfPreviewView extends ItemView {
	private readonly plugin: PfpdfPreviewPluginHost;

	private mode: PreviewMode = "live";
	private pinned = false;
	private sourceWatcher: PreviewSourceWatcher | null = null;
	private readonly session = new PreviewDocumentSession();
	private lastBlockedNoticeKey = "";
	private readonly sync: PreviewSync;
	private readonly renderer: PreviewRenderer;

	private controls: PreviewControls | null = null;
	private readonly zoom: Record<PreviewMode, PreviewZoom> = { live: "fit-width", pdf: "fit-width" };
	private readonly pageStates: Record<PreviewMode, PreviewPageState> = {
		live: { currentPage: 0, pageCount: 0, effectiveScale: 1 },
		pdf: { currentPage: 0, pageCount: 0, effectiveScale: 1 },
	};

	private livePaneEl: HTMLDivElement | null = null;
	private pdfPaneEl: HTMLDivElement | null = null;
	private liveEmptyEl: HTMLDivElement | null = null;
	private templateStatus: HTMLDivElement | null = null;

	private liveHost: LivePreviewHost | null = null;
	private pdfViewer: EmbeddedPdfViewer | null = null;
	private drawer: BottomDrawer | null = null;

	private statusBarObserver: ResizeObserver | null = null;
	private observedStatusBarEl: HTMLElement | null = null;
	private clearanceRafId: number | null = null;
	private clearanceRafWin: Window | null = null;
	private lastStatusBarClearancePx: number | null = null;
	private isViewOpen = false;

	constructor(leaf: WorkspaceLeaf, plugin: PfpdfPreviewPluginHost) {
		super(leaf);
		this.plugin = plugin;
		this.sync = new PreviewSync(
			this.app,
			name => this.isFileBound(name),
			() => this.mode === "live" && this.plugin.settings.enableSyncScroll,
			(line, name) => this.liveHost?.scrollToLine(line, name),
		);
		this.renderer = new PreviewRenderer(this.app, this.session, plugin, {
			templateChanged: () => {
				if (this.isViewOpen) this.refreshPreview({ immediate: true });
			},
			sourcesCollected: files => this.syncEditorDiagnostics(files),
			rendered: (document, issue, options) => this.showPreview(document, issue, options),
		});
	}

	public override getViewType(): string {
		return VIEW_TYPE_PFPDF_PREVIEW;
	}

	public override getDisplayText(): string {
		if (this.session.target?.scope === "folder") return `pfpdf: ${this.session.target.path}`;
		return this.session.file ? `pfpdf: ${this.session.file.basename}` : t("pfpdf Preview", "pfpdf プレビュー");
	}

	public override getIcon(): string {
		return "file-text";
	}

	public getBoundFile(): TFile | null {
		return this.session.file;
	}

	public isPinned(): boolean { return this.pinned; }

	public showsDocument(target: DocumentTarget): boolean {
		return this.session.shows(target);
	}

	public getPrimaryFilePath(): string | null {
		return this.session.primaryFilePath;
	}

	public isFileBound(filePath: string): boolean {
		return this.isViewOpen && this.session.contains(filePath);
	}

	public getBoundScopeFiles(): ReadonlySet<string> {
		return this.session.files;
	}

	public async getCitationEntries(file: TFile, content: string): Promise<BibEntry[]> {
		if (!this.isViewOpen) return [];
		return this.renderer.getCitationEntries(file, content);
	}

	public override async onOpen(): Promise<void> {
		this.isViewOpen = true;
		const root = this.contentEl;
		root.empty();
		root.addClass("pfpdfdian-preview-container");

		const paneHost = root.createDiv({ cls: "pfpdfdian-pane-host" });
		this.livePaneEl = paneHost.createDiv({ cls: "pfpdfdian-live-pane" });
		this.templateStatus = this.livePaneEl.createDiv({ cls: "pfpdfdian-template-status", attr: { role: "status" } });
		this.templateStatus.hidden = true;
		this.liveEmptyEl = this.livePaneEl.createDiv({
			cls: "pfpdfdian-live-empty",
			text: t("Open a Markdown note to preview it with pfpdfdian.", "Markdown ノートを開くと、ここにプレビューが表示されます。"),
		});

		this.pdfPaneEl = paneHost.createDiv({ cls: "pfpdfdian-pdf-pane" });
		this.pdfPaneEl.hidden = true;

		const drawerContainer = root.createDiv({
			cls: "pfpdfdian-drawer-container",
		});
		drawerContainer.id = `pfpdfdian-drawer-${crypto.randomUUID()}`;

		this.controls = new PreviewControls(root, {
			setMode: mode => this.setMode(mode),
			setZoom: zoom => {
				this.zoom[this.mode] = zoom;
				this.controls?.setPageState(zoom, this.pageStates[this.mode]);
				if (this.mode === "live") this.liveHost?.setZoom(zoom);
				else void this.pdfViewer?.setZoom(zoom);
			},
			jumpToPage: page => {
				if (this.mode === "live") this.liveHost?.jumpToPage(page);
				else this.pdfViewer?.jumpToPage(page);
			},
			build: () => void this.triggerManualPdfBuild(false),
			setScope: scope => void this.switchScope(scope).finally(() => this.syncToolbarState()),
			setTemplate: template => {
				if (this.session.target) this.saveTemplate(this.session.target, template);
			},
			chooseLocalTemplate: () => {
				const target = this.session.target;
				const vaultRoot = this.plugin.getVaultBasePath();
				if (target && vaultRoot) new TemplateDirectoryModal(this.app, vaultRoot, template => {
					if (this.showsDocument(target)) this.saveTemplate(target, template);
				}).open();
			},
			togglePin: () => {
				this.pinned = !this.pinned;
				this.syncToolbarState();
			},
			setScripts: enabled => void this.plugin.setLivePreviewScripts(enabled),
			toggleSync: () => void this.toggleSyncScroll(),
			rerun: () => this.rerunScripts(),
			editFrontMatter: () => this.openFrontMatterForCurrentScope(),
			openDrawer: tab => this.drawer?.openTab(tab, true),
			toggleBuildLog: () => {
				if (this.drawer?.isBuildLogOpen) this.drawer.setCollapsed(true);
				else this.drawer?.openTab("build-log");
			},
		}, drawerContainer.id);
		this.controls.load();

		this.drawer = new BottomDrawer(drawerContainer, {
			onProblemsChanged: count => this.controls?.setIssueCount("problems", count),
			onConsoleErrorsChanged: count => this.controls?.setIssueCount("console", count),
			onClose: tab => this.controls?.focusDrawerTrigger(tab),
			onBuildLogVisibilityChanged: visible => this.controls?.setBuildLogOpen(visible),
			initialCollapsed: true,
			onJumpToProblem: (item) => {
				void this.sync.jumpToFileLocation(
					item.filePath ?? this.session.file?.path ?? null,
					item.line,
					item.column,
				);
			},
		});

		const settings = this.plugin.settings;
		this.liveHost = new LivePreviewHost({
			container: this.livePaneEl,
			enableScripts: settings.enableScriptsInLivePreview,
			allowExternalResources: settings.allowExternalResourcesInLivePreview,
			liveDebounceMs: settings.liveDebounceMs,
			scriptDebounceMs: settings.scriptDebounceMs,
			isCursorSyncEnabled: this.sync.enabled,
			onConsole: (entry) => {
				this.drawer?.addConsoleEntry(entry);
			},
			onError: (error) => {
				this.drawer?.addRuntimeError(error);
			},
			onPageState: state => this.onPageState("live", state),
			onInverseSync: (location) => {
				void this.sync.handleInverseSync(location);
			},
		});
		this.liveHost.getIframe().hidden = true;

		this.pdfViewer = new EmbeddedPdfViewer(this.pdfPaneEl, {
			readPdf: pdfPath => readPdfBytes(this.app.vault, this.plugin.getVaultBasePath(), pdfPath),
			onPageState: state => this.onPageState("pdf", state),
		});

		this.registerWorkspaceListeners();
		this.setupStatusBarClearanceObserver();
		this.syncToolbarState();

		const activeFile = this.findInitialTargetFile();
		if (activeFile) {
			this.bindFile(activeFile, true);
		}
	}

	public override onResize(): void {
		super.onResize();
		this.scheduleStatusBarClearanceSync();
	}

	public override async onClose(): Promise<void> {
		this.isViewOpen = false;
		if (this.sourceWatcher) this.removeChild(this.sourceWatcher);
		this.sourceWatcher = null;
		this.session.clear();
		this.teardownStatusBarClearanceObserver();
		this.liveHost?.destroy();
		this.liveHost = null;
		this.pdfViewer?.destroy();
		this.pdfViewer = null;
		this.controls?.unload();
		this.controls = null;
		this.drawer?.destroy();
		this.drawer = null;
		this.renderer.clear();
		this.plugin.notifyPreviewBindingChanged();
	}

	public bindFile(file: TFile, immediate = false): void {
		const { defaultBuildScope, folderScopes } = this.plugin.settings;
		const target = resolveDocumentTarget(file.path, defaultBuildScope, folderScopes);
		if (!this.session.bind(file, target)) return;
		this.lastBlockedNoticeKey = "";
		this.sync.reset();
		this.drawer?.clearConsole();
		if (this.templateStatus) this.templateStatus.hidden = true;
		void this.pdfViewer?.clear();
		this.setMode("live");
		this.plugin.notifyPreviewBindingChanged();
		this.refreshPreview({ immediate, forceFullReload: true });
	}

	private saveTemplate(target: DocumentTarget, template: SavedTemplate | null): void {
		setDocumentTemplate(this.plugin.settings, target, template);
		this.plugin.notifySettingsChanged(target);
		void this.plugin.saveSettings().catch(() => new Notice(t("Could not save the template selection.", "テンプレートの選択を保存できませんでした。")));
	}

	public setMode(mode: PreviewMode): void {
		this.mode = mode;
		if (this.livePaneEl) {
			this.livePaneEl.hidden = mode !== "live";
		}
		if (this.pdfPaneEl) {
			this.pdfPaneEl.hidden = mode !== "pdf";
		}
		this.syncToolbarState();
	}

	public rerunScripts(): void {
		this.drawer?.clearConsole();
		this.liveHost?.rerunScripts();
	}

	public syncLivePreviewOptions(): void {
		const settings = this.plugin.settings;
		this.liveHost?.setOptions({
			enableScripts: settings.enableScriptsInLivePreview,
			allowExternalResources: settings.allowExternalResourcesInLivePreview,
			liveDebounceMs: settings.liveDebounceMs,
			scriptDebounceMs: settings.scriptDebounceMs,
		});
		this.syncToolbarState();
	}

	public syncSettingsFromPlugin(): void {
		const settings = this.plugin.settings;
		this.renderer.invalidateTemplate();
		this.syncLivePreviewOptions();
		if (this.session.file) {
			const target = resolveDocumentTarget(this.session.file.path, settings.defaultBuildScope, settings.folderScopes);
			if (this.showsDocument(target)) this.refreshPreview({ immediate: false });
			else this.bindFile(this.session.file, true);
		}
	}

	public updateEditorDiagnostics(
		filePath: string,
		items: readonly DiagnosticItem[],
	): void {
		const norm = normalizeVaultPath(filePath);
		if (this.session.files.has(norm) || this.isFileBound(norm)) {
			this.drawer?.setEditorDiagnostics(norm, items);
		}
	}

	public showDoctorOutput(result: PfpdfBuildResult): void {
		this.drawer?.clearBuildLog();
		this.drawer?.appendBuildLog(
			`$ ${result.command} ${result.args.join(" ")}\n`,
			"system",
		);
		if (result.stdout) {
			this.drawer?.appendBuildLog(result.stdout, "stdout");
		}
		if (result.stderr) {
			this.drawer?.appendBuildLog(result.stderr, "stderr");
		}
		this.drawer?.appendBuildLog(
			`\n[${result.classification}] (${result.durationMs}ms)\n`,
			result.success ? "system" : "failure",
		);
		this.drawer?.openTab("build-log");
	}

	public async triggerManualPdfBuild(exportPermanent = false): Promise<void> {
		if (this.plugin.isPdfBuilding()) {
			const cancelled = this.plugin.cancelPdfBuild();
			if (cancelled) {
				this.drawer?.appendBuildLog(t("\nCancelling pfpdf build...\n", "\npfpdf のビルドをキャンセルしています…\n"), "system");
			}
			this.syncToolbarState();
			return;
		}

		const target = this.session.file ?? (this.session.target ? null : this.findInitialTargetFile());
		if (!target) {
			new Notice(t("Open a Markdown note before building a PDF.", "PDF をビルドするには、Markdown ノートを開いてください。"));
			return;
		}
		if (!this.session.file) {
			this.bindFile(target, true);
		}

		this.controls?.setBuilding(true);
		const buildSourceHash = this.session.latestSourceHash || fnv1aHash(target.path + ":" + Date.now());
		const buildDocument = this.session.target;
		let started = false;
		try {
			const result = await this.plugin.buildPdfOnDemand({
				targetFile: target,
				exportPermanent,
				callbacks: {
					onStart: ({ command, args, cwd }) => {
						started = true;
						this.drawer?.clearBuildLog();
						this.drawer?.openTab("build-log");
						this.drawer?.appendBuildLog(
							exportPermanent
								? t("Starting on-demand pfpdf export for {path}…\n", "{path} から PDF をエクスポートします。\n", { path: target.path })
								: t("Starting on-demand pfpdf build for {path}…\n", "{path} から PDF をビルドします。\n", { path: target.path }),
							"system",
						);
						this.drawer?.appendBuildLog(
							t("cwd: {cwd}\n$ {command}\n\n", "作業フォルダー: {cwd}\n$ {command}\n\n", { cwd, command: [command, ...args].join(" ") }),
							"system",
						);
					},
					onStdout: (chunk) => {
						this.drawer?.appendBuildLog(chunk, "stdout");
					},
					onStderr: (chunk) => {
						this.drawer?.appendBuildLog(chunk, "stderr");
					},
				},
			});

			if (!result) {
				return;
			}

			if (!started) this.drawer?.clearBuildLog();
			this.drawer?.appendBuildLog(
				`\n[${result.classification}] (${result.durationMs}ms)\n`,
				result.success || result.cancelled ? "system" : "failure",
			);

			if (result.cancelled) {
				new Notice(t("pfpdf build cancelled.", "pfpdf のビルドをキャンセルしました。"));
				return;
			}

			if (!result.success || !result.outputPath) {
				this.drawer?.openTab("build-log");
				new Notice(t("pfpdf build failed: {reason}", "pfpdf のビルドに失敗しました。{reason}", { reason: result.classification }));
				return;
			}

			if (this.drawer?.isBuildLogOpen) this.drawer.setCollapsed(true);
			if (this.session.target !== buildDocument || !this.isViewOpen) return;
			this.setMode("pdf");
			if (this.pdfViewer) {
				await this.pdfViewer.renderPdfFile(
					result.outputPath,
					buildSourceHash,
					result.contentLayout,
				);
				this.pdfViewer.updateSourceHash(this.session.latestSourceHash);
			}
			new Notice(
				exportPermanent
					? t("Exported PDF: {path}", "PDF を {path} にエクスポートしました。", { path: result.outputPath })
					: t("PDF built successfully.", "PDF をビルドしました。"),
			);
		} catch (error) {
			if (!started) this.drawer?.clearBuildLog();
			const message = t("PDF build failed: {reason}", "PDF のビルドに失敗しました。{reason}", { reason: error instanceof Error ? error.message : String(error) });
			this.drawer?.appendBuildLog(message + "\n", "failure");
			this.drawer?.openTab("build-log");
			new Notice(message);
		} finally {
			this.controls?.setBuilding(false);
		}
	}

	private onPageState(mode: PreviewMode, state: PreviewPageState): void {
		this.pageStates[mode] = state;
		if (this.mode === mode) this.controls?.setPageState(this.zoom[mode], state);
	}

	private syncToolbarState(): void {
		const settings = this.plugin.settings;
		const scope = this.session.target?.scope ?? "file";
		const target = this.session.target?.path ?? "";
		this.controls?.setSettings({
			mode: this.mode, scope, target, pinned: this.pinned,
			hasFile: this.session.file !== null,
			sync: settings.enableSyncScroll, scripts: settings.enableScriptsInLivePreview,
			template: this.session.target ? getDocumentTemplate(settings, this.session.target) : null,
			canSetFolder: scope === "folder" || Boolean(this.session.file && getParentFolder(this.session.file.path)),
			effectiveTemplate: this.session.effectiveTemplate,
		});
		this.controls?.setBuilding(this.plugin.isPdfBuilding());
		this.controls?.setPageState(this.zoom[this.mode], this.pageStates[this.mode]);
	}

	private async switchScope(targetScope: BuildScope): Promise<void> {
		const folderPath = this.session.target?.scope === "folder"
			? this.session.target.path : this.session.file && getParentFolder(this.session.file.path);
		if (folderPath === null) {
			new Notice(t("Open a Markdown note to set build scope.", "ビルドの対象を選ぶには、Markdown ノートを開いてください。"));
			return;
		}
		if (targetScope === "folder" && folderPath === "") {
			new Notice(
				t("Folder scope cannot be enabled at the Vault root; staying in File scope.", "保管庫の直下ではフォルダーを文書にまとめられません。現在のノートだけを対象にします。"),
			);
			return;
		}

		this.plugin.settings.folderScopes = setFolderScope(
			this.plugin.settings.folderScopes,
			folderPath,
			targetScope,
		);
		if (!this.session.file) this.clearDeletedTarget();
		this.plugin.folderScopeChanged(folderPath, this);
		await this.plugin.saveSettings().catch(() => new Notice(t("Could not save the folder build scope.", "フォルダーのビルド対象を保存できませんでした。")));
	}

	private async toggleSyncScroll(): Promise<void> {
		this.plugin.settings.enableSyncScroll =
			!this.plugin.settings.enableSyncScroll;
		await this.plugin.saveSettings();
		this.syncToolbarState();
	}

	private openFrontMatterForCurrentScope(): void {
		const targetPath = this.session.target?.scope === "folder"
			? this.plugin.getFirstFolderMarkdownFile(this.session.target.path)?.path
			: this.session.file?.path;
		if (!targetPath) {
			new Notice(t("No active Markdown note to edit front matter.", "フロントマターを編集するには、Markdown ノートを開いてください。"));
			return;
		}
		const abstractFile = this.app.vault.getAbstractFileByPath(targetPath);
		if (!(abstractFile instanceof TFile)) {
			new Notice(t("Cannot open front matter for {path}.", "{path} のフロントマターを開けません。", { path: targetPath }));
			return;
		}
		this.plugin.openFrontMatterModal(abstractFile, () => {
			this.refreshPreview({ immediate: true, forceFullReload: true });
		});
	}

	private findInitialTargetFile(): TFile | null {
		const activeFile = this.app.workspace.getActiveFile();
		if (activeFile && activeFile.extension === "md") {
			return activeFile;
		}
		const mdLeaves = this.app.workspace.getLeavesOfType("markdown");
		for (const leaf of mdLeaves) {
			if (leaf.view instanceof MarkdownView && leaf.view.file) {
				return leaf.view.file;
			}
		}
		return null;
	}

	private registerWorkspaceListeners(): void {
		this.sourceWatcher = this.addChild(new PreviewSourceWatcher(this.app, this.session, {
			settings: () => this.plugin.settings,
			isPinned: () => this.pinned,
			canFollow: file => this.plugin.canFollowFile(this, file),
			bind: file => this.bindFile(file, true),
			syncCursor: (file, editor) => this.sync.forward(file.path, editor),
			refresh: options => this.refreshPreview(options),
			invalidateBibliography: name => this.renderer.invalidateBibliography(name),
			firstChapter: folder => this.plugin.getFirstFolderMarkdownFile(folder),
			clearTarget: keepFolder => this.clearDeletedTarget(keepFolder),
			updateToolbar: () => this.syncToolbarState(),
			reloadSettings: () => this.syncSettingsFromPlugin(),
		}));

		this.sync.register(this.sourceWatcher);

		// Keep bottom status-bar clearance in sync across workspace layout, resize, and theme changes
		this.registerEvent(
			this.app.workspace.on("layout-change", () => {
				this.scheduleStatusBarClearanceSync();
			}),
		);
		this.registerEvent(
			this.app.workspace.on("resize", () => {
				this.scheduleStatusBarClearanceSync();
			}),
		);
		this.registerEvent(
			this.app.workspace.on("css-change", () => {
				this.scheduleStatusBarClearanceSync();
			}),
		);
		const ownerWin = this.contentEl.ownerDocument?.defaultView ?? window;
		this.registerDomEvent(ownerWin, "resize", () => {
			this.scheduleStatusBarClearanceSync();
		});
	}

	private clearDeletedTarget(keepFolder = false): void {
		this.session.clear(keepFolder);
		this.sync.reset();
		this.liveHost?.clearDocument();
		this.renderer.invalidateTemplate();
		if (this.templateStatus) this.templateStatus.hidden = true;
		void this.pdfViewer?.clear();
		this.setMode("live");
		this.plugin.notifyPreviewBindingChanged();
		this.refreshPreview();
	}

	private setupStatusBarClearanceObserver(): void {
		this.teardownStatusBarClearanceObserver();

		const ownerWin = this.contentEl.ownerDocument?.defaultView ?? window;
		if (typeof ownerWin.ResizeObserver === "function") {
			this.statusBarObserver = new ownerWin.ResizeObserver(() => {
				this.scheduleStatusBarClearanceSync();
			});
			this.statusBarObserver.observe(this.contentEl);
		}

		this.syncStatusBarClearance();
		this.scheduleStatusBarClearanceSync();
	}

	private teardownStatusBarClearanceObserver(): void {
		if (this.clearanceRafId !== null) {
			(this.clearanceRafWin ?? window).cancelAnimationFrame(
				this.clearanceRafId,
			);
			this.clearanceRafId = null;
			this.clearanceRafWin = null;
		}
		this.statusBarObserver?.disconnect();
		this.statusBarObserver = null;
		this.observedStatusBarEl = null;
		this.lastStatusBarClearancePx = null;
		this.contentEl.style.removeProperty("--pfpdfdian-status-bar-clearance");
		this.contentEl.classList.remove("pfpdfdian-no-status-bar-clearance");
	}

	private scheduleStatusBarClearanceSync(): void {
		if (!this.isViewOpen || this.clearanceRafId !== null) {
			return;
		}
		const rafWin = this.contentEl.ownerDocument?.defaultView ?? window;
		this.clearanceRafWin = rafWin;
		this.clearanceRafId = rafWin.requestAnimationFrame(() => {
			this.clearanceRafId = null;
			this.clearanceRafWin = null;
			this.syncStatusBarClearance();
		});
	}

	private syncStatusBarClearance(): void {
		if (!this.isViewOpen) {
			return;
		}

		const ownerDoc = this.contentEl.ownerDocument;
		const ownerWin = ownerDoc.defaultView ?? window;
		const statusBarEl = ownerDoc.querySelector<HTMLElement>(".status-bar");

		if (this.statusBarObserver && statusBarEl !== this.observedStatusBarEl) {
			if (this.observedStatusBarEl) {
				this.statusBarObserver.unobserve(this.observedStatusBarEl);
			}
			this.observedStatusBarEl = statusBarEl;
			if (statusBarEl) {
				this.statusBarObserver.observe(statusBarEl);
			}
		}

		let statusBarRect: DOMRect | null = null;
		if (statusBarEl) {
			const style = ownerWin.getComputedStyle(statusBarEl);
			if (style.display !== "none" && style.visibility !== "hidden") {
				statusBarRect = statusBarEl.getBoundingClientRect();
			}
		}

		const clearance = computeStatusBarClearance(
			this.contentEl.getBoundingClientRect(),
			statusBarRect,
		);
		if (clearance === null) {
			return;
		}

		if (clearance !== this.lastStatusBarClearancePx) {
			this.lastStatusBarClearancePx = clearance;
			this.contentEl.style.setProperty(
				"--pfpdfdian-status-bar-clearance",
				`${clearance}px`,
			);
			this.contentEl.classList.toggle(
				"pfpdfdian-no-status-bar-clearance",
				clearance === 0,
			);
		}
	}

	private refreshPreview(opts?: RefreshOptions): void {
		const file = this.session.file;
		if (!file || !this.liveHost) {
			if (this.liveEmptyEl) this.liveEmptyEl.hidden = false;
			if (this.liveHost) this.liveHost.getIframe().hidden = true;
			return;
		}
		void this.renderer.render(file, opts);
	}

	private syncEditorDiagnostics(files: string[]): void {
		this.drawer?.retainEditorDiagnosticsForFiles(this.session.files);
		const editorDiags = this.plugin.getEditorDiagnosticsForFiles(files);
		for (const [pathKey, items] of editorDiags.entries()) {
			this.drawer?.setEditorDiagnostics(pathKey, items);
		}
	}

	private showPreview(inlined: InlinedPreviewDocument, templateIssue?: string, opts?: RefreshOptions): void {
		if (!this.liveHost) return;
		if (this.templateStatus) {
			this.templateStatus.hidden = !templateIssue;
			const message = templateIssue ? t("Simplified preview. {reason}", "簡易プレビューを表示しています。{reason}", { reason: templateIssue }) : "";
			if (this.templateStatus.textContent !== message) this.templateStatus.setText(message);
		}

		this.pdfViewer?.updateSourceHash(this.session.latestSourceHash);

		this.drawer?.setPreviewDiagnostics(templateIssue ? [...inlined.diagnostics, {
			severity: "warning", source: "preview", message: templateIssue, line: 1, from: 0, to: 0,
			filePath: this.session.primaryFilePath ?? undefined,
		}] : inlined.diagnostics);

		if (inlined.blockedExternalResources.length > 0) {
			const noticeKey = inlined.blockedExternalResources.slice().sort().join("|");
			if (noticeKey !== this.lastBlockedNoticeKey) {
				this.lastBlockedNoticeKey = noticeKey;
				this.drawer?.addConsoleEntry({
					level: "warn",
					message: t('Blocked {count} external resource(s) under offline CSP ({resources}). Enable "Allow external HTTPS resources in Live Preview" in pfpdfdian settings to load them.', 'オフライン時のコンテンツセキュリティポリシーにより、外部リソース {count} 件をブロックしました（{resources}）。読み込むには pfpdfdian の設定で「ライブプレビューで外部への HTTPS 通信を許可」を有効にしてください。', { count: inlined.blockedExternalResources.length, resources: inlined.blockedExternalResources.join(", ") }),
					timestamp: Date.now(),
				});
			}
		} else {
			this.lastBlockedNoticeKey = "";
		}

		if (this.liveEmptyEl) this.liveEmptyEl.hidden = true;
		this.liveHost.getIframe().hidden = false;
		this.liveHost.update(inlined, {
			immediate: opts?.immediate,
			forceFullReload: opts?.forceFullReload,
		});

		this.syncToolbarState();
	}
}
