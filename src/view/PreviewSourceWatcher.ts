import { Component, MarkdownView, TFile, TFolder, type App, type Editor, type TAbstractFile } from "obsidian";
import { getParentFolder, normalizeVaultPath, resolveDocumentTarget } from "../core/projectScope";
import { getDocumentTemplate, type PfpdfdianSettings } from "../core/settings";
import type { PreviewDocumentSession } from "./PreviewDocumentSession";
import type { RefreshOptions } from "./PreviewRenderer";

interface SourceActions {
	settings(): PfpdfdianSettings;
	isPinned(): boolean;
	canFollow(file: TFile): boolean;
	bind(file: TFile): void;
	syncCursor(file: TFile, editor: Editor): void;
	refresh(options: RefreshOptions): void;
	invalidateBibliography(path: string): void;
	firstChapter(folderPath: string): TFile | null;
	clearTarget(keepFolder?: boolean): void;
	updateToolbar(): void;
	reloadSettings(): void;
}

export class PreviewSourceWatcher extends Component {
	constructor(
		private readonly app: App,
		private readonly session: PreviewDocumentSession,
		private readonly actions: SourceActions,
	) {
		super();
	}

	override onload(): void {
		const { workspace, vault } = this.app;
		this.registerEvent(workspace.on("active-leaf-change", leaf => {
			if (leaf?.view instanceof MarkdownView) this.followEditor(leaf.view);
		}));
		this.registerEvent(workspace.on("file-open", file => {
			const view = workspace.getActiveViewOfType(MarkdownView);
			if (view && view.file === file) this.followEditor(view);
		}));
		this.registerEvent(workspace.on("editor-change", (editor, info) => {
			const file = info.file;
			if (!file || file.extension !== "md") return;
			if (!this.session.file && !this.actions.isPinned()) this.actions.bind(file);
			if (!this.session.contains(file.path)) return;

			const content = editor.getValue();
			if (this.session.inputs.get(file.path) !== content) {
				this.session.inputs.set(file.path, content);
				this.actions.refresh({ activeEditorContent: { path: file.path, content } });
			}
			this.actions.syncCursor(file, editor);
		}));
		this.registerEvent(vault.on("modify", file => this.onModify(file)));
		this.registerEvent(vault.on("create", file => {
			if (file instanceof TFile) this.onStructureChange(file.path);
		}));
		this.registerEvent(vault.on("delete", file => this.onDelete(file)));
		this.registerEvent(vault.on("rename", (file, oldPath) => this.onRename(file, oldPath)));
	}

	private followEditor(view: MarkdownView): void {
		const file = view.file;
		if (!file || file.extension !== "md") return;
		const { defaultBuildScope, folderScopes } = this.actions.settings();
		const same = this.session.shows(resolveDocumentTarget(file.path, defaultBuildScope, folderScopes));
		if (!same && (this.actions.isPinned() || !this.actions.canFollow(file))) return;
		this.actions.bind(file);
		if (same) this.actions.syncCursor(file, view.editor);
	}

	private async onModify(file: TAbstractFile): Promise<void> {
		if (!(file instanceof TFile)) return;
		const norm = normalizeVaultPath(file.path);
		const asset = this.session.watchedLocalAssets.has(norm);
		const bib = this.session.watchedBibFiles.has(norm);
		const chapter = this.session.files.has(norm);
		if (!asset && !bib && !chapter) return;
		if (bib) this.actions.invalidateBibliography(norm);

		if (chapter && !asset && !bib) {
			if (this.app.workspace.getActiveViewOfType(MarkdownView)?.file === file) return;
			const saved = await this.app.vault.cachedRead(file).catch(() => undefined);
			// An autosave can arrive after the editor has already switched chapters.
			if (!this.session.contains(norm) || this.session.inputs.get(norm) === saved) return;
		}

		if (chapter) this.session.inputs.delete(norm);
		this.actions.refresh({ immediate: false });
	}

	private onStructureChange(...paths: string[]): void {
		const target = this.session.target;
		if (!target) return;
		const affectsPreview = paths.some(name => this.session.watchedLocalAssets.has(name) ||
			this.session.watchedBibFiles.has(name) ||
			(target.scope === "folder" && name.endsWith(".md") && getParentFolder(name) === target.path));
		if (!affectsPreview) return;
		if (!this.session.file && target.scope === "folder") this.session.file = this.actions.firstChapter(target.path);
		this.actions.refresh({ immediate: false });
	}

	private onDelete(file: TAbstractFile): void {
		const target = this.session.target;
		if (file instanceof TFolder && target && (target.path === file.path || target.path.startsWith(file.path + "/"))) {
			this.actions.clearTarget();
		} else if (file instanceof TFile) {
			if (file.path === this.session.file?.path) this.replaceDeletedChapter();
			else this.onStructureChange(file.path);
		}
	}

	private onRename(file: TAbstractFile, oldPath: string): void {
		const target = this.session.target;
		if (file instanceof TFolder && target) {
			if (target.path === oldPath || target.path.startsWith(oldPath + "/")) {
				if (this.session.file) this.actions.bind(this.session.file);
				else {
					this.session.target = { scope: target.scope, path: file.path + target.path.slice(oldPath.length) };
					this.actions.updateToolbar();
				}
			} else {
				const template = getDocumentTemplate(this.actions.settings(), target);
				if (template?.kind === "vault" && (template.path === file.path || template.path.startsWith(file.path + "/"))) {
					this.actions.reloadSettings();
				}
			}
			return;
		}
		if (!(file instanceof TFile)) return;
		if (file !== this.session.file) {
			this.onStructureChange(file.path, oldPath);
		} else if (file.extension !== "md" || (target?.scope === "folder" && getParentFolder(file.path) !== target.path)) {
			this.replaceDeletedChapter();
		} else {
			this.actions.bind(file);
			if (target === this.session.target) this.actions.refresh({ immediate: false });
		}
	}

	private replaceDeletedChapter(): void {
		const target = this.session.target;
		if (target?.scope === "folder") {
			const folder = this.app.vault.getAbstractFileByPath(target.path);
			const next = folder instanceof TFolder && folder.children.find(
				(child): child is TFile => child instanceof TFile && child.extension === "md" && child !== this.session.file);
			if (next) {
				this.session.file = next;
				this.actions.refresh({ immediate: true });
				return;
			}
		}
		this.actions.clearTarget(target?.scope === "folder");
	}
}
