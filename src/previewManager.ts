import type { EditorView } from "@codemirror/view";
import { MarkdownView, type Plugin, TFile, editorInfoField } from "obsidian";
import { comparePfpdfFilenames } from "./core/collector";
import {
	getParentFolder,
	normalizeVaultPath,
	resolveDocumentTarget,
	resolveProjectScope,
	type DocumentTarget,
} from "./core/projectScope";
import type { PfpdfdianSettings } from "./core/settings";
import type { DiagnosticItem } from "./core/types";
import type { PfpdfAvailability } from "./pfpdfAvailability";
import { createPfpdfEditorExtensions, previewBindingChangedEffect } from "./editor/htmlEditorExtensions";
import { PfpdfEditorSuggest } from "./editor/pfpdfSuggest";
import { resolveVaultRelativePath } from "./preview/assetInliner";
import { PfpdfPreviewView, VIEW_TYPE_PFPDF_PREVIEW } from "./view/PfpdfPreviewView";

type PreviewManagerHost = Pick<Plugin, "app" | "registerEditorSuggest" | "registerEditorExtension"> & {
	readonly settings: PfpdfdianSettings;
	readonly pfpdf: PfpdfAvailability;
};

export class PreviewManager {
	private readonly editorDiagnosticsByFile = new Map<string, DiagnosticItem[]>();
	private editorSuggest: PfpdfEditorSuggest | null = null;

	constructor(private readonly host: PreviewManagerHost) {}

	public registerEditorSupport(): void {
		this.editorSuggest = new PfpdfEditorSuggest(this.host.app, {
			getCitationEntries: (file, content) =>
				this.findDocumentView(file)?.getCitationEntries(file, content) ?? Promise.resolve([]),
			isPreviewBound: (filePath) => this.isPreviewBound(filePath),
		});
		this.host.registerEditorSuggest(this.editorSuggest);

		this.host.registerEditorExtension(
			createPfpdfEditorExtensions({
				getSettings: () => this.host.settings,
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
	}

	public dispose(): void {
		this.editorDiagnosticsByFile.clear();
		this.editorSuggest = null;
	}

	public findDocumentView(file: TFile | null): PfpdfPreviewView | undefined {
		if (!file) return undefined;
		const target = resolveDocumentTarget(file.path, this.host.settings.defaultBuildScope, this.host.settings.folderScopes);
		const matching = this.getOpenPreviewViews().filter(view => view.showsDocument(target));
		return matching.find(view => view.isPinned()) ?? matching[0];
	}

	public canFollowFile(view: PfpdfPreviewView, file: TFile): boolean {
		const matching = this.findDocumentView(file);
		return matching ? matching === view : this.getOpenPreviewViews().find(p => !p.isPinned()) === view;
	}

	public async openPreviewView(file = this.resolveActiveOrBoundFile()): Promise<PfpdfPreviewView | null> {
		const { workspace } = this.host.app;
		const existing = this.findDocumentView(file) ?? this.getOpenPreviewViews().find(view => !view.isPinned());
		if (existing) await this.host.pfpdf.check();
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

	public getOpenPreviewViews(): PfpdfPreviewView[] {
		const views: PfpdfPreviewView[] = [];
		for (const leaf of this.host.app.workspace.getLeavesOfType(
			VIEW_TYPE_PFPDF_PREVIEW,
		)) {
			if (leaf.view instanceof PfpdfPreviewView) {
				views.push(leaf.view);
			}
		}
		return views;
	}

	public resolveActiveOrBoundFile(): TFile | null {
		const preview = this.host.app.workspace.getActiveViewOfType(PfpdfPreviewView);
		if (preview) return preview.getBoundFile();
		const activeFile = this.host.app.workspace.getActiveFile();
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

	public resolveFrontMatterTargetFile(): TFile | null {
		const active = this.resolveActiveOrBoundFile();
		if (!active) return null;

		const scopeRes = resolveProjectScope(
			active.path,
			this.host.settings.defaultBuildScope,
			this.host.settings.folderScopes,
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
		const folder = this.host.app.vault.getFolderByPath(folderPath);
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
			this.host.settings.defaultBuildScope,
			this.host.settings.folderScopes,
		);
		if (scopeRes.scope !== "folder" || !scopeRes.folderPath) {
			return false;
		}
		const first = this.getFirstFolderMarkdownFile(scopeRes.folderPath);
		return first !== null && normalizeVaultPath(first.path) !== norm;
	}

	public notifySettingsChanged(target?: DocumentTarget): void {
		for (const view of this.getOpenPreviewViews()) {
			if (!target || view.showsDocument(target)) view.syncSettingsFromPlugin();
		}
		if (!target) this.notifyPreviewBindingChanged();
	}

	public folderScopeChanged(folder: string, origin: PfpdfPreviewView): void {
		origin.syncSettingsFromPlugin();
		for (const view of this.getOpenPreviewViews()) {
			if (view === origin) continue;
			const file = view.getBoundFile();
			if (!file || getParentFolder(file.path) !== folder) continue;
			const target = resolveDocumentTarget(file.path, this.host.settings.defaultBuildScope, this.host.settings.folderScopes);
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

	private notifyMarkdownEditorsOfBindingChange(): void {
		for (const leaf of this.host.app.workspace.getLeavesOfType("markdown")) {
			if (!(leaf.view instanceof MarkdownView)) {
				continue;
			}
			const cm = (leaf.view.editor as unknown as { cm?: EditorView })?.cm;
			if (cm && typeof cm.dispatch === "function") {
				cm.dispatch({ effects: previewBindingChangedEffect.of() });
			}
		}
	}

	private checkBibliographyExists(filePath: string, relBibPath: string): boolean {
		const baseDir = getParentFolder(filePath);
		const resolved = resolveVaultRelativePath(baseDir, relBibPath);
		if (!resolved) {
			return false;
		}
		return this.host.app.vault.getAbstractFileByPath(resolved) instanceof TFile;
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
}
