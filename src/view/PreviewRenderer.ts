import * as path from "node:path";
import {
	MarkdownView,
	Notice,
	TFile,
	finishRenderMath,
	loadMathJax,
	loadMermaid,
	renderMath,
	type App,
} from "obsidian";
import { type BibEntry, parseBibtex } from "../core/bibtex";
import { collectDocument, comparePfpdfFilenames, type SourceFileInput } from "../core/collector";
import { mergeFolderFrontMatter, parseFrontMatter } from "../core/frontmatter";
import { fnv1aHash } from "../core/hash";
import {
	getParentFolder,
	normalizeVaultPath,
	resolveProjectScope,
	type DocumentTarget,
} from "../core/projectScope";
import { getDocumentTemplate, type PfpdfdianSettings } from "../core/settings";
import type { PfpdfAvailability } from "../pfpdfAvailability";
import type { BuildScope } from "../core/types";
import {
	type AssetReader,
	type BinaryDataUriCacheEntry,
	collectDocumentAssets,
	inlinePreviewAssets,
	resolveVaultRelativePath,
	type InlinedPreviewDocument,
} from "../preview/assetInliner";
import { compileDocumentToPreview } from "../preview/markdownCompiler";
import { createPreviewRenderCache, type PreviewRenderCache } from "../preview/previewRenderCache";
import { t } from "../i18n";
import { PreviewTemplateCache, selectPreviewTemplate } from "../preview/templateSource";
import type { PreviewDocumentSession } from "./PreviewDocumentSession";

export interface PreviewRendererHost {
	readonly settings: PfpdfdianSettings;
	readonly pfpdf: PfpdfAvailability;
	getVaultBasePath(): string | null;
	getTemplateArgument(target: DocumentTarget, vaultRoot: string, cwd: string): string | undefined;
	notifyPreviewBindingChanged(): void;
}

export interface RefreshOptions {
	immediate?: boolean;
	forceFullReload?: boolean;
	activeEditorContent?: SourceFileInput;
}

interface RenderEvents {
	templateChanged(): void;
	sourcesCollected(files: string[]): void;
	rendered(document: InlinedPreviewDocument, options?: RefreshOptions): void;
	unavailable(reason: string): void;
}

interface CachedBib {
	mtime: number;
	entries: BibEntry[];
}

export class PreviewRenderer {
	private lastRootFallbackNotifiedPath = "";
	private readonly renderCache: PreviewRenderCache = createPreviewRenderCache();
	private readonly binaryCache = new Map<string, BinaryDataUriCacheEntry>();
	private readonly bibCache = new Map<string, CachedBib>();
	private readonly templateCache: PreviewTemplateCache;
	private mathJaxReady: Promise<void> | null = null;
	private mermaidReady: Promise<unknown> | null = null;
	private mermaidSeq = 0;

	constructor(
		private readonly app: App,
		private readonly session: PreviewDocumentSession,
		private readonly plugin: PreviewRendererHost,
		private readonly events: RenderEvents,
	) {
		this.templateCache = new PreviewTemplateCache(() => this.events.templateChanged());
	}

	clear(): void {
		this.binaryCache.clear();
		this.templateCache.clear();
		this.bibCache.clear();
		this.renderCache.math.clear();
		this.renderCache.mermaid.clear();
	}

	invalidateTemplate(): void {
		this.templateCache.clear();
	}

	invalidateBibliography(name: string): void {
		this.bibCache.delete(name);
	}

	public async getCitationEntries(file: TFile, content: string): Promise<BibEntry[]> {
		const target = this.session.target;
		if (!target || !this.session.contains(file.path)) return [];

		const baseDir = getParentFolder(file.path);
		const inputs = await this.collectSourceInputs(
			file, target.scope, baseDir, { path: file.path, content }, this.session.inputs,
		);
		const chapters = inputs
			.sort((a, b) => comparePfpdfFilenames(a.path, b.path))
			.map(input => parseFrontMatter(input.content));
		const frontMatter = target.scope === "folder" ? mergeFolderFrontMatter(chapters) : chapters[0];
		return (await this.loadBibEntries(baseDir, frontMatter.fields.bibliography)).entries;
	}

	async render(file: TFile, opts?: RefreshOptions): Promise<void> {
		const gen = this.session.beginRefresh();
		try {
			const directory = await this.plugin.pfpdf.forPreview();
			if (!directory || !this.session.isCurrent(gen)) return;
			await this.renderCurrent(file, gen, directory, opts);
		} catch (error) {
			if (!this.session.isCurrent(gen)) return;
			this.session.watchedLocalAssets.clear();
			this.events.unavailable(error instanceof Error ? error.message : t("Unable to preview this document.", "この文書をプレビューできません。"));
		}
	}

	private async renderCurrent(file: TFile, gen: number, directory: string, opts?: RefreshOptions): Promise<void> {
		const settings = this.plugin.settings;
		const scopeRes = resolveProjectScope(
			file.path,
			settings.defaultBuildScope,
			settings.folderScopes,
		);

		if (
			scopeRes.rootFallback &&
			this.lastRootFallbackNotifiedPath !== file.path
		) {
			this.lastRootFallbackNotifiedPath = file.path;
			new Notice(
				t("Folder scope is disabled at the Vault root; previewing in File scope.", "保管庫の直下では現在のノートだけをプレビューします。"),
			);
		}

		const inputs = await this.collectSourceInputs(
			file,
			scopeRes.scope,
			scopeRes.folderPath,
			opts?.activeEditorContent,
		);
		if (!this.session.isCurrent(gen)) {
			return;
		}

		const collected = collectDocument(inputs, file.path, scopeRes.scope);
		if (this.session.updateSources(inputs, collected)) {
			this.plugin.notifyPreviewBindingChanged();
		}

		this.events.sourcesCollected(collected.sourceFiles);

		const { entries: bibEntries, watchedPaths: watchedBibs } =
			await this.loadBibEntries(
				collected.baseDir,
				collected.frontMatter.fields.bibliography,
			);
		if (!this.session.isCurrent(gen)) {
			return;
		}
		this.session.watchedBibFiles = watchedBibs;

		const vaultRoot = this.plugin.getVaultBasePath();
		if (!vaultRoot) throw new Error(t("Live Preview requires a local vault.", "ライブプレビューにはローカルの保管庫が必要です。"));
		const cwd = path.resolve(vaultRoot, collected.baseDir);
		const templateArg = this.session.target ? this.plugin.getTemplateArgument(this.session.target, vaultRoot, cwd) : undefined;
		const selection = selectPreviewTemplate(settings.pfpdfCommand, cwd, collected.frontMatter, templateArg, settings.extraArgs, vaultRoot);
		this.session.effectiveTemplate = this.session.target && !getDocumentTemplate(settings, this.session.target)
			? selection.template : "";
		const sourceHash = fnv1aHash(collected.sourceFiles.map(name => name + "\u0000" + this.session.inputs.get(name))
			.concat(settings.pfpdfCommand, settings.extraArgs, String(settings.enableHostFonts), selection.template, selection.invalidReason ?? "").join("\u0000"));
		const resolved = await this.templateCache.resolve(selection, directory);
		if (!this.session.isCurrent(gen)) return;
		this.session.latestSourceHash = sourceHash;
		if (!resolved.source) {
			this.session.watchedLocalAssets = collectDocumentAssets(collected);
			const assets = Array.from(this.session.watchedLocalAssets, name => {
				const stat = this.app.vault.getFileByPath(name)?.stat;
				return [name, stat?.mtime, stat?.size];
			});
			this.session.latestSourceHash += ":" + fnv1aHash(JSON.stringify([bibEntries, assets]));
			this.events.unavailable(resolved.reason);
			return;
		}
		const compiled = await compileDocumentToPreview(collected, {
			bibEntries,
			templateOverride: selection.template,
			templateSource: resolved.source,
			cover: selection.cover,
			toc: selection.toc,
			title: selection.title,
			renderMath: this.renderMathViaObsidian,
			renderMermaid: this.renderMermaidViaObsidian,
			cache: this.renderCache,
		});
		if (!this.session.isCurrent(gen)) {
			return;
		}

		const inlined = await inlinePreviewAssets(compiled, {
			baseDir: collected.baseDir,
			reader: this.createVaultAssetReader(gen),
			allowExternalResources: settings.allowExternalResourcesInLivePreview,
			binaryCache: this.binaryCache,
		});
		if (!this.session.isCurrent(gen)) {
			return;
		}

		this.session.watchedLocalAssets = new Set(inlined.watchedLocalAssets);
		this.session.latestSourceHash = [sourceHash, inlined.effectiveShellHash, inlined.binaryAssetHash].join(":");
		this.events.rendered(inlined, opts);
	}

	private async collectSourceInputs(
		activeFile: TFile,
		scope: BuildScope,
		folderPath: string,
		activeEditorContent?: SourceFileInput,
		previousInputs?: ReadonlyMap<string, string>,
	): Promise<SourceFileInput[]> {
		// Prefer unsaved buffers for chapters in this document.
		const liveBufferByPath = new Map<string, string>();
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			if (leaf.view instanceof MarkdownView && leaf.view.file && this.session.contains(leaf.view.file.path)) {
				liveBufferByPath.set(
					normalizeVaultPath(leaf.view.file.path),
					leaf.view.editor.getValue(),
				);
			}
		}
		if (activeEditorContent) {
			liveBufferByPath.set(
				normalizeVaultPath(activeEditorContent.path),
				activeEditorContent.content,
			);
		}

		let targetFiles: TFile[];
		if (scope === "folder" && folderPath !== "") {
			const folder = this.app.vault.getFolderByPath(folderPath);
			targetFiles = folder?.children.filter((f): f is TFile => f instanceof TFile && f.extension === "md") ?? [];
		} else {
			targetFiles = [activeFile];
		}

		const inputs: SourceFileInput[] = [];
		for (const tfile of targetFiles) {
			const norm = normalizeVaultPath(tfile.path);
			const content = liveBufferByPath.get(norm) ?? previousInputs?.get(norm)
				?? await this.app.vault.cachedRead(tfile);
			inputs.push({ path: norm, content });
		}
		return inputs;
	}

	private async loadBibEntries(
		baseDir: string,
		bibliographyPaths: readonly string[] | undefined,
	): Promise<{ entries: BibEntry[]; watchedPaths: Set<string> }> {
		const watchedPaths = new Set<string>();
		if (!bibliographyPaths || bibliographyPaths.length === 0) {
			return { entries: [], watchedPaths };
		}

		const entries: BibEntry[] = [];
		const seenKeys = new Set<string>();

		for (const relPath of bibliographyPaths) {
			const resolved = resolveVaultRelativePath(baseDir, relPath);
			if (!resolved) continue;
			watchedPaths.add(resolved);

			const abstractFile = this.app.vault.getAbstractFileByPath(resolved);
			if (!(abstractFile instanceof TFile)) continue;

			const cached = this.bibCache.get(resolved);
			const { mtime } = abstractFile.stat;
			let parsed: BibEntry[];
			if (cached && cached.mtime === mtime) {
				parsed = cached.entries;
			} else {
				const raw = await this.app.vault.cachedRead(abstractFile);
				parsed = parseBibtex(raw);
				if (abstractFile.stat.mtime === mtime && this.bibCache.get(resolved) === cached) {
					this.bibCache.set(resolved, { mtime, entries: parsed });
				}
			}

			for (const entry of parsed) {
				if (!seenKeys.has(entry.key)) {
					seenKeys.add(entry.key);
					entries.push(entry);
				}
			}
		}

		return { entries, watchedPaths };
	}

	private createVaultAssetReader(generation: number): AssetReader {
		const adapter = this.app.vault.adapter;
		return {
			readText: async (vaultPath: string): Promise<string | null> => {
				const norm = normalizeVaultPath(vaultPath);
				try {
					if (!(await adapter.exists(norm))) {
						return null;
					}
					return await adapter.read(norm);
				} catch {
					return null;
				}
			},
			readBinary: async (vaultPath: string): Promise<Uint8Array | null> => {
				const norm = normalizeVaultPath(vaultPath);
				// A Vault event can arrive while the first read of this image is pending.
				if (this.session.isCurrent(generation)) this.session.watchedLocalAssets.add(norm);
				try {
					if (!(await adapter.exists(norm))) {
						return null;
					}
					const buffer = await adapter.readBinary(norm);
					return new Uint8Array(buffer);
				} catch {
					return null;
				}
			},
		};
	}

	private readonly renderMathViaObsidian = async (
		tex: string,
		displayMode: boolean,
	): Promise<string> => {
		if (!this.mathJaxReady) {
			this.mathJaxReady = loadMathJax();
		}
		await this.mathJaxReady;
		const el = renderMath(tex, displayMode);
		await finishRenderMath();
		return el.outerHTML;
	};

	private readonly renderMermaidViaObsidian = async (
		code: string,
		id: string,
	): Promise<string> => {
		if (!this.mermaidReady) {
			this.mermaidReady = loadMermaid();
		}
		const mermaid = (await this.mermaidReady) as {
			render?: (
				renderId: string,
				definition: string,
			) => Promise<{ svg: string } | string> | string;
		} | null;
		if (!mermaid || typeof mermaid.render !== "function") {
			throw new Error(t("Obsidian Mermaid renderer is unavailable", "Obsidian で Mermaid を描画できません。"));
		}
		const safeId = `pfpdf-mmd-${++this.mermaidSeq}-${id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
		const rendered = await mermaid.render(safeId, code);
		if (typeof rendered === "string") {
			return rendered;
		}
		if (rendered && typeof rendered.svg === "string") {
			return rendered.svg;
		}
		throw new Error(t("Mermaid renderer produced no SVG", "Mermaid の描画結果に SVG がありません。"));
	};
}
