import { Notice, type Plugin } from "obsidian";
import { t } from "./i18n";
import type { PreviewManager } from "./previewManager";
import type { PfpdfSettingsPluginHost } from "./settings";
import type { PfpdfPreviewPluginHost } from "./view/PfpdfPreviewView";

type CommandHost = Pick<Plugin, "addCommand">
	& Pick<PfpdfPreviewPluginHost, "settings" | "buildPdfOnDemand" | "openFrontMatterModal" | "setLivePreviewScripts" | "requirePfpdf">
	& Pick<PfpdfSettingsPluginHost, "runDoctorDiagnostics">;

export function registerPluginCommands(plugin: CommandHost, previews: PreviewManager): void {
	plugin.addCommand({
		id: "open-preview",
		name: t("Open pfpdf Live Preview", "pfpdf のライブプレビューを開く"),
		callback: () => {
			void previews.openPreviewView();
		},
	});

	plugin.addCommand({
		id: "build-pdf",
		name: t("Build PDF with pfpdf (on-demand)", "pfpdf で PDF をビルド"),
		callback: async () => {
			const file = previews.resolveActiveOrBoundFile();
			const view = previews.findDocumentView(file) ?? await previews.openPreviewView(file);
			if (view) {
				await view.triggerManualPdfBuild(false);
			} else {
				const result = await plugin.buildPdfOnDemand({ exportPermanent: false });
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

	plugin.addCommand({
		id: "export-pdf",
		name: t("Export PDF to Vault / Output Directory", "保管庫または指定したフォルダーに PDF をエクスポート"),
		callback: async () => {
			const file = previews.resolveActiveOrBoundFile();
			const view = previews.findDocumentView(file);
			if (view) {
				await view.triggerManualPdfBuild(true);
				return;
			}
			const result = await plugin.buildPdfOnDemand({ targetFile: file ?? undefined, exportPermanent: true });
			if (result) {
				new Notice(
					result.success
						? t("Exported PDF: {path}", "PDF を {path} にエクスポートしました。", { path: result.outputPath ?? "" })
						: t("pfpdf export failed: {reason}", "PDF のエクスポートに失敗しました。{reason}", { reason: result.classification }),
				);
			}
		},
	});

	plugin.addCommand({
		id: "edit-frontmatter",
		name: t("Edit pfpdf Front Matter", "pfpdf のフロントマターを編集"),
		callback: () => {
			const target = previews.resolveFrontMatterTargetFile();
			if (!target) {
				new Notice(t("Open a Markdown note to edit pfpdf front matter.", "pfpdf のフロントマターを編集するには Markdown ノートを開いてください。"));
				return;
			}
			plugin.openFrontMatterModal(target, () => {
				for (const view of previews.getOpenPreviewViews()) {
					view.syncSettingsFromPlugin();
				}
			});
		},
	});

	plugin.addCommand({
		id: "rerun-scripts",
		name: t("Re-run Live Preview Scripts", "ライブプレビューのスクリプトを再実行"),
		callback: async () => {
			if (!await plugin.requirePfpdf()) return;
			const views = previews.getOpenPreviewViews();
			if (views.length === 0) {
				new Notice(t("Open pfpdf Live Preview first.", "先に pfpdf のライブプレビューを開いてください。"));
				return;
			}
			for (const view of views) {
				view.rerunScripts();
			}
		},
	});

	plugin.addCommand({
		id: "toggle-scripts",
		name: t("Toggle Live Preview Script Execution", "ライブプレビューでのスクリプト実行を切り替える"),
		callback: async () => {
			if (!await plugin.requirePfpdf()) return;
			const enabled = !plugin.settings.enableScriptsInLivePreview;
			const saved = await plugin.setLivePreviewScripts(enabled);
			if (!saved || plugin.settings.enableScriptsInLivePreview !== enabled) return;
			new Notice(
				enabled
					? t("Live Preview <script> execution enabled.", "ライブプレビューでのスクリプト実行を有効にしました。")
					: t("Live Preview <script> execution disabled.", "ライブプレビューでのスクリプト実行を無効にしました。"),
			);
		},
	});

	plugin.addCommand({
		id: "run-doctor",
		name: t("Run pfpdf --doctor Diagnostics", "pfpdf --doctor で動作環境を診断"),
		callback: async () => {
			new Notice(t("Running pfpdf --doctor...", "pfpdf --doctor を実行中…"));
			const result = await plugin.runDoctorDiagnostics();
			const views = previews.getOpenPreviewViews();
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
