import { type App, Modal } from "obsidian";
import { t } from "../i18n";
import { discoverInstalledBrowsers } from "../pdf/browserDiscovery";

export class BrowserPickerModal extends Modal {
	constructor(app: App, private readonly command: string,
		private readonly choose: (path: string) => void) {
		super(app);
	}

	public override async onOpen(): Promise<void> {
		this.setTitle(t("Installed browsers", "インストール済みのブラウザー"));
		const status = this.contentEl.createEl("p", { text: t("Checking local browser installations…", "インストール済みのブラウザーを確認中…"), attr: { role: "status" } });
		const list = this.contentEl.createDiv({ cls: "pfpdfdian-browser-candidates" });
		const footer = this.contentEl.createDiv({ cls: "modal-button-container" });
		const cancel = footer.createEl("button", { text: t("Cancel", "キャンセル"), attr: { type: "button" } });
		cancel.addEventListener("click", () => this.close());

		try {
			const { defaultStatus, candidates } = await discoverInstalledBrowsers(this.command);
			if (!status.isConnected) return;
			const descriptions = {
				installed: t("The pfpdf default browser is installed.", "pfpdf の既定のブラウザーが見つかりました。"),
				missing: t("The pfpdf default browser is not installed.", "pfpdf の既定のブラウザーはインストールされていません。"),
				unknown: t("The pfpdf default browser could not be identified for this command.", "このコマンドで使う pfpdf の既定のブラウザーを特定できませんでした。"),
			};
			status.setText(descriptions[defaultStatus]);
			for (const candidate of candidates) {
				const button = list.createEl("button", { cls: "pfpdfdian-browser-candidate", attr: { type: "button" } });
				button.createSpan({ text: candidate.kind === "managed" ? t("pfpdf default · Chrome for Testing", "pfpdf の既定 · Chrome for Testing") : candidate.name });
				button.createEl("small", { text: candidate.path });
				button.addEventListener("click", () => {
					this.choose(candidate.path);
					this.close();
				});
			}
			if (candidates.length) return;
		} catch {
			if (!status.isConnected) return;
			status.setText(t("Could not check local browser installations.", "インストール済みのブラウザーを確認できませんでした。"));
		}
		const help = list.createEl("p");
		help.appendText(t("To enter a browser manually, open ", "手動で設定するには、Chrome または Chromium では "));
		help.createEl("code", { text: "chrome://version" });
		help.appendText(t(" in Chrome or Chromium, or ", "、Edge では "));
		help.createEl("code", { text: "edge://version" });
		help.appendText(t(" in Edge. Copy the Executable Path and paste it into Chromium executable path in settings.", " を開きます。「実行ファイルのパス」をコピーし、設定の「Chromium の実行ファイル」に貼り付けてください。"));
	}

	public override onClose(): void { this.contentEl.empty(); }
}
