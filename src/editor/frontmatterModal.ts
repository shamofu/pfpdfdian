import { t } from "../i18n";
import { type App, Modal, Notice, Setting, type TFile } from "obsidian";
import { parseFrontMatter } from "../core/frontmatter";
import {
	DEFAULT_PFPDF_DIRECTION,
	DEFAULT_PFPDF_PAGE_SIZE,
	isPageSizePreset,
	isPfpdfDirection,
	isValidTemplateValue,
} from "../core/frontmatterPresets";
import {
	PFPDF_DIR_OPTIONS,
	PFPDF_PAGE_SIZE_OPTIONS,
	PFPDF_TEMPLATE_OPTIONS,
} from "./frontmatterCompletionData";

export interface PfpdfFrontMatterModalOptions {
	onSaved?: () => void;
	canSave?: () => Promise<boolean>;
}

interface FrontMatterDraft {
	title: string;
	author: string;
	date: string;
	series: string;
	templatePreset: string;
	pageSizePreset: string;
	pageSizeCustom: string;
	lang: string;
	dir: string;
	toc: "unset" | "true" | "false";
	confidential: "unset" | "true" | "false";
	logo: string;
	bibliography: string;
}

const CUSTOM_OPTION = "__custom__";

function stringOrEmpty(value: unknown): string {
	if (typeof value === "string") return value;
	if (typeof value === "number") return String(value);
	if (value instanceof Date && !Number.isNaN(value.getTime())) {
		return value.toISOString().slice(0, 10);
	}
	return "";
}

function draftFromFrontMatter(
	data: Record<string, unknown> | undefined,
): FrontMatterDraft {
	const raw = data ?? {};

	const rawTemplate = typeof raw.template === "string" ? raw.template.trim() : "";

	const rawPageSize =
		typeof raw.page_size === "string" ? raw.page_size.trim() : "";
	const isPresetPageSize = isPageSizePreset(rawPageSize);

	let logo = "";
	if (raw.logo === false) {
		logo = "false";
	} else if (typeof raw.logo === "string") {
		logo = raw.logo;
	}

	let bibliography = "";
	if (typeof raw.bibliography === "string") {
		bibliography = raw.bibliography;
	} else if (Array.isArray(raw.bibliography)) {
		bibliography = raw.bibliography
			.filter((item): item is string => typeof item === "string")
			.join(", ");
	}

	const toc: FrontMatterDraft["toc"] =
		typeof raw.toc === "boolean" ? (raw.toc ? "true" : "false") : "unset";
	const confidential: FrontMatterDraft["confidential"] =
		typeof raw.confidential === "boolean"
			? raw.confidential
				? "true"
				: "false"
			: "unset";

	return {
		title: stringOrEmpty(raw.title),
		author: stringOrEmpty(raw.author),
		date: stringOrEmpty(raw.date),
		series: stringOrEmpty(raw.series),
		templatePreset: rawTemplate,
		pageSizePreset: rawPageSize
			? isPresetPageSize
				? rawPageSize
				: CUSTOM_OPTION
			: "",
		pageSizeCustom: rawPageSize && !isPresetPageSize ? rawPageSize : "",
		lang: stringOrEmpty(raw.lang),
		dir: isPfpdfDirection(raw.dir) ? raw.dir : "",
		toc,
		confidential,
		logo,
		bibliography,
	};
}

export class PfpdfFrontMatterModal extends Modal {
	private readonly file: TFile;
	private readonly options?: PfpdfFrontMatterModalOptions;
	private draft: FrontMatterDraft = draftFromFrontMatter(undefined);
	private templateEdited = false;

	constructor(
		app: App,
		file: TFile,
		options?: PfpdfFrontMatterModalOptions,
	) {
		super(app);
		this.file = file;
		this.options = options;
	}

	public override async onOpen(): Promise<void> {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("pfpdf-frontmatter-modal");

		let initialData: Record<string, unknown> | undefined =
			this.app.metadataCache.getFileCache(this.file)?.frontmatter;
		if (!initialData) {
			try {
				const rawText = await this.app.vault.read(this.file);
				const parsed = parseFrontMatter(rawText);
				initialData = parsed.data;
			} catch {
				initialData = {};
			}
		}

		this.draft = draftFromFrontMatter(initialData);
		this.templateEdited = false;
		this.renderForm();
	}

	public override onClose(): void {
		this.contentEl.empty();
	}

	private renderForm(): void {
		const { contentEl } = this;
		contentEl.empty();

		contentEl.createEl("h2", { text: t("Edit pfpdf Front Matter", "pfpdf のフロントマターを編集") });
		contentEl.createEl("p", {
			cls: "setting-item-description",
			text: t("Editing {file}. Existing Obsidian properties (tags, aliases, etc.) are preserved.", "{file} を編集しています。タグやエイリアスなど、既存の Obsidian プロパティはそのまま残ります。", { file: this.file.path }),
		});

		new Setting(contentEl)
			.setName(t("Title", "タイトル"))
			.setDesc(t("Cover page title (supports <br> line breaks)", "表紙のタイトル。<br> で改行できます。"))
			.addText((text) =>
				text
					.setPlaceholder(t("Document Title", "文書のタイトル"))
					.setValue(this.draft.title)
					.onChange((val) => {
						this.draft.title = val;
					}),
			);

		new Setting(contentEl)
			.setName(t("Author", "著者"))
			.setDesc(t("Document author name(s)", "文書の著者名"))
			.addText((text) =>
				text
					.setPlaceholder(t("Author Name", "著者名"))
					.setValue(this.draft.author)
					.onChange((val) => {
						this.draft.author = val;
					}),
			);

		new Setting(contentEl)
			.setName(t("Date", "日付"))
			.setDesc(t("Publication or revision date", "公開日または改訂日"))
			.addText((text) =>
				text
					.setPlaceholder("2026-01-01")
					.setValue(this.draft.date)
					.onChange((val) => {
						this.draft.date = val;
					}),
			);

		new Setting(contentEl)
			.setName(t("Series", "シリーズ"))
			.setDesc(t("Report or document series label", "報告書や文書のシリーズ名"))
			.addText((text) =>
				text
					.setPlaceholder(t("Technical Report", "技術報告書"))
					.setValue(this.draft.series)
					.onChange((val) => {
						this.draft.series = val;
					}),
			);

		new Setting(contentEl)
			.setName(t("Template", "テンプレート"))
			.setDesc(t("Select a bundled preset for this document. Choose a local template directory from the preview header.", "この文書に使う付属のテンプレートを選びます。ローカルのテンプレートフォルダーはプレビュー上部で選べます。"))
			.addDropdown((dd) => {
				dd.addOption("", t("(Not set)", "未設定"));
				for (const preset of PFPDF_TEMPLATE_OPTIONS) {
					dd.addOption(preset, preset);
				}
				const existing = this.draft.templatePreset;
				if (existing && !isValidTemplateValue(existing)) {
					dd.addOption(existing, t("Unsupported value: {value}", "未対応の値（{value}）", { value: existing }));
					dd.selectEl.options[dd.selectEl.options.length - 1].disabled = true;
				}
				dd.setValue(this.draft.templatePreset);
				dd.onChange((val) => {
					this.draft.templatePreset = val;
					this.templateEdited = true;
				});
			});

		const customPageSizeSetting = new Setting(contentEl)
			.setName(t("Custom page dimensions", "用紙の寸法"))
			.setDesc(t('Explicit CSS page dimensions (e.g. "210mm 297mm")', "用紙の幅と高さを CSS の単位で指定します（例 210mm 297mm）。"))
			.addText((text) =>
				text
					.setPlaceholder("210mm 297mm")
					.setValue(this.draft.pageSizeCustom)
					.onChange((val) => {
						this.draft.pageSizeCustom = val;
					}),
			);

		const updateCustomPageSizeVisibility = () => {
			customPageSizeSetting.settingEl.style.display =
				this.draft.pageSizePreset === CUSTOM_OPTION ? "" : "none";
		};

		const pageSizeSetting = new Setting(contentEl)
			.setName(t("Page size", "用紙サイズ"))
			.setDesc(t("pfpdf page size preset or custom CSS dimensions", "pfpdf のプリセットを選ぶか、CSS の単位で寸法を指定します。"))
			.addDropdown((dd) => {
				dd.addOption("", t("(Not set / {size})", "未設定（{size}）", { size: DEFAULT_PFPDF_PAGE_SIZE }));
				for (const size of PFPDF_PAGE_SIZE_OPTIONS) {
					dd.addOption(size, size);
				}
				dd.addOption(CUSTOM_OPTION, t("Custom CSS dimensions...", "寸法を指定…"));
				dd.setValue(this.draft.pageSizePreset);
				dd.onChange((val) => {
					this.draft.pageSizePreset = val;
					updateCustomPageSizeVisibility();
				});
			});
		contentEl.insertBefore(
			pageSizeSetting.settingEl,
			customPageSizeSetting.settingEl,
		);
		updateCustomPageSizeVisibility();

		new Setting(contentEl)
			.setName(t("Language (lang)", "文書の言語（lang）"))
			.setDesc(t("BCP 47 language tag (default: ja)", "BCP 47 の言語タグ。既定値は ja です。"))
			.addText((text) =>
				text
					.setPlaceholder("ja")
					.setValue(this.draft.lang)
					.onChange((val) => {
						this.draft.lang = val;
					}),
			);

		new Setting(contentEl)
			.setName(t("Text direction (dir)", "書字方向（dir）"))
			.setDesc(t("Document text direction", "文書の文字を並べる方向"))
			.addDropdown((dd) => {
				dd.addOption("", t("(Not set / {dir})", "未設定（{dir}）", { dir: DEFAULT_PFPDF_DIRECTION }));
				for (const dir of PFPDF_DIR_OPTIONS) {
					dd.addOption(dir, dir);
				}
				dd.setValue(this.draft.dir);
				dd.onChange((val) => {
					this.draft.dir = val;
				});
			});

		new Setting(contentEl)
			.setName(t("Table of contents (toc)", "目次（toc）"))
			.setDesc(t("Generate automatic TOC (pfpdf default: true)", "目次を自動生成します。pfpdf の既定値は true です。"))
			.addDropdown((dd) => {
				dd.addOption("unset", t("(Not set / true)", "未設定（true）"));
				dd.addOption("true", "true");
				dd.addOption("false", "false");
				dd.setValue(this.draft.toc);
				dd.onChange((val) => {
					this.draft.toc = val as FrontMatterDraft["toc"];
				});
			});

		new Setting(contentEl)
			.setName(t("Confidential", "機密表示"))
			.setDesc(t("Display confidential badge/watermark (pfpdf default: false)", "機密文書を示すバッジや透かしを表示します。pfpdf の既定値は false です。"))
			.addDropdown((dd) => {
				dd.addOption("unset", t("(Not set / false)", "未設定（false）"));
				dd.addOption("true", "true");
				dd.addOption("false", "false");
				dd.setValue(this.draft.confidential);
				dd.onChange((val) => {
					this.draft.confidential = val as FrontMatterDraft["confidential"];
				});
			});

		new Setting(contentEl)
			.setName(t("Logo", "ロゴ"))
			.setDesc(t('Path to cover logo image, or "false" to hide default logo', "表紙に使うロゴ画像のパス。既定のロゴを隠すには false を指定します。"))
			.addText((text) =>
				text
					.setPlaceholder(t("./logo.png or false", "./logo.png または false"))
					.setValue(this.draft.logo)
					.onChange((val) => {
						this.draft.logo = val;
					}),
			);

		new Setting(contentEl)
			.setName(t("Bibliography", "参考文献"))
			.setDesc(t("BibTeX .bib file path (separate multiple paths with commas)", "BibTeX の .bib ファイルのパス。複数ある場合はコンマで区切ります。"))
			.addText((text) =>
				text
					.setPlaceholder("./refs.bib")
					.setValue(this.draft.bibliography)
					.onChange((val) => {
						this.draft.bibliography = val;
					}),
			);

		const footerSetting = new Setting(contentEl);
		footerSetting
			.addButton((btn) =>
				btn.setButtonText(t("Cancel", "キャンセル")).onClick(() => {
					this.close();
				}),
			)
			.addButton((btn) =>
				btn
					.setButtonText(t("Save", "保存"))
					.setCta()
					.onClick(() => {
						void this.saveFrontMatter();
					}),
			);
	}

	private async saveFrontMatter(): Promise<void> {
		try {
			if (this.options?.canSave && !await this.options.canSave()) return;
			await this.app.fileManager.processFrontMatter(
				this.file,
				(frontmatter: Record<string, unknown>) => {
					const setOrDeleteString = (key: string, value: string) => {
						const trimmed = value.trim();
						if (trimmed.length > 0) {
							frontmatter[key] = trimmed;
						} else {
							delete frontmatter[key];
						}
					};

					setOrDeleteString("title", this.draft.title);
					setOrDeleteString("author", this.draft.author);
					setOrDeleteString("date", this.draft.date);
					setOrDeleteString("series", this.draft.series);

					if (this.templateEdited) setOrDeleteString("template", this.draft.templatePreset);

					const effectivePageSize =
						this.draft.pageSizePreset === CUSTOM_OPTION
							? this.draft.pageSizeCustom
							: this.draft.pageSizePreset;
					setOrDeleteString("page_size", effectivePageSize);

					setOrDeleteString("lang", this.draft.lang);
					setOrDeleteString("dir", this.draft.dir);

					if (this.draft.toc === "unset") {
						delete frontmatter.toc;
					} else {
						frontmatter.toc = this.draft.toc === "true";
					}

					if (this.draft.confidential === "unset") {
						delete frontmatter.confidential;
					} else {
						frontmatter.confidential = this.draft.confidential === "true";
					}

					const trimmedLogo = this.draft.logo.trim();
					if (trimmedLogo.length === 0) {
						delete frontmatter.logo;
					} else if (trimmedLogo.toLowerCase() === "false") {
						frontmatter.logo = false;
					} else {
						frontmatter.logo = trimmedLogo;
					}

					const bibList = this.draft.bibliography
						.split(",")
						.map((p) => p.trim())
						.filter((p) => p.length > 0);
					if (bibList.length === 0) {
						delete frontmatter.bibliography;
					} else if (bibList.length === 1) {
						frontmatter.bibliography = bibList[0];
					} else {
						frontmatter.bibliography = bibList;
					}
				},
			);

			new Notice(t("Updated pfpdf front matter.", "pfpdf のフロントマターを更新しました。"));
			this.options?.onSaved?.();
			this.close();
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			new Notice(t("Failed to update front matter: {message}", "フロントマターを更新できませんでした。{message}", { message: msg }));
		}
	}
}
