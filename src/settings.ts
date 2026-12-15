import {
	type App,
	Notice,
	type Plugin,
	PluginSettingTab,
	type Setting,
	type SettingDefinitionItem,
} from "obsidian";
import {
	DEFAULT_SETTINGS,
	mergeSettings,
	type PfpdfdianSettings,
} from "./core/settings";
import { browserSourceLabel, getBrowserPathSources } from "./pdf/pfpdfArgs";
import type { PfpdfBuildResult } from "./pdf/pfpdfResult";
import { t } from "./i18n";
import { BrowserPickerModal } from "./view/browserPickerModal";

export { DEFAULT_SETTINGS, mergeSettings, type PfpdfdianSettings };

export interface PfpdfSettingsPluginHost extends Plugin {
	settings: PfpdfdianSettings;
	notifySettingsChanged(): void;
	setLivePreviewScripts(enabled: boolean): Promise<boolean>;
	runDoctorDiagnostics(): Promise<PfpdfBuildResult>;
}

export class PfpdfdianSettingTab extends PluginSettingTab {
	private readonly plugin: PfpdfSettingsPluginHost;
	private readonly browserRows = new Set<() => void>();

	constructor(app: App, plugin: PfpdfSettingsPluginHost) {
		super(app, plugin);
		this.plugin = plugin;
	}

	public override getSettingDefinitions(): SettingDefinitionItem<keyof PfpdfdianSettings>[] {
		return [
			{
				type: "group",
				heading: t("pfpdf CLI (required)", "pfpdf CLI（必須）"),
				items: [
					{
						name: t("pfpdf command", "pfpdf コマンド"),
						desc: t("Install @pfnet-research/pfpdf and enter pfpdf, the full path to its npm or pnpm launcher, or node followed by the absolute path to its declared JavaScript entry point. Quote paths containing spaces. The plugin checks local files without running the CLI. Custom wrappers and standalone executables are unsupported.", "必須の @pfnet-research/pfpdf をインストールし、pfpdf または npm・pnpm のランチャーの絶対パスを入力してください。node に続けて公式の JavaScript 起動ファイルの絶対パスも指定できます。空白を含むパスは引用符で囲んでください。CLI を実行せずにローカルファイルを確認します。独自のラッパーや単体の実行ファイルは利用できません。"),
						control: { type: "text", key: "pfpdfCommand", placeholder: "pfpdf" },
					},
					{
						name: t("Chromium executable path", "Chromium の実行ファイル"),
						desc: t("Choose an installed browser for PDF builds and exports or enter its full path without quotes. Find installed browsers checks local installation folders when opened.", "PDF のビルドとエクスポートに使うブラウザーを選ぶか、実行ファイルの絶対パスを引用符で囲まずに入力してください。「インストール済みのブラウザーを探す」を開くと、この PC のインストール先を調べます。"),
						aliases: [t("Find installed browsers", "ブラウザーを探す"), "Chrome", "Edge", "Chromium"],
						render: setting => this.renderBrowserSetting(setting),
					},
					{
						name: t("Default build scope", "既定のビルド対象"),
						desc: t("Choose the default for folders without a saved scope. Notes at the vault root use File scope.", "ビルド対象をまだ設定していないフォルダーに適用します。保管庫の直下ではノート単位でビルドします。"),
						control: { type: "dropdown", key: "defaultBuildScope", options: { file: t("File (single note)", "ファイル（現在のノート）"), folder: t("Folder (merge sorted .md files)", "フォルダー（.md ファイルを名前順に結合）") } },
					},
					{
						name: t("PDF output mode", "PDF の保存先"),
						desc: t("Preview builds can use temporary storage. Export PDF saves a permanent copy.", "プレビュー用の PDF は一時フォルダーに保存できます。エクスポートした PDF は後からも利用できます。"),
						control: { type: "dropdown", key: "pdfOutputMode", options: { temp: t("Temp directory (recommended)", "一時フォルダー（推奨）"), alongside: t("Alongside source file / folder", "元のファイルまたはフォルダーと同じ場所"), custom: t("Custom output directory", "指定したフォルダー") } },
					},
					{
						name: t("Custom PDF output directory", "PDF の保存先フォルダー"),
						desc: t("Build and Export both write here in custom output mode. Absolute paths and paths starting with ../ can save PDFs outside the vault.", "保存先に「指定したフォルダー」を選ぶと、ビルドとエクスポートの両方でここに保存します。絶対パスや ../ で始まるパスを指定すると、保管庫の外にも保存できます。"),
						control: { type: "text", key: "customOutputDir", placeholder: "exports/pdf" },
					},
					{
						name: t("Default custom template path", "既定のテンプレート"),
						desc: t("Choose a preset, local template directory, or Git template. Only PDF builds and exports fetch Git templates. Live Preview requires a readable local template.", "プリセット、ローカルのテンプレートフォルダー、Git テンプレートのいずれかを指定します。Git テンプレートは PDF のビルド・エクスポート時のみ取得します。ライブプレビューには読み取り可能なローカルテンプレートが必要です。"),
						control: { type: "text", key: "customTemplatePath", placeholder: "./templates/custom" },
					},
					{
						name: t("Extra CLI arguments", "CLI の追加引数"),
						desc: t("Build PDF uses --log-level info. Set --log-level here or in pfpdf command to override it. Use the preview toolbar to reopen the build log and drag its divider to resize it. A Git logo source contacts the selected Git host.", "「PDF をビルド」の既定値は --log-level info です。ログレベルを変えるには、ここか「pfpdf コマンド」で --log-level を指定してください。ビルドログはプレビューのツールバーから開き直せます。高さは境界をドラッグして調整できます。Git でロゴを指定すると、指定先のホストに接続します。"),
						control: { type: "text", key: "extraArgs", placeholder: "--log-level debug" },
					},
					{
						name: t("Enable host fonts (--host-fonts)", "システムのフォントを使う（--host-fonts）"),
						desc: t("Pass --host-fonts to pfpdf so it can use system-installed fonts.", "pfpdf に --host-fonts を渡し、この PC にインストールされているフォントを使えるようにします。"),
						control: { type: "toggle", key: "enableHostFonts" },
					},
					{
						name: t("Verify pfpdf environment (pfpdf --doctor)", "pfpdf の動作環境を診断（pfpdf --doctor）"),
						desc: t("After verifying the launcher, run pfpdf to check fonts and the selected browser or its local cache. If a browser is available, pfpdf renders a temporary sample PDF. Diagnostics skip your document, template, and logo.", "起動ファイルを確認できた場合に限り、pfpdf でフォントと選択済みのブラウザーを診断します。未選択の場合はローカルキャッシュを検索します。ブラウザーが見つかると、一時フォルダーにサンプル PDF を作成します。編集中の文書や指定したテンプレート、ロゴは診断に使用しません。"),
						render: (setting) => this.renderDoctor(setting),
					},
				],
			},
			{
				type: "group",
				heading: t("Live Preview & security", "ライブプレビューとセキュリティ"),
				items: [
					{
						name: t("Enable <script> execution in Live Preview", "ライブプレビューで <script> を実行"),
						desc: t("Run inline and vault-relative document scripts in a sandboxed iframe isolated from Obsidian and Node.js.", "文書に埋め込まれたスクリプトと保管庫内の相対パスで指定したスクリプトを、Obsidian や Node.js から隔離した iframe 内で実行します。"),
						control: { type: "toggle", key: "enableScriptsInLivePreview" },
					},
					{
						name: t("Allow external HTTPS resources in Live Preview", "ライブプレビューで外部への HTTPS 通信を許可"),
						desc: t("Allow HTTPS images, fonts, stylesheets, scripts, and script requests from trusted documents. Vault-relative assets load locally.", "信頼できる文書で、画像、フォント、スタイルシート、スクリプトの HTTPS 経由での読み込みと、スクリプトからの HTTPS リクエストを許可します。保管庫内の相対パスで指定したファイルはローカルから読み込みます。"),
						control: { type: "toggle", key: "allowExternalResourcesInLivePreview" },
					},
					{
						name: t("Bidirectional scroll & source sync", "スクロール位置と編集位置を同期"),
						desc: t("Sync the editor cursor with Live Preview and double-click or Ctrl/Cmd-click the preview to jump to the source.", "エディターのカーソル位置をライブプレビューに反映します。プレビューをダブルクリックするか、Ctrl または Cmd を押しながらクリックすると、対応する箇所をエディターで開けます。"),
						control: { type: "toggle", key: "enableSyncScroll" },
					},
					{
						name: t("Live preview patch debounce (ms)", "ライブプレビューの更新までの待ち時間（ミリ秒）"),
						desc: t("Delay before applying incremental text or Markdown updates. The default is 50 ms.", "テキストや Markdown の編集をプレビューに反映するまでの待ち時間です。既定値は 50 ミリ秒です。"),
						control: { type: "text", key: "liveDebounceMs", placeholder: "50" },
					},
					{
						name: t("Script / full-reload debounce (ms)", "プレビューの再読み込みまでの待ち時間（ミリ秒）"),
						desc: t("Delay before reloading the preview when scripts, styles, or front matter change. The default is 250 ms.", "スクリプト、スタイル、フロントマターの変更後、プレビュー全体を再読み込みするまでの待ち時間です。既定値は 250 ミリ秒です。"),
						control: { type: "text", key: "scriptDebounceMs", placeholder: "250" },
					},
				],
			},
			{
				type: "group",
				heading: t("HTML & Docs as Code editing", "HTML と文書の編集"),
				items: [
					{
						name: t("Auto-close HTML tags", "HTML の閉じタグを自動挿入"),
						desc: t("Insert a matching closing tag when typing > in a note open in Live Preview.", "ライブプレビューで開いているノートに > を入力すると、対応する閉じタグを挿入します。"),
						control: { type: "toggle", key: "enableHtmlAutoClose" },
					},
					{
						name: t("Auto-rename paired HTML tags", "HTML の開始タグと閉じタグの名前を同期"),
						desc: t("Update the matching opening or closing tag when renaming an HTML tag in a note open in Live Preview.", "ライブプレビューで開いているノートで HTML タグの名前を変更すると、対になるタグの名前も更新します。"),
						control: { type: "toggle", key: "enableHtmlAutoRename" },
					},
					{
						name: t("HTML, <script> & pfpdf diagnostics", "HTML・スクリプト・pfpdf の診断"),
						desc: t("Check HTML, JavaScript syntax, and pfpdf front matter in notes open in Live Preview.", "ライブプレビューで開いているノートの HTML、JavaScript の構文、pfpdf のフロントマターを確認します。"),
						control: { type: "toggle", key: "enableHtmlDiagnostics" },
					},
				],
			},
		];
	}

	public override getControlValue(key: string): unknown {
		if (key === "liveDebounceMs" || key === "scriptDebounceMs") {
			return String(this.plugin.settings[key]);
		}
		return super.getControlValue(key);
	}

	public override async setControlValue(key: string, value: unknown): Promise<void> {
		switch (key) {
			case "enableScriptsInLivePreview":
				if (typeof value === "boolean") await this.plugin.setLivePreviewScripts(value);
				return;
			case "liveDebounceMs":
			case "scriptDebounceMs": {
				if (typeof value !== "string") return;
				const delay = Number.parseInt(value, 10);
				if (!Number.isFinite(delay) || delay < 0) return;
				value = delay;
				break;
			}
			case "pfpdfCommand":
			case "browserPath":
			case "customOutputDir":
			case "customTemplatePath":
				if (typeof value !== "string") return;
				value = value.trim() || (key === "pfpdfCommand" ? DEFAULT_SETTINGS.pfpdfCommand : "");
				break;
			case "defaultBuildScope":
				value = value === "folder" ? "folder" : "file";
				break;
			case "pdfOutputMode":
				if (value !== "temp" && value !== "alongside" && value !== "custom") return;
				break;
		}
		await super.setControlValue(key, value);
		if (key === "pfpdfCommand" || key === "extraArgs" || key === "browserPath") {
			for (const refresh of this.browserRows) refresh();
		}
		this.plugin.notifySettingsChanged();
	}

	private browserPathLock(): string {
		try {
			const { pfpdfCommand, extraArgs } = this.plugin.settings;
			const sources = getBrowserPathSources(pfpdfCommand, extraArgs);
			return sources.length ? t("--browser-path is set in {sources}.", "{sources}で --browser-path を指定しています。", { sources: sources.map(browserSourceLabel).join(t(" and ", "と")) }) : "";
		} catch (error) {
			return error instanceof Error ? error.message : t("Check the pfpdf command and extra CLI arguments.", "pfpdf コマンドと CLI の追加引数を確認してください。");
		}
	}

	private renderBrowserSetting(setting: Setting): () => void {
		const source = setting.descEl.createDiv({ attr: { role: "status" } });
		const controls = setting.controlEl;
		controls.addClass("pfpdfdian-browser-controls");
		const input = controls.createEl("input", { type: "text", attr: { "aria-label": t("Chromium executable path", "Chromium の実行ファイル") } });
		const find = controls.createEl("button", { text: t("Find installed browsers…", "インストール済みのブラウザーを探す…"), attr: { type: "button" } });
		const clear = controls.createEl("button", { text: t("Clear saved path", "保存したパスを消去"), attr: { type: "button" } });
		const refresh = (): void => {
			const lock = this.browserPathLock();
			const saved = this.plugin.settings.browserPath;
			input.disabled = find.disabled = Boolean(lock);
			if (input.ownerDocument.activeElement !== input || lock) input.value = saved;
			source.setText(lock);
			clear.hidden = !lock || !saved;
		};
		const save = (value: string): void => {
			const lock = this.browserPathLock();
			if (lock && value) {
				new Notice(lock);
				refresh();
				return;
			}
			void this.setControlValue("browserPath", value).catch(() => new Notice(t("Could not save the Chromium executable path.", "Chromium の実行ファイルのパスを保存できませんでした。")));
		};
		input.addEventListener("input", () => save(input.value));
		clear.addEventListener("click", () => save(""));
		find.addEventListener("click", () => {
			const picker = new BrowserPickerModal(this.app, this.plugin.settings.pfpdfCommand, save);
			picker.open();
		});
		refresh();
		this.browserRows.add(refresh);
		return () => { this.browserRows.delete(refresh); };
	}

	private renderDoctor(setting: Setting): void {
		const output = setting.descEl.createEl("pre", { cls: "pfpdfdian-doctor-output" });
		output.hidden = true;
		setting.addButton((button) => button.setButtonText(t("Run pfpdf --doctor", "pfpdf --doctor を実行")).setCta().onClick(async () => {
			button.setDisabled(true).setButtonText(t("Running...", "実行中…"));
			output.hidden = false;
			output.textContent = t("Running pfpdf --doctor...", "pfpdf --doctor を実行中…");
			try {
				const result = await this.plugin.runDoctorDiagnostics();
				output.textContent = [
					`$ ${result.command} ${result.args.join(" ")}`,
					result.stdout.trim(),
					result.stderr.trim(),
					`[${result.classification}] (${result.durationMs}ms)`,
				].filter(Boolean).join("\n\n");
				output.classList.toggle("is-error", !result.success);
				new Notice(result.success ? t("pfpdf --doctor passed.", "pfpdf の診断が完了しました。") : t("pfpdf --doctor failed: {reason}", "pfpdf の診断に失敗しました。{reason}", { reason: result.classification }));
			} finally {
				button.setDisabled(false).setButtonText(t("Run pfpdf --doctor", "pfpdf --doctor を実行"));
			}
		}));
	}
}
