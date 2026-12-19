import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { type App, FileSystemAdapter, MarkdownView, Modal, Notice, Setting, type TFile } from "obsidian";
import type { ParsedFrontMatter } from "./core/frontmatter";
import {
	getParentFolder,
	normalizeVaultPath,
	resolveProjectScope,
	templateArgument,
	type DocumentTarget,
} from "./core/projectScope";
import { getDocumentTemplate, type PfpdfdianSettings } from "./core/settings";
import type { BuildScope, PdfOutputMode } from "./core/types";
import { t } from "./i18n";
import { preparePfpdfBuildInput } from "./pdf/buildInputStaging";
import { resolvePdfOutputPath } from "./pdf/pdfOutputPath";
import { validatePdfBrowserSettings } from "./pdf/pfpdfArgs";
import { failedPfpdfResult, type PfpdfBuildResult } from "./pdf/pfpdfResult";
import type { PfpdfAvailability } from "./pfpdfAvailability";
import { type PfpdfRunCallbacks, PfpdfRunner } from "./pdf/pfpdfRunner";
import { readBuildSources } from "./pdf/vaultFiles";
import { measurePdfTemplate } from "./preview/measurePdfTemplate";
import { readPreviewTemplate, resolveTemplateArg, selectPreviewTemplate } from "./preview/templateSource";

interface PdfBuildHost {
	readonly app: App;
	readonly settings: PfpdfdianSettings;
	readonly pfpdf: PfpdfAvailability;
	saveSettings(): Promise<void>;
}

export interface PdfBuildOptions {
	targetFile?: TFile;
	exportPermanent?: boolean;
	launchSignal?: AbortSignal;
	callbacks?: PfpdfRunCallbacks;
}

export class PdfBuildController {
	private readonly pdfRunner = new PfpdfRunner();
	private readonly sessionTempPdfs = new Set<string>();
	private pdfRendererNotice: Modal | null = null;

	constructor(
		private readonly host: PdfBuildHost,
		private readonly resolveTargetFile: () => TFile | null,
	) {}

	public suspend(): void {
		this.pdfRendererNotice?.close();
		this.pdfRunner.cancel();
	}

	public dispose(): void {
		this.suspend();
		for (const tempPdfPath of this.sessionTempPdfs) {
			try {
				if (fs.existsSync(tempPdfPath)) {
					fs.unlinkSync(tempPdfPath);
				}
			} catch {
				// Best-effort cleanup of session temporary PDFs
			}
		}
		this.sessionTempPdfs.clear();
	}

	public getVaultBasePath(): string | null {
		const adapter = this.host.app.vault.adapter;
		if (adapter instanceof FileSystemAdapter) {
			return adapter.getBasePath();
		}
		return null;
	}

	public getTemplateArgument(target: DocumentTarget, vaultRoot: string, cwd: string): string | undefined {
		const saved = getDocumentTemplate(this.host.settings, target);
		if (saved) return templateArgument(saved, vaultRoot);
		const fallback = this.host.settings.customTemplatePath.trim();
		return fallback ? resolveTemplateArg(fallback, vaultRoot, cwd) : undefined;
	}

	public isPdfBuilding(): boolean {
		return this.pdfRunner.isRunning("build");
	}

	public cancelPdfBuild(): boolean {
		return this.pdfRunner.cancel();
	}

	public async runDoctorDiagnostics(): Promise<PfpdfBuildResult> {
		if (!await this.host.pfpdf.check()) {
			return failedPfpdfResult({ command: this.host.settings.pfpdfCommand, args: [], classification: this.host.pfpdf.reason });
		}
		const cwd = this.getVaultBasePath() ?? process.cwd();
		return this.pdfRunner.runDoctor(this.host.settings.pfpdfCommand, cwd, undefined, this.host.settings);
	}

	public async buildPdfOnDemand(options?: PdfBuildOptions): Promise<PfpdfBuildResult | null> {
		const signal = options?.launchSignal;
		const available = await this.host.pfpdf.check();
		if (signal?.aborted) return null;
		if (!available) {
			new Notice(this.host.pfpdf.reason);
			return null;
		}
		const installation = this.host.pfpdf.installation;
		if (!installation) return null;
		const isCurrent = () => !signal?.aborted && this.host.pfpdf.installation === installation;
		const targetFile = options?.targetFile ?? this.resolveTargetFile();
		if (!targetFile) {
			new Notice(t("Open a Markdown note before running pfpdf.", "pfpdf を実行する前に Markdown ノートを開いてください。"));
			return null;
		}

		const vaultBasePath = this.getVaultBasePath();
		if (!vaultBasePath) {
			new Notice(t("pfpdf requires a local desktop Vault filesystem.", "pfpdf を使うには、デスクトップ版でローカルの保管庫を開いてください。"));
			return null;
		}

		const { pfpdfCommand, browserPath, extraArgs } = this.host.settings;
		try {
			validatePdfBrowserSettings(pfpdfCommand, browserPath, extraArgs);
		} catch (err) {
			new Notice(err instanceof Error ? err.message : String(err));
			return null;
		}

		const scopeRes = resolveProjectScope(
			targetFile.path,
			this.host.settings.defaultBuildScope,
			this.host.settings.folderScopes,
		);
		if (scopeRes.rootFallback) {
			new Notice(
				t("Folder scope is disabled at the Vault root; building single file instead.", "保管庫の直下では現在のノートだけをビルドします。"),
			);
		}

		const normFilePath = normalizeVaultPath(targetFile.path);
		const inputPath =
			scopeRes.scope === "folder" && scopeRes.folderPath
				? path.join(vaultBasePath, ...scopeRes.folderPath.split("/"))
				: path.join(vaultBasePath, ...normFilePath.split("/"));

		const cwd =
			scopeRes.scope === "folder" && scopeRes.folderPath
				? inputPath
				: path.dirname(inputPath);

		const mode: PdfOutputMode = options?.exportPermanent
			? this.host.settings.pdfOutputMode === "custom" &&
				this.host.settings.customOutputDir.trim().length > 0
				? "custom"
				: "alongside"
			: this.host.settings.pdfOutputMode;

		const rawCustomDir = this.host.settings.customOutputDir.trim();
		const customOutputDir = rawCustomDir
			? path.isAbsolute(rawCustomDir)
				? rawCustomDir
				: path.resolve(vaultBasePath, rawCustomDir)
			: undefined;

		const outputPath = resolvePdfOutputPath({
			inputPath,
			scope: scopeRes.scope,
			mode,
			customOutputDir,
			tempDir: os.tmpdir(),
		});

		const target = { scope: scopeRes.scope, path: scopeRes.scope === "folder" ? scopeRes.folderPath : normFilePath };
		const resolvedTemplate = this.getTemplateArgument(target, vaultBasePath, cwd);
		if (!this.host.settings.hasSeenPdfRendererNotice) {
			if (!await this.showPdfRendererNotice(options?.exportPermanent === true)) return null;
			this.host.settings.hasSeenPdfRendererNotice = true;
			await this.host.saveSettings();
		}
		if (!isCurrent()) return null;
		if (mode === "temp") this.sessionTempPdfs.add(outputPath);
		await this.flushUnsavedMarkdownFiles(targetFile, scopeRes.scope, scopeRes.folderPath);
		if (!isCurrent()) return null;

		const sources = await readBuildSources(this.host.app.vault, target, inputPath);
		if (!isCurrent()) return null;
		const preparedInput = await preparePfpdfBuildInput({ inputPath, scope: scopeRes.scope, sources });

		try {
			if (!isCurrent()) return null;
			const request = {
				command: pfpdfCommand,
				showProgress: !options?.exportPermanent,
				browserPath,
				inputPath: preparedInput.effectiveInputPath,
				outputPath,
				scope: scopeRes.scope,
				cwd,
				template: resolvedTemplate,
				hostFonts: this.host.settings.enableHostFonts,
				extraArgs,
			};
			// Capture the actual build inputs before starting the renderer. The editor
			// may switch notes or templates while Chromium is producing this PDF.
			const templateSnapshot = await this.readBuildTemplate(request, vaultBasePath, installation.directory, preparedInput.frontMatter);
			if (!isCurrent()) return null;
			const result = await this.pdfRunner.build(request, options?.callbacks, signal);
			if (result.success && templateSnapshot) {
				result.contentLayout = await measurePdfTemplate(document, templateSnapshot.source, templateSnapshot.selection);
			}
			return result;
		} finally {
			await preparedInput.cleanup();
		}
	}

	private showPdfRendererNotice(exportPermanent: boolean): Promise<boolean> {
		if (this.pdfRendererNotice) return Promise.resolve(false);
		const modal = new Modal(this.host.app);
		this.pdfRendererNotice = modal;
		modal.setTitle(t("Before your first PDF", "初めて PDF を作成する前に"));
		modal.contentEl.createEl("p", {
			text: t("The installed pfpdf CLI and browser run with your operating-system permissions. Documents and templates can execute scripts, read local files, and contact remote services during a build. Build only documents and templates you trust.", "インストール済みの pfpdf CLI とブラウザーは利用者と同じ OS 権限で動作します。ビルド中、文書やテンプレートはスクリプトを実行し、ローカルファイルを読み取り、外部のサービスと通信できます。信頼できる文書とテンプレートだけをビルドしてください。"),
		});
		return new Promise((resolve) => {
			let proceed = false;
			modal.onClose = () => {
				this.pdfRendererNotice = null;
				resolve(proceed);
			};
			new Setting(modal.contentEl)
				.addButton(button => button.setButtonText(t("Cancel", "キャンセル")).onClick(() => modal.close()))
				.addButton(button => button.setButtonText(exportPermanent ? t("Export PDF", "PDF をエクスポート") : t("Build PDF", "PDF をビルド"))
					.setCta().onClick(() => {
						proceed = true;
						modal.close();
					}));
			modal.open();
		});
	}

	private async flushUnsavedMarkdownFiles(
		targetFile: TFile,
		scope: BuildScope,
		folderPath: string,
	): Promise<void> {
		const targetNorm = normalizeVaultPath(targetFile.path);
		const savePromises: Promise<void>[] = [];

		for (const leaf of this.host.app.workspace.getLeavesOfType("markdown")) {
			if (!(leaf.view instanceof MarkdownView) || !leaf.view.file) {
				continue;
			}
			const leafPath = normalizeVaultPath(leaf.view.file.path);
			const shouldFlush =
				scope === "folder" && folderPath
					? getParentFolder(leafPath) === folderPath
					: leafPath === targetNorm;
			if (shouldFlush) {
				savePromises.push(leaf.view.save());
			}
		}

		await Promise.all(savePromises);
	}

	private async readBuildTemplate(request: {
		command: string; cwd: string; template?: string; extraArgs: string;
	}, vaultRoot: string, directory: string, frontMatter: ParsedFrontMatter | undefined) {
		if (!frontMatter) return;
		try {
			const selection = selectPreviewTemplate(request.command, request.cwd, frontMatter, request.template, request.extraArgs, vaultRoot);
			const { source } = await readPreviewTemplate(selection, directory);
			return source ? { source, selection } : undefined;
		} catch {
			return undefined;
		}
	}
}
