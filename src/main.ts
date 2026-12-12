import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { EditorView } from "@codemirror/view";
import {
	FileSystemAdapter,
	MarkdownView,
	Modal,
	Notice,
	Plugin,
	Setting,
	TFile,
	editorInfoField,
	getLanguage,
} from "obsidian";
import { setLanguage, t } from "./i18n";
import { comparePfpdfFilenames } from "./core/collector";
import { mergeFolderFrontMatter, parseFrontMatter } from "./core/frontmatter";
import {
	getParentFolder,
	normalizeVaultPath,
	resolveProjectScope,
	resolveDocumentTarget,
	templateArgument,
	type DocumentTarget,
} from "./core/projectScope";
import { getDocumentTemplate, mergeSettings, remapDocumentSettings, type PfpdfdianSettings } from "./core/settings";
import type { BuildScope, DiagnosticItem, PdfOutputMode } from "./core/types";
import { PfpdfFrontMatterModal } from "./editor/frontmatterModal";
import {
	createPfpdfEditorExtensions,
	previewBindingChangedEffect,
} from "./editor/htmlEditorExtensions";
import { PfpdfEditorSuggest } from "./editor/pfpdfSuggest";
import { preparePfpdfBuildInput } from "./pdf/buildInputSanitizer";
import {
	type PfpdfBuildResult,
	type PfpdfRunCallbacks,
	PfpdfRunner,
	resolvePdfOutputPath,
	validatePdfBuildSettings,
} from "./pdf/pfpdfRunner";
import { resolveVaultRelativePath } from "./preview/assetInliner";
import { readPreviewTemplate, resolveTemplateArg, selectPreviewTemplate } from "./preview/templateSource";
import { measurePdfTemplate } from "./preview/measurePdfTemplate";
import { PfpdfdianSettingTab, type PfpdfSettingsPluginHost } from "./settings";
import {
	PfpdfPreviewView,
	type PfpdfPreviewPluginHost,
	VIEW_TYPE_PFPDF_PREVIEW,
} from "./view/PfpdfPreviewView";

export default class PfpdfdianPlugin
	extends Plugin
	implements PfpdfPreviewPluginHost, PfpdfSettingsPluginHost
{
	public settings: PfpdfdianSettings = mergeSettings(undefined);

	private readonly pdfRunner = new PfpdfRunner();
	private readonly editorDiagnosticsByFile = new Map<string, DiagnosticItem[]>();
	private readonly sessionTempPdfs = new Set<string>();
	private editorSuggest: PfpdfEditorSuggest | null = null;
	private pdfRendererNotice: Modal | null = null;
	private pendingSave = Promise.resolve();

	public override async onload(): Promise<void> {
		setLanguage(getLanguage());
		await this.loadSettings();
		const remap = (oldPath: string, newPath: string | null) => {
			if (remapDocumentSettings(this.settings, oldPath, newPath)) {
				void this.saveSettings().catch(() => new Notice(t("Could not save the updated document settings.", "文書の設定を保存できませんでした。")));
			}
		};
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => remap(oldPath, file.path)));
		this.registerEvent(this.app.vault.on("delete", file => remap(file.path, null)));

		this.registerView(
			VIEW_TYPE_PFPDF_PREVIEW,
			(leaf) => new PfpdfPreviewView(leaf, this),
		);

		this.addRibbonIcon("file-text", t("Open pfpdf Live Preview", "pfpdf のライブプレビューを開く"), () => {
			void this.openPreviewView();
		});

		this.editorSuggest = new PfpdfEditorSuggest(this.app, {
			getCitationEntries: (file, content) =>
				this.findDocumentView(file)?.getCitationEntries(file, content) ?? Promise.resolve([]),
			isPreviewBound: (filePath) => this.isPreviewBound(filePath),
		});
		this.registerEditorSuggest(this.editorSuggest);

		this.registerEditorExtension(
			createPfpdfEditorExtensions({
				getSettings: () => this.settings,
				getFilePath: (state) =>
					state.field(editorInfoField, false)?.file?.path ?? null,
				isPreviewBound: (filePath) => this.isPreviewBound(filePath),
				isNonFirstInFolder: (filePath) =>
					this.isNonFirstFileInFolderScope(filePath),
				bibliographyExists: (filePath, relBibPath) =>
					this.checkBibliographyExists(filePath, relBibPath),
				onDiagnosticsChanged: (filePath, items) =>
					this.handleEditorDiagnosticsChanged(filePath, items),
			}),
		);

		this.addSettingTab(new PfpdfdianSettingTab(this.app, this));
		this.registerCommands();
	}

	public override onunload(): void {
		this.pdfRendererNotice?.close();
		this.pdfRunner.cancel();
		this.editorDiagnosticsByFile.clear();
		this.editorSuggest = null;

		for (const tempPdfPath of this.sessionTempPdfs) {
			try {
				if (fs.existsSync(tempPdfPath)) {
					fs.unlinkSync(tempPdfPath);
				}
			} catch {
				// Best-effort cleanup of session temporary PDFs
			}
		}
		this.sessionTempPdfs.clear();
	}

	public async loadSettings(): Promise<void> {
		const raw = (await this.loadData()) as Partial<PfpdfdianSettings> | null;
		this.settings = mergeSettings(raw);
	}

	public saveSettings(): Promise<void> {
		const write = this.pendingSave.then(() => this.saveData(this.settings));
		this.pendingSave = write.catch(() => {});
		return write;
	}

	public getTemplateArgument(target: DocumentTarget, vaultRoot: string, cwd: string): string | undefined {
		const saved = getDocumentTemplate(this.settings, target);
		if (saved) return templateArgument(saved, vaultRoot);
		const fallback = this.settings.customTemplatePath.trim();
		return fallback ? resolveTemplateArg(fallback, vaultRoot, cwd) : undefined;
	}

	public async setLivePreviewScripts(enabled: boolean): Promise<boolean> {
		this.settings.enableScriptsInLivePreview = enabled;
		for (const view of this.getOpenPreviewViews()) view.syncLivePreviewOptions();
		try {
			await this.saveSettings();
			return true;
		} catch {
			new Notice(t("Could not save the Live Preview script setting. The change may be lost on restart.", "ライブプレビューのスクリプト実行設定を保存できませんでした。再起動すると変更が失われる可能性があります。"));
			return false;
		}
	}

	public notifySettingsChanged(target?: DocumentTarget): void {
		for (const view of this.getOpenPreviewViews()) {
			if (!target || view.showsDocument(target)) view.syncSettingsFromPlugin();
		}
		if (!target) this.notifyMarkdownEditorsOfBindingChange();
	}

	public folderScopeChanged(folder: string, origin: PfpdfPreviewView): void {
		origin.syncSettingsFromPlugin();
		for (const view of this.getOpenPreviewViews()) {
			if (view === origin) continue;
			const file = view.getBoundFile();
			if (!file || getParentFolder(file.path) !== folder) continue;
			const target = resolveDocumentTarget(file.path, this.settings.defaultBuildScope, this.settings.folderScopes);
			if (origin.showsDocument(target)) view.leaf.detach();
			else view.syncSettingsFromPlugin();
		}
	}

	public notifyPreviewBindingChanged(): void {
		for (const filePath of Array.from(this.editorDiagnosticsByFile.keys())) {
			if (!this.isPreviewBound(filePath)) {
				this.editorDiagnosticsByFile.delete(filePath);
			}
		}
		this.editorSuggest?.closeIfUnbound();
		this.notifyMarkdownEditorsOfBindingChange();

		// Re-sync existing editor diagnostics to open preview drawers when bindings change
		for (const view of this.getOpenPreviewViews()) {
			for (const [filePath, items] of this.editorDiagnosticsByFile.entries()) {
				view.updateEditorDiagnostics(filePath, items);
			}
		}
	}

	public getEditorDiagnosticsForFiles(
		filePaths: readonly string[],
	): Map<string, DiagnosticItem[]> {
		const result = new Map<string, DiagnosticItem[]>();
		for (const fp of filePaths) {
			const norm = normalizeVaultPath(fp);
			const items = this.editorDiagnosticsByFile.get(norm);
			if (items) {
				result.set(norm, items);
			}
		}
		return result;
	}

	public isPdfBuilding(): boolean {
		return this.pdfRunner.isRunning();
	}

	public cancelPdfBuild(): boolean {
		return this.pdfRunner.cancel();
	}

	public openFrontMatterModal(file: TFile, onSaved?: () => void): void {
		new PfpdfFrontMatterModal(this.app, file, { onSaved }).open();
	}

	public async runDoctorDiagnostics(): Promise<PfpdfBuildResult> {
		const cwd = this.getVaultBasePath() ?? process.cwd();
		return this.pdfRunner.runDoctor(this.settings.pfpdfCommand, cwd, undefined, this.settings);
	}

	private showPdfRendererNotice(exportPermanent: boolean): Promise<boolean> {
		if (this.pdfRendererNotice) return Promise.resolve(false);
		const modal = new Modal(this.app);
		this.pdfRendererNotice = modal;
		modal.setTitle(t("Before your first PDF", "初めて PDF を作成する前に"));
		modal.contentEl.createEl("p", {
			text: t("The installed pfpdf CLI and browser run with your operating-system permissions. Documents and templates can execute scripts, read local files, and contact remote services during a build. Build only documents and templates you trust.", "インストール済みの pfpdf CLI とブラウザーは利用者と同じ OS 権限で動作します。ビルド中、文書やテンプレートはスクリプトを実行し、ローカルファイルを読み取り、外部のサービスと通信できます。信頼できる文書とテンプレートだけをビルドしてください。"),
		});
		return new Promise((resolve) => {
			let proceed = false;
			modal.onClose = () => {
				this.pdfRendererNotice = null;
				resolve(proceed);
			};
			new Setting(modal.contentEl)
				.addButton(button => button.setButtonText(t("Cancel", "キャンセル")).onClick(() => modal.close()))
				.addButton(button => button.setButtonText(exportPermanent ? t("Export PDF", "PDF をエクスポート") : t("Build PDF", "PDF をビルド"))
					.setCta().onClick(() => {
						proceed = true;
						modal.close();
					}));
			modal.open();
		});
	}

	public async buildPdfOnDemand(options?: {
		targetFile?: TFile;
		exportPermanent?: boolean;
		callbacks?: PfpdfRunCallbacks;
	}): Promise<PfpdfBuildResult | null> {
		const targetFile = options?.targetFile ?? this.resolveActiveOrBoundFile();
		if (!targetFile) {
			new Notice(t("Open a Markdown note before running pfpdf.", "pfpdf を実行する前に Markdown ノートを開いてください。"));
			return null;
		}

		const vaultBasePath = this.getVaultBasePath();
		if (!vaultBasePath) {
			new Notice(t("pfpdf requires a local desktop Vault filesystem.", "pfpdf を使うには、デスクトップ版でローカルの保管庫を開いてください。"));
			return null;
		}

		const { pfpdfCommand, browserPath, extraArgs } = this.settings;
		try {
			await validatePdfBuildSettings(pfpdfCommand, browserPath, extraArgs);
		} catch (err) {
			new Notice(err instanceof Error ? err.message : String(err));
			return null;
		}

		const scopeRes = resolveProjectScope(
			targetFile.path,
			this.settings.defaultBuildScope,
			this.settings.folderScopes,
		);
		if (scopeRes.rootFallback) {
			new Notice(
				t("Folder scope is disabled at the Vault root; building single file instead.", "保管庫の直下では現在のノートだけをビルドします。"),
			);
		}

		const normFilePath = normalizeVaultPath(targetFile.path);
		const inputPath =
			scopeRes.scope === "folder" && scopeRes.folderPath
				? path.join(vaultBasePath, ...scopeRes.folderPath.split("/"))
				: path.join(vaultBasePath, ...normFilePath.split("/"));

		const cwd =
			scopeRes.scope === "folder" && scopeRes.folderPath
				? inputPath
				: path.dirname(inputPath);

		const mode: PdfOutputMode = options?.exportPermanent
			? this.settings.pdfOutputMode === "custom" &&
				this.settings.customOutputDir.trim().length > 0
				? "custom"
				: "alongside"
			: this.settings.pdfOutputMode;

		const rawCustomDir = this.settings.customOutputDir.trim();
		const customOutputDir = rawCustomDir
			? path.isAbsolute(rawCustomDir)
				? rawCustomDir
				: path.resolve(vaultBasePath, rawCustomDir)
			: undefined;

		const outputPath = resolvePdfOutputPath({
			inputPath,
			scope: scopeRes.scope,
			mode,
			customOutputDir,
			tempDir: os.tmpdir(),
		});

		const target = { scope: scopeRes.scope, path: scopeRes.scope === "folder" ? scopeRes.folderPath : normFilePath };
		const resolvedTemplate = this.getTemplateArgument(target, vaultBasePath, cwd);
		if (!this.settings.hasSeenPdfRendererNotice) {
			if (!await this.showPdfRendererNotice(options?.exportPermanent === true)) return null;
			this.settings.hasSeenPdfRendererNotice = true;
			await this.saveSettings();
		}
		if (mode === "temp") this.sessionTempPdfs.add(outputPath);
		await this.flushUnsavedMarkdownFiles(targetFile, scopeRes.scope, scopeRes.folderPath);

		const preparedInput = await preparePfpdfBuildInput({
			inputPath,
			scope: scopeRes.scope,
		});

		try {
			const request = {
				command: pfpdfCommand,
				showProgress: !options?.exportPermanent,
				browserPath,
				inputPath: preparedInput.effectiveInputPath,
				outputPath,
				scope: scopeRes.scope,
				cwd,
				template: resolvedTemplate,
				hostFonts: this.settings.enableHostFonts,
				extraArgs,
			};
			// Capture the actual build inputs before starting the renderer. The editor
			// may switch notes or templates while Chromium is producing this PDF.
			const templateSnapshot = await this.readBuildTemplate(request, vaultBasePath);
			const result = await this.pdfRunner.build(request, options?.callbacks);
			if (result.success && templateSnapshot) {
				result.contentLayout = await measurePdfTemplate(document, templateSnapshot.source, templateSnapshot.selection);
			}
			return result;
		} finally {
			await preparedInput.cleanup();
		}
	}

	private registerCommands(): void {
		// 1. pfpdfdian:open-preview
		this.addCommand({
			id: "open-preview",
			name: t("Open pfpdf Live Preview", "pfpdf のライブプレビューを開く"),
			callback: () => {
				void this.openPreviewView();
			},
		});

		// 2. pfpdfdian:build-pdf
		this.addCommand({
			id: "build-pdf",
			name: t("Build PDF with pfpdf (on-demand)", "pfpdf で PDF をビルド"),
			callback: async () => {
				const file = this.resolveActiveOrBoundFile();
				const view = this.findDocumentView(file) ?? await this.openPreviewView(file);
				if (view) {
					await view.triggerManualPdfBuild(false);
				} else {
					const result = await this.buildPdfOnDemand({ exportPermanent: false });
					if (result) {
						new Notice(
							result.success
								? t("PDF built: {path}", "PDF を {path} に保存しました。", { path: result.outputPath ?? "" })
								: t("pfpdf build failed: {reason}", "PDF のビルドに失敗しました。{reason}", { reason: result.classification }),
						);
					}
				}
			},
		});

		// 3. pfpdfdian:export-pdf
		this.addCommand({
			id: "export-pdf",
			name: t("Export PDF to Vault / Output Directory", "保管庫または指定したフォルダーに PDF をエクスポート"),
			callback: async () => {
				const file = this.resolveActiveOrBoundFile();
				const view = this.findDocumentView(file);
				if (view) {
					await view.triggerManualPdfBuild(true);
					return;
				}
				const result = await this.buildPdfOnDemand({ targetFile: file ?? undefined, exportPermanent: true });
				if (result) {
					new Notice(
						result.success
							? t("Exported PDF: {path}", "PDF を {path} にエクスポートしました。", { path: result.outputPath ?? "" })
							: t("pfpdf export failed: {reason}", "PDF のエクスポートに失敗しました。{reason}", { reason: result.classification }),
					);
				}
			},
		});

		// 4. pfpdfdian:edit-frontmatter
		this.addCommand({
			id: "edit-frontmatter",
			name: t("Edit pfpdf Front Matter", "pfpdf のフロントマターを編集"),
			callback: () => {
				const target = this.resolveFrontMatterTargetFile();
				if (!target) {
					new Notice(t("Open a Markdown note to edit pfpdf front matter.", "pfpdf のフロントマターを編集するには Markdown ノートを開いてください。"));
					return;
				}
				this.openFrontMatterModal(target, () => {
					for (const view of this.getOpenPreviewViews()) {
						view.syncSettingsFromPlugin();
					}
				});
			},
		});

		// 5. pfpdfdian:rerun-scripts
		this.addCommand({
			id: "rerun-scripts",
			name: t("Re-run Live Preview Scripts", "ライブプレビューのスクリプトを再実行"),
			callback: () => {
				const views = this.getOpenPreviewViews();
				if (views.length === 0) {
					new Notice(t("Open pfpdf Live Preview first.", "先に pfpdf のライブプレビューを開いてください。"));
					return;
				}
				for (const view of views) {
					view.rerunScripts();
				}
			},
		});

		// 6. pfpdfdian:toggle-scripts
		this.addCommand({
			id: "toggle-scripts",
			name: t("Toggle Live Preview Script Execution", "ライブプレビューでのスクリプト実行を切り替える"),
			callback: async () => {
				const enabled = !this.settings.enableScriptsInLivePreview;
				const saved = await this.setLivePreviewScripts(enabled);
				if (!saved || this.settings.enableScriptsInLivePreview !== enabled) return;
				new Notice(
					enabled
						? t("Live Preview <script> execution enabled.", "ライブプレビューでのスクリプト実行を有効にしました。")
						: t("Live Preview <script> execution disabled.", "ライブプレビューでのスクリプト実行を無効にしました。"),
				);
			},
		});

		// 7. pfpdfdian:run-doctor
		this.addCommand({
			id: "run-doctor",
			name: t("Run pfpdf --doctor Diagnostics", "pfpdf --doctor で動作環境を診断"),
			callback: async () => {
				new Notice(t("Running pfpdf --doctor...", "pfpdf --doctor を実行中…"));
				const result = await this.runDoctorDiagnostics();
				const views = this.getOpenPreviewViews();
				if (views.length > 0) {
					views[0].showDoctorOutput(result);
				}
				new Notice(
					result.success
						? t("pfpdf --doctor passed.", "pfpdf の診断が完了しました。")
						: t("pfpdf --doctor failed: {reason}", "pfpdf の診断に失敗しました。{reason}", { reason: result.classification }),
				);
			},
		});
	}

	private findDocumentView(file: TFile | null): PfpdfPreviewView | undefined {
		if (!file) return undefined;
		const target = resolveDocumentTarget(file.path, this.settings.defaultBuildScope, this.settings.folderScopes);
		return this.getOpenPreviewViews().find(view => view.showsDocument(target));
	}

	public canFollowFile(view: PfpdfPreviewView, file: TFile): boolean {
		const matching = this.findDocumentView(file);
		return matching ? matching === view : this.getOpenPreviewViews().find(p => !p.isPinned()) === view;
	}

	private async openPreviewView(file = this.resolveActiveOrBoundFile()): Promise<PfpdfPreviewView | null> {
		const { workspace } = this.app;
		const existing = this.findDocumentView(file) ?? this.getOpenPreviewViews().find(view => !view.isPinned());
		let leaf = existing?.leaf;

		if (!leaf) {
			leaf = workspace.getLeaf("split", "vertical");
			await leaf.setViewState({
				type: VIEW_TYPE_PFPDF_PREVIEW,
				active: true,
			});
		}

		await workspace.revealLeaf(leaf);
		const view = leaf.view;
		if (view instanceof PfpdfPreviewView) {
			if (file) view.bindFile(file, true);
			return view;
		}
		return null;
	}

	private getOpenPreviewViews(): PfpdfPreviewView[] {
		const views: PfpdfPreviewView[] = [];
		for (const leaf of this.app.workspace.getLeavesOfType(
			VIEW_TYPE_PFPDF_PREVIEW,
		)) {
			if (leaf.view instanceof PfpdfPreviewView) {
				views.push(leaf.view);
			}
		}
		return views;
	}

	public getVaultBasePath(): string | null {
		const adapter = this.app.vault.adapter;
		if (adapter instanceof FileSystemAdapter) {
			return adapter.getBasePath();
		}
		return null;
	}

	private resolveActiveOrBoundFile(): TFile | null {
		const preview = this.app.workspace.getActiveViewOfType(PfpdfPreviewView);
		if (preview) return preview.getBoundFile();
		const activeFile = this.app.workspace.getActiveFile();
		if (activeFile && activeFile.extension === "md") {
			return activeFile;
		}
		for (const view of this.getOpenPreviewViews()) {
			const bound = view.getBoundFile();
			if (bound) {
				return bound;
			}
		}
		return null;
	}

	private resolveFrontMatterTargetFile(): TFile | null {
		const active = this.resolveActiveOrBoundFile();
		if (!active) return null;

		const scopeRes = resolveProjectScope(
			active.path,
			this.settings.defaultBuildScope,
			this.settings.folderScopes,
		);
		if (scopeRes.scope === "folder" && scopeRes.folderPath) {
			const first = this.getFirstFolderMarkdownFile(scopeRes.folderPath);
			if (first) {
				return first;
			}
		}
		return active;
	}

	public getFirstFolderMarkdownFile(folderPath: string): TFile | null {
		const folder = this.app.vault.getFolderByPath(folderPath);
		const chapters = folder?.children.filter((item): item is TFile => item instanceof TFile && item.extension === "md");
		return chapters?.sort((a, b) => comparePfpdfFilenames(a.name, b.name))[0] ?? null;
	}

	private isPreviewBound(filePath: string): boolean {
		const norm = normalizeVaultPath(filePath);
		if (!/\.md$/i.test(norm)) {
			return false;
		}
		for (const view of this.getOpenPreviewViews()) {
			if (view.isFileBound(norm)) {
				return true;
			}
		}
		return false;
	}

	private notifyMarkdownEditorsOfBindingChange(): void {
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			if (!(leaf.view instanceof MarkdownView)) {
				continue;
			}
			const cm = (leaf.view.editor as unknown as { cm?: EditorView })?.cm;
			if (cm && typeof cm.dispatch === "function") {
				cm.dispatch({ effects: previewBindingChangedEffect.of() });
			}
		}
	}

	private isNonFirstFileInFolderScope(filePath: string): boolean {
		const norm = normalizeVaultPath(filePath);
		for (const view of this.getOpenPreviewViews()) {
			if (!view.isFileBound(norm)) {
				continue;
			}
			const scopeFiles = view.getBoundScopeFiles();
			const primaryPath = view.getPrimaryFilePath();
			if (scopeFiles.size > 1 && primaryPath !== null) {
				return normalizeVaultPath(primaryPath) !== norm;
			}
		}
		const scopeRes = resolveProjectScope(
			norm,
			this.settings.defaultBuildScope,
			this.settings.folderScopes,
		);
		if (scopeRes.scope !== "folder" || !scopeRes.folderPath) {
			return false;
		}
		const first = this.getFirstFolderMarkdownFile(scopeRes.folderPath);
		return first !== null && normalizeVaultPath(first.path) !== norm;
	}

	private checkBibliographyExists(filePath: string, relBibPath: string): boolean {
		const baseDir = getParentFolder(filePath);
		const resolved = resolveVaultRelativePath(baseDir, relBibPath);
		if (!resolved) {
			return false;
		}
		return this.app.vault.getAbstractFileByPath(resolved) instanceof TFile;
	}

	private handleEditorDiagnosticsChanged(
		filePath: string,
		items: DiagnosticItem[],
	): void {
		if (!filePath) return;
		const norm = normalizeVaultPath(filePath);
		if (items.length === 0) {
			this.editorDiagnosticsByFile.delete(norm);
		} else {
			this.editorDiagnosticsByFile.set(norm, items);
		}
		for (const view of this.getOpenPreviewViews()) {
			view.updateEditorDiagnostics(norm, items);
		}
	}

	private async flushUnsavedMarkdownFiles(
		targetFile: TFile,
		scope: BuildScope,
		folderPath: string,
	): Promise<void> {
		const targetNorm = normalizeVaultPath(targetFile.path);
		const savePromises: Promise<void>[] = [];

		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			if (!(leaf.view instanceof MarkdownView) || !leaf.view.file) {
				continue;
			}
			const leafPath = normalizeVaultPath(leaf.view.file.path);
			const shouldFlush =
				scope === "folder" && folderPath
					? getParentFolder(leafPath) === folderPath
					: leafPath === targetNorm;
			if (shouldFlush) {
				savePromises.push(leaf.view.save());
			}
		}

		await Promise.all(savePromises);
	}

	private async readBuildTemplate(request: {
		inputPath: string; scope: BuildScope; command: string; cwd: string; template?: string; extraArgs: string;
	}, vaultRoot: string) {
		try {
			let chapters = [request.inputPath];
			if (request.scope === "folder") {
				const entries = await fs.promises.readdir(request.inputPath, { withFileTypes: true });
				chapters = entries.filter(entry => entry.name.endsWith(".md") &&
					(entry.isFile() || entry.isSymbolicLink())).map(entry => path.join(request.inputPath, entry.name)).sort(comparePfpdfFilenames);
			}
			const parsed = await Promise.all(chapters.map(async chapter => parseFrontMatter(await fs.promises.readFile(chapter, "utf8"))));
			const frontMatter = request.scope === "folder" ? mergeFolderFrontMatter(parsed) : parsed[0];
			const selection = selectPreviewTemplate(request.command, request.cwd, frontMatter, request.template, request.extraArgs, vaultRoot);
			const { source } = await readPreviewTemplate(selection);
			return source ? { source, selection } : undefined;
		} catch {
			return undefined;
		}
	}
}
