import { stat } from "node:fs/promises";
import * as path from "node:path";
import { App, Notice, SuggestModal } from "obsidian";
import { t } from "../i18n";
import { normalizeVaultPath, type SavedTemplate } from "../core/projectScope";

type DirectoryTemplate = Exclude<SavedTemplate, { kind: "preset" }>;

/** Uses Obsidian's keyboard-accessible folder suggestions and accepts a typed local path. */
export class TemplateDirectoryModal extends SuggestModal<DirectoryTemplate> {
	constructor(app: App, private readonly vaultRoot: string, private readonly choose: (value: DirectoryTemplate) => void) {
		super(app);
		this.setPlaceholder(t("Find a vault folder or enter an absolute directory path", "保管庫内のフォルダーを検索するか、絶対パスを入力"));
		this.inputEl.setAttribute("aria-label", t("Template directory", "テンプレートフォルダー"));
		this.emptyStateText = t("No matching vault folder", "保管庫に該当するフォルダーがありません");
	}

	public override getSuggestions(query: string): DirectoryTemplate[] {
		const text = query.trim();
		if (path.isAbsolute(text)) {
			const absolute = path.resolve(text);
			const relative = path.relative(this.vaultRoot, absolute);
			if (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep)) {
				return [{ kind: "vault", path: normalizeVaultPath(relative) }];
			}
			return [{ kind: "external", path: absolute }];
		}
		const search = normalizeVaultPath(text).toLowerCase();
		return this.app.vault.getAllFolders(true)
			.map(folder => normalizeVaultPath(folder.path))
			.filter(folder => folder.toLowerCase().includes(search))
			.sort()
			.map(folder => ({ kind: "vault", path: folder }));
	}

	public override renderSuggestion(value: DirectoryTemplate, el: HTMLElement): void {
		el.setText(value.path || "/");
	}

	public override onChooseSuggestion(value: DirectoryTemplate): void {
		const directory = value.kind === "vault" ? path.resolve(this.vaultRoot, value.path) : value.path;
		void stat(directory).then(info => info.isDirectory(), () => false).then(exists => {
			if (exists) this.choose(value);
			else new Notice(t("Template directory not found: {path}", "テンプレートフォルダーが見つかりません。{path}", { path: directory }));
		});
	}
}
