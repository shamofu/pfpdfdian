import { Component, setIcon } from "obsidian";
import { PFPDF_TEMPLATE_PRESETS } from "../core/frontmatter";
import type { SavedTemplate } from "../core/projectScope";
import { parsePreviewZoomPercent, stepPreviewZoom, type PreviewPageState, type PreviewZoom } from "../core/previewZoom";
import type { BuildScope } from "../core/types";
import type { BottomDrawerTab } from "./bottomDrawer";
import { t } from "../i18n";
import type { PreviewMode } from "./PfpdfPreviewView";

interface ControlActions {
	setMode(mode: PreviewMode): void;
	setZoom(zoom: PreviewZoom): void;
	jumpToPage(page: number): void;
	build(): void;
	setScope(scope: BuildScope): void;
	setTemplate(template: SavedTemplate | null): void;
	chooseLocalTemplate(): void;
	togglePin(): void;
	setScripts(enabled: boolean): void;
	toggleSync(): void;
	rerun(): void;
	editFrontMatter(): void;
	openDrawer(tab: BottomDrawerTab): void;
	toggleBuildLog(): void;
}

interface ControlSettings {
	mode: PreviewMode;
	scope: BuildScope;
	target: string;
	hasFile: boolean;
	pinned: boolean;
	scripts: boolean;
	sync: boolean;
	template: SavedTemplate | null;
	effectiveTemplate: string;
	canSetFolder: boolean;
}

function button(parent: HTMLElement, label: string, action?: () => void, icon?: string): HTMLButtonElement {
	const el = parent.createEl("button", {
		cls: "pfpdfdian-toolbar-btn",
		attr: { type: "button", "aria-label": label, title: label },
	});
	if (icon) setIcon(el, icon);
	else el.textContent = label;
	if (action) el.addEventListener("click", action);
	return el;
}

function selectControl(parent: HTMLElement, label: string, values: readonly [string, string][]): HTMLSelectElement {
	const row = parent.createEl("label", { cls: "pfpdfdian-option-row" });
	row.createSpan({ text: label });
	const select = row.createEl("select", { attr: { "aria-label": label } });
	for (const [value, text] of values) select.createEl("option", { text, value });
	return select;
}

function checkbox(parent: HTMLElement, label: string, toggle: (checked: boolean) => void): HTMLInputElement {
	const row = parent.createEl("label", { cls: "pfpdfdian-option-row" });
	row.createSpan({ text: label });
	const input = row.createEl("input", { type: "checkbox" });
	input.addEventListener("change", () => toggle(input.checked));
	return input;
}

/** One footer shared by both viewers; panel state belongs to this preview leaf. */
export class PreviewControls extends Component {
	private readonly bar: HTMLElement;
	private readonly live: HTMLButtonElement;
	private readonly pdf: HTMLButtonElement;
	private readonly build: HTMLButtonElement;
	private readonly log: HTMLButtonElement;
	private readonly zoomTrigger: HTMLButtonElement;
	private readonly more: HTMLButtonElement;
	private readonly target: HTMLSpanElement;
	private readonly scopeAction: HTMLButtonElement;
	private readonly template: HTMLSelectElement;
	private selectedScope: BuildScope = "file";
	private selectedTemplate = "";
	private readonly pin: HTMLInputElement;
	private readonly scripts: HTMLInputElement;
	private readonly sync: HTMLInputElement;
	private readonly zoomInput: HTMLInputElement;
	private readonly zoomOut: HTMLButtonElement;
	private readonly zoomIn: HTMLButtonElement;
	private readonly fit: HTMLButtonElement;
	private readonly fitContent: HTMLButtonElement;
	private readonly fitNote: HTMLParagraphElement;
	private readonly pageInput: HTMLInputElement;
	private readonly total: HTMLSpanElement;
	private readonly previous: HTMLButtonElement;
	private readonly next: HTMLButtonElement;
	private readonly issue: HTMLButtonElement;
	private readonly issueCount: HTMLSpanElement;
	private readonly consoleCommand: HTMLButtonElement;
	private readonly consoleErrorCount: HTMLSpanElement;
	private readonly edit: HTMLButtonElement;
	private problems = 0;
	private consoleErrors = 0;
	private openPanel: { el: HTMLElement; trigger: HTMLButtonElement } | null = null;
	private editingNumber: HTMLInputElement | null = null;
	private zoom: PreviewZoom = "fit-width";
	private page: PreviewPageState = { currentPage: 0, pageCount: 0, effectiveScale: 1 };

	constructor(parent: HTMLElement, actions: ControlActions, drawerId: string) {
		super();
		const header = parent.createDiv({ cls: "pfpdfdian-document-header" });
		parent.prepend(header);
		this.target = header.createSpan({ cls: "pfpdfdian-status-target" });
		this.scopeAction = button(header, t("Create folder document", "フォルダーを一つの文書にまとめる"),
			() => actions.setScope(this.selectedScope === "file" ? "folder" : "file"), "folder-plus");
		this.template = selectControl(header, t("Template", "テンプレート"), [
			["", t("Auto", "自動")], ...PFPDF_TEMPLATE_PRESETS.map((v): [string, string] => [v, v]),
			["choose-local", t("Choose local folder…", "ローカルフォルダーを選択…")],
		]);
		this.template.onchange = () => {
			const value = this.template.value;
			if (value === "choose-local") {
				this.template.value = this.selectedTemplate;
				actions.chooseLocalTemplate();
			} else if (!value) actions.setTemplate(null);
			else {
				const name = PFPDF_TEMPLATE_PRESETS.find(preset => preset === value);
				if (name) actions.setTemplate({ kind: "preset", name });
			}
		};
		this.bar = parent.createDiv({ cls: "pfpdfdian-toolbar", attr: { role: "group", "aria-label": t("Preview controls", "プレビューの操作") } });
		const modes = this.bar.createDiv({ cls: "pfpdfdian-mode-switch" });
		this.live = button(modes, t("Live", "ライブ"), () => actions.setMode("live"));
		this.pdf = button(modes, "PDF", () => actions.setMode("pdf"));
		this.issue = button(this.bar, t("Problems", "問題"), () => actions.openDrawer(this.problems ? "problems" : "console"), "triangle-alert");
		this.issueCount = this.issue.createSpan();
		this.issue.classList.add("pfpdfdian-issue-link");
		this.issue.hidden = true;

		const tools = this.bar.createDiv({ cls: "pfpdfdian-footer-actions" });
		this.zoomTrigger = button(tools, t("Zoom and pages", "倍率とページ"));
		this.zoomTrigger.classList.add("pfpdfdian-zoom-trigger");
		this.build = button(tools, t("Build PDF", "PDF をビルド"), () => actions.build());
		this.log = button(tools, t("Toggle build log", "ビルドログを開閉"), () => actions.toggleBuildLog(), "terminal");
		this.log.setAttribute("aria-controls", drawerId);
		this.more = button(tools, t("Preview options", "プレビューのオプション"), undefined, "ellipsis");
		const zoomPanel = this.panel(this.zoomTrigger, t("Zoom and pages", "倍率とページ"));
		const zoomRow = zoomPanel.createDiv({ cls: "pfpdfdian-control-row" });
		zoomRow.createSpan({ text: t("Zoom", "倍率") });
		this.zoomOut = button(zoomRow, t("Zoom out", "縮小"), () => actions.setZoom(stepPreviewZoom(this.scale(), -1)), "minus");
		this.zoomInput = zoomRow.createEl("input", {
			type: "number", attr: { "aria-label": t("Zoom percent", "表示倍率（%）"), min: "10", max: "200", step: "any" },
		});
		zoomRow.createSpan({ text: "%", attr: { "aria-hidden": "true" } });
		this.zoomIn = button(zoomRow, t("Zoom in", "拡大"), () => actions.setZoom(stepPreviewZoom(this.scale(), 1)), "plus");
		this.bindNumber(this.zoomInput, () => {
			const scale = parsePreviewZoomPercent(this.zoomInput.value);
			if (scale !== null && this.zoom !== scale) actions.setZoom(scale);
			this.zoomInput.value = this.percent();
		});
		this.fit = button(zoomPanel, t("Fit width", "ページ幅に合わせる"), () => actions.setZoom("fit-width"));
		this.fitContent = button(zoomPanel, t("Fit content width", "本文の幅に合わせる"), () => actions.setZoom("fit-content"));
		this.fitNote = zoomPanel.createEl("p", { cls: "pfpdfdian-fit-note", attr: { role: "status" } });
		this.fitNote.id = zoomPanel.id + "-fit-note";
		this.fitNote.hidden = true;
		const pageRow = zoomPanel.createDiv({ cls: "pfpdfdian-control-row" });
		pageRow.createSpan({ text: t("Page", "ページ") });
		this.previous = button(pageRow, t("Previous page", "前のページ"), () => actions.jumpToPage(this.page.currentPage - 1), "chevron-left");
		this.pageInput = pageRow.createEl("input", { type: "number", attr: { "aria-label": t("Page number", "ページ番号"), min: "1", step: "1" } });
		this.total = pageRow.createSpan({ cls: "pfpdfdian-page-total" });
		this.next = button(pageRow, t("Next page", "次のページ"), () => actions.jumpToPage(this.page.currentPage + 1), "chevron-right");
		this.bindNumber(this.pageInput, () => {
			const value = this.pageInput.valueAsNumber;
			if (Number.isInteger(value) && this.page.pageCount > 0) {
				const target = Math.max(1, Math.min(this.page.pageCount, value));
				if (target !== this.page.currentPage) actions.jumpToPage(target);
				this.pageInput.value = String(target);
			} else this.pageInput.value = String(this.page.currentPage);
		});

		const options = this.panel(this.more, t("Preview options", "プレビューのオプション"));
		this.pin = checkbox(options, t("Pin preview", "プレビューを固定"), () => actions.togglePin());
		this.sync = checkbox(options, t("Sync scrolling", "スクロールを同期"), () => actions.toggleSync());
		this.scripts = checkbox(options, t("Run scripts", "スクリプトを実行"), enabled => actions.setScripts(enabled));
		const commands = options.createDiv({ cls: "pfpdfdian-option-commands" });
		const command = (label: string, action: () => void) => button(commands, label, () => {
			this.dismiss(true);
			action();
		});
		command(t("Re-run scripts", "スクリプトを再実行"), () => actions.rerun());
		this.edit = command(t("Edit front matter", "フロントマターを編集"), () => actions.editFrontMatter());
		this.consoleCommand = command(t("Console", "コンソール"), () => actions.openDrawer("console"));
		this.consoleErrorCount = this.consoleCommand.createSpan();
		command(t("Problems", "問題"), () => actions.openDrawer("problems"));
		command(t("Build Log", "ビルドログ"), () => actions.openDrawer("build-log"));

		const doc = parent.ownerDocument;
		const win = doc.defaultView!;
		const dismissOutside = (event: Event) => {
			const open = this.openPanel;
			const path = event.composedPath();
			if (open && !path.includes(open.el) && !path.includes(open.trigger)) this.dismiss(false);
		};
		this.registerDomEvent(doc, "pointerdown", dismissOutside, true);
		this.registerDomEvent(doc, "focusin", dismissOutside);
		// Clicking into the sandboxed preview iframe moves focus out of the host document.
		this.registerDomEvent(win, "blur", () => this.dismiss(false));
		this.registerDomEvent(doc, "keydown", event => {
			if (event.key === "Escape" && this.openPanel) {
				event.preventDefault();
				event.stopPropagation();
				this.editingNumber = null;
				this.setPageState(this.zoom, this.page);
				this.dismiss(true);
			}
		}, true);
		const observer = new win.ResizeObserver(() => this.positionPanel());
		observer.observe(parent);
		this.register(() => observer.disconnect());
	}

	private bindNumber(input: HTMLInputElement, commit: () => void): void {
		input.addEventListener("input", () => { this.editingNumber = input; });
		const finish = () => {
			if (this.editingNumber !== input) return;
			this.editingNumber = null;
			commit();
		};
		input.addEventListener("change", finish);
		input.addEventListener("blur", finish);
		input.addEventListener("keydown", event => {
			if (event.key === "Enter" && !event.isComposing) {
				event.preventDefault();
				finish();
				input.select();
			}
		});
	}

	private panel(trigger: HTMLButtonElement, title: string): HTMLElement {
		const el = this.bar.createDiv({ cls: "pfpdfdian-control-panel", attr: { role: "dialog", "aria-label": title } });
		el.id = `pfpdfdian-controls-${crypto.randomUUID()}`;
		trigger.setAttribute("aria-controls", el.id);
		trigger.setAttribute("aria-haspopup", "dialog");
		trigger.setAttribute("aria-expanded", "false");
		if (typeof el.showPopover === "function") el.popover = "manual";
		el.hidden = true;
		trigger.addEventListener("click", () => {
			const same = this.openPanel?.el === el;
			this.dismiss(false);
			if (same) return;
			this.openPanel = { el, trigger };
			this.positionPanel();
			el.hidden = false;
			if (el.popover) el.showPopover();
			trigger.setAttribute("aria-expanded", "true");
			el.querySelector<HTMLElement>("input:not(:disabled),select:not(:disabled),button:not(:disabled)")?.focus({ preventScroll: true });
		});
		return el;
	}

	private positionPanel(): void {
		if (!this.openPanel) return;
		const { el, trigger } = this.openPanel;
		const bounds = this.bar.getBoundingClientRect();
		const width = Math.min(250, Math.max(1, bounds.width - 8));
		const left = Math.max(bounds.left + 4, Math.min(trigger.getBoundingClientRect().right - width, bounds.right - width - 4));
		const rootTop = this.bar.parentElement!.getBoundingClientRect().top;
		el.style.width = `${width}px`;
		el.style.left = `${left}px`;
		el.style.bottom = `${this.bar.ownerDocument.defaultView!.innerHeight - bounds.top + 4}px`;
		el.style.maxHeight = `${Math.max(1, bounds.top - rootTop - 8)}px`;
	}

	private dismiss(restore: boolean): void {
		if (!this.openPanel) return;
		const { el, trigger } = this.openPanel;
		this.openPanel = null;
		if (el.popover) el.hidePopover();
		el.hidden = true;
		trigger.setAttribute("aria-expanded", "false");
		if (restore) trigger.focus({ preventScroll: true });
	}

	private scale(): number {
		return typeof this.zoom === "number" ? this.zoom : this.page.effectiveScale;
	}

	private percent(): string {
		return String(Number((this.scale() * 100).toFixed(typeof this.zoom === "number" ? 6 : 0)));
	}

	public setPageState(zoom: PreviewZoom, page: PreviewPageState): void {
		this.zoom = zoom;
		this.page = page;
		const percent = this.percent();
		this.zoomTrigger.textContent = percent + "%";
		const fitLabel = zoom === "fit-content" ? t(", fit content width", "、本文の幅に合わせる") : zoom === "fit-width" ? t(", fit width", "、ページ幅に合わせる") : "";
		this.zoomTrigger.title = t("Zoom and pages ({percent}%{fitLabel})", "倍率とページ（{percent}%{fitLabel}）", { percent, fitLabel });
		this.zoomTrigger.setAttribute("aria-description", this.zoomTrigger.title);
		this.fit.setAttribute("aria-pressed", String(zoom === "fit-width"));
		this.fitContent.setAttribute("aria-pressed", String(zoom === "fit-content"));
		this.fitNote.hidden = zoom !== "fit-content" || !page.contentFitFallback;
		this.fitNote.textContent = page.contentFitFallback ?? "";
		if (this.fitNote.hidden) this.fitContent.removeAttribute("aria-describedby");
		else this.fitContent.setAttribute("aria-describedby", this.fitNote.id);
		this.zoomOut.disabled = this.scale() <= 0.1;
		this.zoomIn.disabled = this.scale() >= 2;
		if (this.editingNumber !== this.zoomInput) this.zoomInput.value = percent;
		if (this.editingNumber !== this.pageInput) this.pageInput.value = String(page.currentPage);
		this.pageInput.disabled = page.pageCount === 0;
		this.pageInput.max = String(page.pageCount);
		this.previous.disabled = page.currentPage <= 1;
		this.next.disabled = page.currentPage >= page.pageCount;
		this.total.textContent = "/ " + page.pageCount;
	}

	public setSettings(state: ControlSettings): void {
		this.live.setAttribute("aria-pressed", String(state.mode === "live"));
		this.pdf.setAttribute("aria-pressed", String(state.mode === "pdf"));
		const folder = state.scope === "folder";
		if (this.selectedScope !== state.scope) setIcon(this.scopeAction, folder ? "folder-minus" : "folder-plus");
		this.selectedScope = state.scope;
		const scopeLabel = folder ? t("Release folder document", "フォルダーを個別の文書に戻す") : t("Create folder document", "フォルダーを一つの文書にまとめる");
		this.scopeAction.title = scopeLabel;
		this.scopeAction.setAttribute("aria-label", scopeLabel);
		this.scopeAction.disabled = !state.canSetFolder;
		this.template.disabled = !state.target;
		this.template.options[0].text = state.effectiveTemplate ? t("Auto ({template})", "自動（{template}）", { template: state.effectiveTemplate }) : t("Auto", "自動");
		const saved = state.template;
		const custom = this.template.querySelector<HTMLOptionElement>('option[value="saved-local"]');
		if (saved && saved.kind !== "preset") {
			const option = custom ?? this.template.createEl("option", { value: "saved-local" });
			option.text = saved.path || "/";
			this.selectedTemplate = option.value;
		} else {
			custom?.remove();
			this.selectedTemplate = saved?.name ?? "";
		}
		this.template.value = this.selectedTemplate;
		this.template.title = this.template.selectedOptions[0]?.text ?? "";
		this.pin.checked = state.pinned;
		this.pin.disabled = !state.hasFile && !state.pinned;
		this.scripts.checked = state.scripts;
		this.sync.checked = state.sync;
		this.edit.disabled = !state.hasFile;
		this.target.textContent = state.target ? `${folder ? t("Folder", "フォルダー") : t("File", "ファイル")} · ${state.target}` : "";
		this.target.title = this.target.textContent;
		this.more.title = state.pinned ? t("Preview options (pinned to {target})", "プレビューのオプション（{target} に固定）", { target: state.target }) : t("Preview options", "プレビューのオプション");
	}

	public setBuilding(building: boolean): void {
		const label = building ? t("Cancel", "キャンセル") : t("Build PDF", "PDF をビルド");
		this.build.textContent = label;
		this.build.title = building ? t("Cancel PDF build", "PDF のビルドをキャンセル") : label;
		this.build.setAttribute("aria-label", label);
	}

	public setIssueCount(source: "problems" | "console", count: number): void {
		if (source === "problems") this.problems = count;
		else this.consoleErrors = count;
		const visibleCount = this.problems || this.consoleErrors;
		const label = this.problems
			? t(visibleCount === 1 ? "{count} problem" : "{count} problems", "問題 {count} 件", { count: visibleCount })
			: t(visibleCount === 1 ? "{count} console error" : "{count} console errors", "コンソールエラー {count} 件", { count: visibleCount });
		this.issue.hidden = !visibleCount;
		this.issueCount.textContent = String(visibleCount);
		this.issue.setAttribute("aria-label", label);
		this.issue.title = label;
		const errors = t(this.consoleErrors === 1 ? "{count} error" : "{count} errors", "エラー {count} 件", { count: this.consoleErrors });
		this.consoleErrorCount.textContent = this.consoleErrors ? errors : "";
		this.consoleCommand.setAttribute("aria-label", this.consoleErrors ? t("Console ({errors})", "コンソール（{errors}）", { errors }) : t("Console", "コンソール"));
	}

	public setBuildLogOpen(open: boolean): void {
		this.log.setAttribute("aria-expanded", String(open));
	}

	public focusDrawerTrigger(tab: BottomDrawerTab): void {
		(tab === "build-log" ? this.log : this.more).focus({ preventScroll: true });
	}
}
