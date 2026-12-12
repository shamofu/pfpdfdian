import { MarkdownView, TFile, type App, type Component, type Editor } from "obsidian";
import { normalizeVaultPath } from "../core/projectScope";
import type { PreviewInverseSyncLocation } from "../preview/livePreviewHost";

export class PreviewSync {
	private lastSyncedCursorKey = "";

	constructor(
		private readonly app: App,
		private readonly isFileBound: (path: string) => boolean,
		readonly enabled: () => boolean,
		private readonly scrollToLine: (line: number, path: string) => void,
	) {}

	register(component: Component): void {
		const syncActiveEditorCursor = (): void => {
			if (!this.enabled()) {
				return;
			}
			const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
			if (!mdView?.file || !this.isFileBound(mdView.file.path)) {
				return;
			}
			const line = mdView.editor.getCursor().line + 1;
			this.syncCursor(mdView.file.path, line);
		};
		component.registerDomEvent(document, "keyup", syncActiveEditorCursor);
		component.registerDomEvent(document, "mouseup", syncActiveEditorCursor);
	}

	forward(filePath: string, editor: Editor): void {
		if (this.enabled()) {
			this.syncCursor(filePath, editor.getCursor().line + 1);
		}
	}

	reset(): void {
		this.lastSyncedCursorKey = "";
	}

	private syncCursor(filePath: string, line: number): void {
		const normPath = normalizeVaultPath(filePath);
		const key = `${normPath}:${line}`;
		if (key === this.lastSyncedCursorKey) {
			return;
		}
		this.lastSyncedCursorKey = key;
		this.scrollToLine(line, normPath);
	}

	async handleInverseSync(
		location: PreviewInverseSyncLocation,
	): Promise<void> {
		if (!location.filePath || !this.isFileBound(location.filePath)) return;
		await this.jumpToFileLocation(location.filePath, location.line);
	}

	async jumpToFileLocation(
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
