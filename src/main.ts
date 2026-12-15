import { Notice, Plugin, type TFile, getLanguage } from "obsidian";
import type { DocumentTarget } from "./core/projectScope";
import { mergeSettings, remapDocumentSettings, type PfpdfdianSettings } from "./core/settings";
import type { DiagnosticItem } from "./core/types";
import { PfpdfFrontMatterModal } from "./editor/frontmatterModal";
import { setLanguage, t } from "./i18n";
import type { PfpdfBuildResult } from "./pdf/pfpdfResult";
import { PdfBuildController, type PdfBuildOptions } from "./pdfBuildController";
import { PfpdfAvailability } from "./pfpdfAvailability";
import { registerPluginCommands } from "./pluginCommands";
import { PreviewManager } from "./previewManager";
import { PfpdfdianSettingTab, type PfpdfSettingsPluginHost } from "./settings";
import { PfpdfPreviewView, type PfpdfPreviewPluginHost, VIEW_TYPE_PFPDF_PREVIEW } from "./view/PfpdfPreviewView";

export default class PfpdfdianPlugin
	extends Plugin
	implements PfpdfPreviewPluginHost, PfpdfSettingsPluginHost
{
	public settings: PfpdfdianSettings = mergeSettings(undefined);

	private readonly previews = new PreviewManager(this);
	private readonly pdfBuild = new PdfBuildController(this, () => this.previews.resolveActiveOrBoundFile());
	public readonly pfpdf = new PfpdfAvailability(() => this.settings.pfpdfCommand, () => {
		if (!this.pfpdf.directory) this.pdfBuild.suspend();
		this.previews.notifySettingsChanged();
	});
	private pendingSave = Promise.resolve();

	public override async onload(): Promise<void> {
		setLanguage(getLanguage());
		await this.loadSettings();
		await this.pfpdf.check();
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
			void this.previews.openPreviewView();
		});

		this.previews.registerEditorSupport();

		this.addSettingTab(new PfpdfdianSettingTab(this.app, this));
		registerPluginCommands(this, this.previews);
	}

	public override onunload(): void {
		this.pfpdf.dispose();
		this.pdfBuild.dispose();
		this.previews.dispose();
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

	public async setLivePreviewScripts(enabled: boolean): Promise<boolean> {
		this.settings.enableScriptsInLivePreview = enabled;
		for (const view of this.previews.getOpenPreviewViews()) view.syncLivePreviewOptions();
		try {
			await this.saveSettings();
			return true;
		} catch {
			new Notice(t("Could not save the Live Preview script setting. The change may be lost on restart.", "ライブプレビューのスクリプト実行設定を保存できませんでした。再起動すると変更が失われる可能性があります。"));
			return false;
		}
	}

	public openFrontMatterModal(file: TFile, onSaved?: () => void): void {
		void this.requirePfpdf().then(available => {
			if (available) new PfpdfFrontMatterModal(this.app, file, { onSaved, canSave: () => this.requirePfpdf() }).open();
		});
	}

	public async requirePfpdf(): Promise<boolean> {
		if (await this.pfpdf.check()) return true;
		new Notice(this.pfpdf.reason);
		return false;
	}

	public notifySettingsChanged(target?: DocumentTarget): void {
		if (!this.pfpdf.current) {
			void this.pfpdf.check();
			return;
		}
		this.previews.notifySettingsChanged(target);
	}

	public folderScopeChanged(folder: string, origin: PfpdfPreviewView): void {
		this.previews.folderScopeChanged(folder, origin);
	}

	public notifyPreviewBindingChanged(): void {
		this.previews.notifyPreviewBindingChanged();
	}

	public getEditorDiagnosticsForFiles(filePaths: readonly string[]): Map<string, DiagnosticItem[]> {
		return this.previews.getEditorDiagnosticsForFiles(filePaths);
	}

	public canFollowFile(view: PfpdfPreviewView, file: TFile): boolean {
		return this.previews.canFollowFile(view, file);
	}

	public getFirstFolderMarkdownFile(folderPath: string): TFile | null {
		return this.previews.getFirstFolderMarkdownFile(folderPath);
	}

	public getVaultBasePath(): string | null {
		return this.pdfBuild.getVaultBasePath();
	}

	public getTemplateArgument(target: DocumentTarget, vaultRoot: string, cwd: string): string | undefined {
		return this.pdfBuild.getTemplateArgument(target, vaultRoot, cwd);
	}

	public isPdfBuilding(): boolean {
		return this.pdfBuild.isPdfBuilding();
	}

	public cancelPdfBuild(): boolean {
		return this.pdfBuild.cancelPdfBuild();
	}

	public runDoctorDiagnostics(): Promise<PfpdfBuildResult> {
		return this.pdfBuild.runDoctorDiagnostics();
	}

	public buildPdfOnDemand(options?: PdfBuildOptions): Promise<PfpdfBuildResult | null> {
		return this.pdfBuild.buildPdfOnDemand(options);
	}
}
