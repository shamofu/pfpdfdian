import * as path from "node:path";
import {
	ItemView,
	MarkdownView,
	Notice,
	TFile,
	TFolder,
	type WorkspaceLeaf,
	finishRenderMath,
	loadMathJax,
	loadMermaid,
	renderMath,
} from "obsidian";
import { type BibEntry, parseBibtex } from "../core/bibtex";
import { collectDocument, comparePfpdfFilenames, type SourceFileInput } from "../core/collector";
import { mergeFolderFrontMatter, parseFrontMatter } from "../core/frontmatter";
import type { PreviewPageState, PreviewZoom } from "../core/previewZoom";
import { fnv1aHash } from "../core/hash";
import {
	getParentFolder,
	normalizeVaultPath,
	resolveProjectScope,
	resolveDocumentTarget,
	setFolderScope,
	type DocumentTarget,
	type SavedTemplate,
} from "../core/projectScope";
import { getDocumentTemplate, setDocumentTemplate, type PfpdfdianSettings } from "../core/settings";
import type { BuildScope, DiagnosticItem } from "../core/types";
import type { PfpdfBuildResult, PfpdfRunCallbacks } from "../pdf/pfpdfRunner";
import { EmbeddedPdfViewer } from "../pdf/pdfViewer";
import {
	type AssetReader,
	type BinaryDataUriCacheEntry,
	inlinePreviewAssets,
	resolveVaultRelativePath,
} from "../preview/assetInliner";
import {
	LivePreviewHost,
	type PreviewInverseSyncLocation,
} from "../preview/livePreviewHost";
import {
	compileDocumentToPreview,
	createPreviewRenderCache,
	type PreviewRenderCache,
} from "../preview/markdownCompiler";
import { BottomDrawer } from "./bottomDrawer";
import { t } from "../i18n";
import { PreviewTemplateCache, selectPreviewTemplate } from "../preview/templateSource";
import { computeStatusBarClearance } from "./layoutClearance";
import { PreviewControls } from "./previewControls";
import { TemplateDirectoryModal } from "./templateDirectoryModal";

export const VIEW_TYPE_PFPDF_PREVIEW = "pfpdfdian-preview";

export type PreviewMode = "live" | "pdf";

export interface PfpdfPreviewPluginHost {
	readonly settings: PfpdfdianSettings;
	getVaultBasePath(): string | null;
	getFirstFolderMarkdownFile(folderPath: string): TFile | null;
	getTemplateArgument(target: DocumentTarget, vaultRoot: string, cwd: string): string | undefined;
	canFollowFile(view: PfpdfPreviewView, file: TFile): boolean;
	notifySettingsChanged(target?: DocumentTarget): void;
	setLivePreviewScripts(enabled: boolean): Promise<boolean>;
	folderScopeChanged(folder: string, origin: PfpdfPreviewView): void;
	saveSettings(): Promise<void>;
	getEditorDiagnosticsForFiles(
		filePaths: readonly string[],
	): Map<string, DiagnosticItem[]>;
	buildPdfOnDemand(options?: {
		targetFile?: TFile;
		exportPermanent?: boolean;
		callbacks?: PfpdfRunCallbacks;
	}): Promise<PfpdfBuildResult | null>;
	cancelPdfBuild(): boolean;
	isPdfBuilding(): boolean;
	openFrontMatterModal(file: TFile, onSaved?: () => void): void;
	notifyPreviewBindingChanged(): void;
}

interface CachedBib {
	mtime: number;
	entries: BibEntry[];
}

export class PfpdfPreviewView extends ItemView {
	private readonly plugin: PfpdfPreviewPluginHost;

	private mode: PreviewMode = "live";
	private pinned = false;
	private documentTarget: DocumentTarget | null = null;
	private effectiveTemplate = "";

	private boundFile: TFile | null = null;
	private primaryFilePath: string | null = null;
	private boundScopeFiles = new Set<string>();
	private sourceInputs = new Map<string, string>();
	private watchedLocalAssets = new Set<string>();
	private watchedBibFiles = new Set<string>();
	private latestSourceHash = "";
	private lastBlockedNoticeKey = "";
	private lastRootFallbackNotifiedPath = "";
	private lastSyncedCursorKey = "";

	private refreshGeneration = 0;
	private readonly renderCache: PreviewRenderCache = createPreviewRenderCache();
	private readonly binaryCache = new Map<string, BinaryDataUriCacheEntry>();
	private readonly bibCache = new Map<string, CachedBib>();
	private readonly templateCache = new PreviewTemplateCache(() => {
		if (this.isViewOpen) void this.refreshPreview({ immediate: true });
	});

	private mathJaxReady: Promise<void> | null = null;
	private mermaidReady: Promise<unknown> | null = null;
	private mermaidSeq = 0;

	// UI elements & child components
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
	}

	public override getViewType(): string {
		return VIEW_TYPE_PFPDF_PREVIEW;
	}

	public override getDisplayText(): string {
		if (this.documentTarget?.scope === "folder") return `pfpdf: ${this.documentTarget.path}`;
		return this.boundFile ? `pfpdf: ${this.boundFile.basename}` : t("pfpdf Preview", "pfpdf プレビュー");
	}

	public override getIcon(): string {
		return "file-text";
	}

	public getBoundFile(): TFile | null {
		return this.boundFile;
	}

	public isPinned(): boolean { return this.pinned; }

	public showsDocument(target: DocumentTarget): boolean {
		return this.documentTarget?.path === target.path && this.documentTarget.scope === target.scope;
	}

	public getPrimaryFilePath(): string | null {
		return this.primaryFilePath;
	}

	public isFileBound(filePath: string): boolean {
		if (!this.isViewOpen || !this.documentTarget) return false;
		const norm = normalizeVaultPath(filePath);
		return this.documentTarget.scope === "file" ? norm === this.documentTarget.path
			: norm.endsWith(".md") && getParentFolder(norm) === this.documentTarget.path;
	}

	public getBoundScopeFiles(): ReadonlySet<string> {
		return this.boundScopeFiles;
	}

	public async getCitationEntries(file: TFile, content: string): Promise<BibEntry[]> {
		const target = this.documentTarget;
		if (!target || !this.isFileBound(file.path)) return [];

		const baseDir = getParentFolder(file.path);
		const inputs = await this.collectSourceInputs(
			file, target.scope, baseDir, { path: file.path, content }, this.sourceInputs,
		);
		const chapters = inputs
			.sort((a, b) => comparePfpdfFilenames(a.path, b.path))
			.map(input => parseFrontMatter(input.content));
		const frontMatter = target.scope === "folder" ? mergeFolderFrontMatter(chapters) : chapters[0];
		return (await this.loadBibEntries(baseDir, frontMatter.fields.bibliography)).entries;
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
				if (this.documentTarget) this.saveTemplate(this.documentTarget, template);
			},
			chooseLocalTemplate: () => {
				const target = this.documentTarget;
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
				void this.jumpToFileLocation(
					item.filePath ?? this.boundFile?.path ?? null,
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
			isCursorSyncEnabled: () => this.mode === "live" && this.plugin.settings.enableSyncScroll,
			onConsole: (entry) => {
				this.drawer?.addConsoleEntry(entry);
			},
			onError: (error) => {
				this.drawer?.addRuntimeError(error);
			},
			onPageState: state => this.onPageState("live", state),
			onInverseSync: (location) => {
				void this.handleInverseSync(location);
			},
		});
		this.liveHost.getIframe().hidden = true;

		this.pdfViewer = new EmbeddedPdfViewer(this.pdfPaneEl, {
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
		this.refreshGeneration += 1;
		this.teardownStatusBarClearanceObserver();
		this.liveHost?.destroy();
		this.liveHost = null;
		this.pdfViewer?.destroy();
		this.pdfViewer = null;
		this.controls?.unload();
		this.controls = null;
		this.drawer?.destroy();
		this.drawer = null;
		this.boundScopeFiles.clear();
		this.sourceInputs.clear();
		this.watchedLocalAssets.clear();
		this.watchedBibFiles.clear();
		this.binaryCache.clear();
		this.templateCache.clear();
		this.bibCache.clear();
		this.renderCache.math.clear();
		this.renderCache.mermaid.clear();
		this.boundFile = null;
		this.documentTarget = null;
		this.primaryFilePath = null;
		this.plugin.notifyPreviewBindingChanged();
	}

	public bindFile(file: TFile, immediate = false): void {
		const { defaultBuildScope, folderScopes } = this.plugin.settings;
		const target = resolveDocumentTarget(file.path, defaultBuildScope, folderScopes);
		this.boundFile = file;
		if (this.showsDocument(target)) return;
		this.documentTarget = target;
		this.effectiveTemplate = "";
		this.latestSourceHash = "";
		this.boundScopeFiles = new Set([normalizeVaultPath(file.path)]);
		this.sourceInputs.clear();
		this.primaryFilePath = target.scope === "file" ? target.path : null;
		this.lastBlockedNoticeKey = "";
		this.lastSyncedCursorKey = "";
		this.watchedLocalAssets.clear();
		this.watchedBibFiles.clear();
		this.drawer?.clearConsole();
		if (this.templateStatus) this.templateStatus.hidden = true;
		void this.pdfViewer?.clear();
		this.setMode("live");
		this.plugin.notifyPreviewBindingChanged();
		void this.refreshPreview({ immediate, forceFullReload: true });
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
		this.templateCache.clear();
		this.syncLivePreviewOptions();
		if (this.boundFile) {
			const target = resolveDocumentTarget(this.boundFile.path, settings.defaultBuildScope, settings.folderScopes);
			if (this.showsDocument(target)) void this.refreshPreview({ immediate: false });
			else this.bindFile(this.boundFile, true);
		}
	}

	public updateEditorDiagnostics(
		filePath: string,
		items: readonly DiagnosticItem[],
	): void {
		const norm = normalizeVaultPath(filePath);
		if (this.boundScopeFiles.has(norm) || this.isFileBound(norm)) {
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

		const target = this.boundFile ?? (this.documentTarget ? null : this.findInitialTargetFile());
		if (!target) {
			new Notice(t("Open a Markdown note before building a PDF.", "PDF をビルドするには、Markdown ノートを開いてください。"));
			return;
		}
		if (!this.boundFile) {
			this.bindFile(target, true);
		}

		this.controls?.setBuilding(true);
		const buildSourceHash = this.latestSourceHash || fnv1aHash(target.path + ":" + Date.now());
		const buildDocument = this.documentTarget;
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
			if (this.documentTarget !== buildDocument || !this.isViewOpen) return;
			this.setMode("pdf");
			if (this.pdfViewer) {
				await this.pdfViewer.renderPdfFile(
					result.outputPath,
					buildSourceHash,
					result.contentLayout,
				);
				this.pdfViewer.updateSourceHash(this.latestSourceHash);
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
		const scope = this.documentTarget?.scope ?? "file";
		const target = this.documentTarget?.path ?? "";
		this.controls?.setSettings({
			mode: this.mode, scope, target, pinned: this.pinned,
			hasFile: this.boundFile !== null,
			sync: settings.enableSyncScroll, scripts: settings.enableScriptsInLivePreview,
			template: this.documentTarget ? getDocumentTemplate(settings, this.documentTarget) : null,
			canSetFolder: scope === "folder" || Boolean(this.boundFile && getParentFolder(this.boundFile.path)),
			effectiveTemplate: this.effectiveTemplate,
		});
		this.controls?.setBuilding(this.plugin.isPdfBuilding());
		this.controls?.setPageState(this.zoom[this.mode], this.pageStates[this.mode]);
	}

	private async switchScope(targetScope: BuildScope): Promise<void> {
		const folderPath = this.documentTarget?.scope === "folder"
			? this.documentTarget.path : this.boundFile && getParentFolder(this.boundFile.path);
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
		if (!this.boundFile) this.clearDeletedTarget();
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
		const targetPath = this.documentTarget?.scope === "folder"
			? this.plugin.getFirstFolderMarkdownFile(this.documentTarget.path)?.path
			: this.boundFile?.path;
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
			void this.refreshPreview({ immediate: true, forceFullReload: true });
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
		const followEditor = (view: MarkdownView) => {
			const file = view.file;
			if (!file || file.extension !== "md") return;
			const { defaultBuildScope, folderScopes, enableSyncScroll } = this.plugin.settings;
			const same = this.showsDocument(resolveDocumentTarget(file.path, defaultBuildScope, folderScopes));
			if (!same && (this.pinned || !this.plugin.canFollowFile(this, file))) return;
			this.bindFile(file, true);
			if (same && this.mode === "live" && enableSyncScroll) {
				this.forwardSyncCursor(file.path, view.editor.getCursor().line + 1);
			}
		};
		this.registerEvent(this.app.workspace.on("active-leaf-change", leaf => {
			if (leaf?.view instanceof MarkdownView) followEditor(leaf.view);
		}));
		this.registerEvent(this.app.workspace.on("file-open", file => {
			const view = this.app.workspace.getActiveViewOfType(MarkdownView);
			if (view && view.file === file) followEditor(view);
		}));

		this.registerEvent(
			this.app.workspace.on("editor-change", (editor, info) => {
				const file = info.file;
				if (!file || file.extension !== "md") return;

				if (!this.boundFile && !this.pinned) {
					this.bindFile(file, true);
				}
				if (!this.isFileBound(file.path)) {
					return;
				}

				const liveContent = editor.getValue();
				if (this.sourceInputs.get(file.path) !== liveContent) {
					this.sourceInputs.set(file.path, liveContent);
					void this.refreshPreview({
						activeEditorContent: { path: file.path, content: liveContent },
					});
				}

				if (this.plugin.settings.enableSyncScroll && this.mode === "live") {
					const line = editor.getCursor().line + 1;
					this.forwardSyncCursor(file.path, line);
				}
			}),
		);

		// Forward sync on cursor movement (keyboard navigation / clicks in active editor)
		const syncActiveEditorCursor = (): void => {
			if (!this.plugin.settings.enableSyncScroll || this.mode !== "live") {
				return;
			}
			const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
			if (!mdView?.file || !this.isFileBound(mdView.file.path)) {
				return;
			}
			const line = mdView.editor.getCursor().line + 1;
			this.forwardSyncCursor(mdView.file.path, line);
		};
		this.registerDomEvent(document, "keyup", syncActiveEditorCursor);
		this.registerDomEvent(document, "mouseup", syncActiveEditorCursor);

		// Watch Vault modifications for sibling .md files, .bib files, and inlined local assets (.js/.css/images/template)
		this.registerEvent(
			this.app.vault.on("modify", async (abstractFile) => {
				if (!(abstractFile instanceof TFile)) return;
				const norm = normalizeVaultPath(abstractFile.path);
				const isWatchedAsset = this.watchedLocalAssets.has(norm);
				const isWatchedBib = this.watchedBibFiles.has(norm);
				const isBoundMd = this.boundScopeFiles.has(norm);

				if (!isWatchedAsset && !isWatchedBib && !isBoundMd) {
					return;
				}
				if (isWatchedBib) {
					this.bibCache.delete(norm);
				}

				if (isBoundMd && !isWatchedAsset && !isWatchedBib) {
					const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
					if (activeView?.file === abstractFile) return;
					const saved = await this.app.vault.cachedRead(abstractFile).catch(() => undefined);
					// An autosave can arrive after the editor has already switched chapters.
					if (!this.isFileBound(norm) || this.sourceInputs.get(norm) === saved) return;
				}

				if (isBoundMd) this.sourceInputs.delete(norm);
				void this.refreshPreview({ immediate: false });
			}),
		);

		// Watch create/delete/rename inside bound folder when in folder scope
		const handleFolderStructureChange = (...paths: string[]): void => {
			const target = this.documentTarget;
			if (!target) return;
			const affectsPreview = paths.some(name => this.watchedLocalAssets.has(name) || this.watchedBibFiles.has(name)
				|| (target.scope === "folder" && name.endsWith(".md") && getParentFolder(name) === target.path));
			if (!affectsPreview) return;
			if (!this.boundFile && target.scope === "folder") this.boundFile = this.plugin.getFirstFolderMarkdownFile(target.path);
			void this.refreshPreview({ immediate: false });
		};

		this.registerEvent(
			this.app.vault.on("create", (file) => {
				if (file instanceof TFile) {
					handleFolderStructureChange(file.path);
				}
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (file instanceof TFolder && this.documentTarget &&
					(this.documentTarget.path === file.path || this.documentTarget.path.startsWith(file.path + "/"))) {
					this.clearDeletedTarget();
					return;
				}
				if (file instanceof TFile) {
					if (this.boundFile && file.path === this.boundFile.path) {
						this.replaceDeletedChapter();
						return;
					}
					handleFolderStructureChange(file.path);
				}
			}),
		);
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				const target = this.documentTarget;
				if (file instanceof TFolder && target) {
					if (target.path === oldPath || target.path.startsWith(oldPath + "/")) {
						if (this.boundFile) this.bindFile(this.boundFile, true);
						else {
							this.documentTarget = { scope: target.scope, path: file.path + target.path.slice(oldPath.length) };
							this.syncToolbarState();
						}
					} else {
						const template = getDocumentTemplate(this.plugin.settings, target);
						if (template?.kind === "vault" && (template.path === file.path || template.path.startsWith(file.path + "/"))) {
							this.syncSettingsFromPlugin();
						}
					}
					return;
				}
				if (file instanceof TFile) {
					if (file === this.boundFile) {
						if (file.extension !== "md" || (this.documentTarget?.scope === "folder" &&
							getParentFolder(file.path) !== this.documentTarget.path)) {
							this.replaceDeletedChapter();
						} else {
							const previous = this.documentTarget;
							this.bindFile(file, true);
							if (previous === this.documentTarget) void this.refreshPreview({ immediate: false });
						}
						return;
					}
					handleFolderStructureChange(file.path, oldPath);
				}
			}),
		);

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

	private replaceDeletedChapter(): void {
		const target = this.documentTarget;
		if (target?.scope === "folder") {
			const folder = this.app.vault.getAbstractFileByPath(target.path);
			const next = folder instanceof TFolder && folder.children.find(
				(child): child is TFile => child instanceof TFile && child.extension === "md" && child !== this.boundFile);
			if (next) {
				this.boundFile = next;
				void this.refreshPreview({ immediate: true });
				return;
			}
		}
		this.clearDeletedTarget(target?.scope === "folder");
	}

	private clearDeletedTarget(keepFolder = false): void {
		++this.refreshGeneration;
		// A build for the deleted manuscript may finish after this folder has new chapters.
		this.documentTarget = keepFolder && this.documentTarget ? { ...this.documentTarget } : null;
		this.boundFile = null;
		this.primaryFilePath = null;
		this.boundScopeFiles.clear();
		this.sourceInputs.clear();
		this.latestSourceHash = "";
		this.lastSyncedCursorKey = "";
		this.liveHost?.clearDocument();
		this.watchedLocalAssets.clear();
		this.watchedBibFiles.clear();
		this.templateCache.clear();
		if (this.templateStatus) this.templateStatus.hidden = true;
		void this.pdfViewer?.clear();
		this.setMode("live");
		this.plugin.notifyPreviewBindingChanged();
		void this.refreshPreview();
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

	private forwardSyncCursor(filePath: string, line: number): void {
		const normPath = normalizeVaultPath(filePath);
		const key = `${normPath}:${line}`;
		if (key === this.lastSyncedCursorKey) {
			return;
		}
		this.lastSyncedCursorKey = key;
		this.liveHost?.scrollToLine(line, normPath);
	}

	private async refreshPreview(opts?: {
		immediate?: boolean;
		forceFullReload?: boolean;
		activeEditorContent?: { path: string; content: string };
	}): Promise<void> {
		const file = this.boundFile;
		if (!file || !this.liveHost) {
			if (this.liveEmptyEl) this.liveEmptyEl.hidden = false;
			if (this.liveHost) this.liveHost.getIframe().hidden = true;
			return;
		}

		const gen = ++this.refreshGeneration;
		const settings = this.plugin.settings;
		const scopeRes = resolveProjectScope(
			file.path,
			settings.defaultBuildScope,
			settings.folderScopes,
		);

		if (
			scopeRes.rootFallback &&
			this.lastRootFallbackNotifiedPath !== file.path
		) {
			this.lastRootFallbackNotifiedPath = file.path;
			new Notice(
				t("Folder scope is disabled at the Vault root; previewing in File scope.", "保管庫の直下では現在のノートだけをプレビューします。"),
			);
		}

		const inputs = await this.collectSourceInputs(
			file,
			scopeRes.scope,
			scopeRes.folderPath,
			opts?.activeEditorContent,
		);
		if (gen !== this.refreshGeneration) {
			return;
		}

		const collected = collectDocument(inputs, file.path, scopeRes.scope);
		this.sourceInputs = new Map(inputs.map(input => [input.path, input.content]));
		const prevBoundKey = Array.from(this.boundScopeFiles).join("|");
		this.boundScopeFiles = new Set(collected.sourceFiles);
		this.primaryFilePath = collected.primaryFilePath;
		const nextBoundKey = Array.from(this.boundScopeFiles).join("|");
		if (prevBoundKey !== nextBoundKey) {
			this.plugin.notifyPreviewBindingChanged();
		}

		// Sync cached editor diagnostics for bound files into the Problems drawer
		this.drawer?.retainEditorDiagnosticsForFiles(this.boundScopeFiles);
		const editorDiags = this.plugin.getEditorDiagnosticsForFiles(
			collected.sourceFiles,
		);
		for (const [pathKey, items] of editorDiags.entries()) {
			this.drawer?.setEditorDiagnostics(pathKey, items);
		}

		const { entries: bibEntries, watchedPaths: watchedBibs } =
			await this.loadBibEntries(
				collected.baseDir,
				collected.frontMatter.fields.bibliography,
			);
		if (gen !== this.refreshGeneration) {
			return;
		}
		this.watchedBibFiles = watchedBibs;

		const vaultRoot = this.plugin.getVaultBasePath();
		const cwd = vaultRoot ? path.resolve(vaultRoot, collected.baseDir) : "";
		const templateArg = vaultRoot && this.documentTarget ? this.plugin.getTemplateArgument(this.documentTarget, vaultRoot, cwd) : undefined;
		const selection = selectPreviewTemplate(settings.pfpdfCommand, cwd, collected.frontMatter, templateArg, settings.extraArgs, vaultRoot ?? undefined);
		const resolved = vaultRoot ? await this.templateCache.resolve(selection) : undefined;
		const templateSource = resolved?.source;
		if (gen !== this.refreshGeneration) return;
		const compiled = await compileDocumentToPreview(collected, {
			bibEntries,
			templateOverride: selection.template,
			templateSource,
			cover: selection.cover,
			toc: selection.toc,
			title: selection.title,
			renderMath: this.renderMathViaObsidian,
			renderMermaid: this.renderMermaidViaObsidian,
			cache: this.renderCache,
		});
		if (gen !== this.refreshGeneration) {
			return;
		}

		const inlined = await inlinePreviewAssets(compiled, {
			baseDir: collected.baseDir,
			reader: this.createVaultAssetReader(gen),
			allowExternalResources: settings.allowExternalResourcesInLivePreview,
			binaryCache: this.binaryCache,
		});
		if (gen !== this.refreshGeneration) {
			return;
		}

		this.watchedLocalAssets = new Set(inlined.watchedLocalAssets);
		this.effectiveTemplate = this.documentTarget && !getDocumentTemplate(settings, this.documentTarget)
			? selection.template : "";
		const templateIssue = resolved?.reason ?? (templateSource && !compiled.templateShell
			? t('The template body needs an element with data-pfpdf-slot="content".', 'テンプレートの body には data-pfpdf-slot="content" を指定した要素が必要です。') : undefined);
		if (this.templateStatus) {
			this.templateStatus.hidden = !templateIssue;
			const message = templateIssue ? t("Simplified preview. {reason}", "簡易プレビューを表示しています。{reason}", { reason: templateIssue }) : "";
			if (this.templateStatus.textContent !== message) this.templateStatus.setText(message);
		}

		// Track content+asset hash to mark PDF Outdated (NEVER auto-builds PDF)
		const sourceHash = fnv1aHash(collected.sourceFiles.map(name => name + "\u0000" + this.sourceInputs.get(name))
			.concat(inlined.effectiveShellHash, inlined.binaryAssetHash).join("\u0000"));
		this.latestSourceHash = sourceHash;
		this.pdfViewer?.updateSourceHash(sourceHash);

		// Surface compiler/asset diagnostics in Problems drawer
		this.drawer?.setPreviewDiagnostics(templateIssue ? [...inlined.diagnostics, {
			severity: "warning", source: "preview", message: templateIssue, line: 1, from: 0, to: 0,
			filePath: collected.primaryFilePath,
		}] : inlined.diagnostics);

		// Surface blocked external resources notice in Console drawer (deduped)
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

	private async collectSourceInputs(
		activeFile: TFile,
		scope: BuildScope,
		folderPath: string,
		activeEditorContent?: SourceFileInput,
		previousInputs?: ReadonlyMap<string, string>,
	): Promise<SourceFileInput[]> {
		// Prefer unsaved buffers for chapters in this document.
		const liveBufferByPath = new Map<string, string>();
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			if (leaf.view instanceof MarkdownView && leaf.view.file && this.isFileBound(leaf.view.file.path)) {
				liveBufferByPath.set(
					normalizeVaultPath(leaf.view.file.path),
					leaf.view.editor.getValue(),
				);
			}
		}
		if (activeEditorContent) {
			liveBufferByPath.set(
				normalizeVaultPath(activeEditorContent.path),
				activeEditorContent.content,
			);
		}

		let targetFiles: TFile[];
		if (scope === "folder" && folderPath !== "") {
			const folder = this.app.vault.getFolderByPath(folderPath);
			targetFiles = folder?.children.filter((f): f is TFile => f instanceof TFile && f.extension === "md") ?? [];
		} else {
			targetFiles = [activeFile];
		}

		const inputs: SourceFileInput[] = [];
		for (const tfile of targetFiles) {
			const norm = normalizeVaultPath(tfile.path);
			const content = liveBufferByPath.get(norm) ?? previousInputs?.get(norm)
				?? await this.app.vault.cachedRead(tfile);
			inputs.push({ path: norm, content });
		}
		return inputs;
	}

	private async loadBibEntries(
		baseDir: string,
		bibliographyPaths: readonly string[] | undefined,
	): Promise<{ entries: BibEntry[]; watchedPaths: Set<string> }> {
		const watchedPaths = new Set<string>();
		if (!bibliographyPaths || bibliographyPaths.length === 0) {
			return { entries: [], watchedPaths };
		}

		const entries: BibEntry[] = [];
		const seenKeys = new Set<string>();

		for (const relPath of bibliographyPaths) {
			const resolved = resolveVaultRelativePath(baseDir, relPath);
			if (!resolved) continue;
			watchedPaths.add(resolved);

			const abstractFile = this.app.vault.getAbstractFileByPath(resolved);
			if (!(abstractFile instanceof TFile)) continue;

			const cached = this.bibCache.get(resolved);
			const { mtime } = abstractFile.stat;
			let parsed: BibEntry[];
			if (cached && cached.mtime === mtime) {
				parsed = cached.entries;
			} else {
				const raw = await this.app.vault.cachedRead(abstractFile);
				parsed = parseBibtex(raw);
				if (abstractFile.stat.mtime === mtime && this.bibCache.get(resolved) === cached) {
					this.bibCache.set(resolved, { mtime, entries: parsed });
				}
			}

			for (const entry of parsed) {
				if (!seenKeys.has(entry.key)) {
					seenKeys.add(entry.key);
					entries.push(entry);
				}
			}
		}

		return { entries, watchedPaths };
	}

	private createVaultAssetReader(generation: number): AssetReader {
		const adapter = this.app.vault.adapter;
		return {
			readText: async (vaultPath: string): Promise<string | null> => {
				const norm = normalizeVaultPath(vaultPath);
				try {
					if (!(await adapter.exists(norm))) {
						return null;
					}
					return await adapter.read(norm);
				} catch {
					return null;
				}
			},
			readBinary: async (vaultPath: string): Promise<Uint8Array | null> => {
				const norm = normalizeVaultPath(vaultPath);
				// A Vault event can arrive while the first read of this image is pending.
				if (generation === this.refreshGeneration) this.watchedLocalAssets.add(norm);
				try {
					if (!(await adapter.exists(norm))) {
						return null;
					}
					const buffer = await adapter.readBinary(norm);
					return new Uint8Array(buffer);
				} catch {
					return null;
				}
			},
		};
	}

	private readonly renderMathViaObsidian = async (
		tex: string,
		displayMode: boolean,
	): Promise<string> => {
		if (!this.mathJaxReady) {
			this.mathJaxReady = loadMathJax();
		}
		await this.mathJaxReady;
		const el = renderMath(tex, displayMode);
		await finishRenderMath();
		return el.outerHTML;
	};

	private readonly renderMermaidViaObsidian = async (
		code: string,
		id: string,
	): Promise<string> => {
		if (!this.mermaidReady) {
			this.mermaidReady = loadMermaid();
		}
		const mermaid = (await this.mermaidReady) as {
			render?: (
				renderId: string,
				definition: string,
			) => Promise<{ svg: string } | string> | string;
		} | null;
		if (!mermaid || typeof mermaid.render !== "function") {
			throw new Error(t("Obsidian Mermaid renderer is unavailable", "Obsidian で Mermaid を描画できません。"));
		}
		const safeId = `pfpdf-mmd-${++this.mermaidSeq}-${id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
		const rendered = await mermaid.render(safeId, code);
		if (typeof rendered === "string") {
			return rendered;
		}
		if (rendered && typeof rendered.svg === "string") {
			return rendered.svg;
		}
		throw new Error(t("Mermaid renderer produced no SVG", "Mermaid の描画結果に SVG がありません。"));
	};

	private async handleInverseSync(
		location: PreviewInverseSyncLocation,
	): Promise<void> {
		if (!location.filePath || !this.isFileBound(location.filePath)) return;
		await this.jumpToFileLocation(location.filePath, location.line);
	}

	private async jumpToFileLocation(
		filePath: string | null,
		line: number,
		column?: number,
	): Promise<void> {
		if (!filePath) return;
		const norm = normalizeVaultPath(filePath);
		const abstractFile = this.app.vault.getAbstractFileByPath(norm);
		if (!(abstractFile instanceof TFile)) {
			return;
		}

		const mdLeaves = this.app.workspace.getLeavesOfType("markdown");
		let targetLeaf =
			mdLeaves.find(
				(leaf) =>
					leaf.view instanceof MarkdownView &&
					leaf.view.file &&
					normalizeVaultPath(leaf.view.file.path) === norm,
			) ?? mdLeaves[0];

		if (!targetLeaf) {
			targetLeaf = this.app.workspace.getLeaf("tab");
		}

		const alreadyShowing =
			targetLeaf.view instanceof MarkdownView &&
			targetLeaf.view.file &&
			normalizeVaultPath(targetLeaf.view.file.path) === norm;

		if (!alreadyShowing) {
			await targetLeaf.openFile(abstractFile);
		}

		this.app.workspace.setActiveLeaf(targetLeaf, { focus: true });

		if (targetLeaf.view instanceof MarkdownView) {
			const editor = targetLeaf.view.editor;
			const maxLine = Math.max(0, editor.lineCount() - 1);
			const zeroLine = Math.max(0, Math.min(maxLine, Math.trunc(line) - 1));
			const ch = Math.max(0, (column ?? 1) - 1);
			const pos = { line: zeroLine, ch };
			editor.setCursor(pos);
			editor.scrollIntoView({ from: pos, to: pos }, true);
		}
	}
}
