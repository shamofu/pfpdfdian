import { t } from "../i18n";
import {
	type App,
	type Editor,
	type EditorPosition,
	EditorSuggest,
	type EditorSuggestContext,
	type EditorSuggestTriggerInfo,
	TFile,
} from "obsidian";
import { type BibEntry, parseBibtex } from "../core/bibtex";
import { parseFrontMatter } from "../core/frontmatter";
import {
	getParentFolder,
	normalizeVaultPath,
	resolveProjectScope,
} from "../core/projectScope";
import type { PfpdfdianSettings } from "../core/settings";
import { analyzeCursorContext, type CursorContext } from "./htmlContext";
import {
	buildSuggestionsForContext,
	resolveSnippetInsertion,
	type SuggestionCandidate,
} from "./suggestProvider";

export interface PfpdfSuggestDeps {
	getSettings: () => PfpdfdianSettings;
	/** Returns true while the Markdown file is actively bound to an open PfpdfPreviewView. */
	isPreviewBound: (filePath: string) => boolean;
}

interface CachedBibFile {
	mtime: number;
	entries: BibEntry[];
}

function resolveRelativeVaultPath(baseDir: string, relPath: string): string {
	const cleaned = relPath.replace(/\\/g, "/").trim();
	if (cleaned.startsWith("/")) {
		return normalizeVaultPath(cleaned);
	}
	const baseParts = baseDir ? normalizeVaultPath(baseDir).split("/") : [];
	const relParts = cleaned.split("/");
	const combined = [...baseParts];
	for (const part of relParts) {
		if (!part || part === ".") continue;
		if (part === "..") {
			if (combined.length > 0) combined.pop();
		} else {
			combined.push(part);
		}
	}
	return combined.join("/");
}

function mightHaveMultiLineOpenTag(editor: Editor, lineNum: number): boolean {
	const minLine = Math.max(0, lineNum - 12);
	for (let l = lineNum - 1; l >= minLine; l--) {
		const text = editor.getLine(l);
		const lastLt = text.lastIndexOf("<");
		const lastGt = text.lastIndexOf(">");
		if (lastLt !== -1 && lastLt > lastGt) {
			return true;
		}
		if (lastGt !== -1 && lastGt > lastLt) {
			return false;
		}
	}
	return false;
}

export class PfpdfEditorSuggest extends EditorSuggest<SuggestionCandidate> {
	private readonly deps: PfpdfSuggestDeps;
	private readonly bibCache = new Map<string, CachedBibFile>();
	private lastContext: {
		offset: number;
		ctx: CursorContext;
	} | null = null;

	constructor(app: App, deps: PfpdfSuggestDeps) {
		super(app);
		this.deps = deps;
		this.limit = 40;
		this.scope.register([], "Tab", (event) => {
			if (event.isComposing || !this.context) return;
			// EditorSuggest's chooser owns the highlighted row used by Enter.
			// The host exposes it at runtime but omits it from its public types.
			const chooser = (this as { suggestions?: {
				useSelectedItem?: (event: KeyboardEvent) => boolean;
			} }).suggestions;
			if (chooser?.useSelectedItem?.(event)) return false;
			return;
		});
	}

	public closeIfUnbound(): void {
		const file = this.context?.file;
		if (
			file &&
			(file.extension !== "md" || !this.deps.isPreviewBound(file.path))
		) {
			this.close();
		}
	}

	public override onTrigger(
		cursor: EditorPosition,
		editor: Editor,
		file: TFile | null,
	): EditorSuggestTriggerInfo | null {
		if (!file || file.extension !== "md" || !this.deps.isPreviewBound(file.path)) {
			return null;
		}

		const lineBefore = editor.getLine(cursor.line).slice(0, cursor.ch);
		const firstLine = editor.getLine(0);

		const maybeFrontMatter =
			cursor.line > 0 && /^---[ \t]*$/.test(firstLine);
		const maybeHtml =
			lineBefore.includes("<") || mightHaveMultiLineOpenTag(editor, cursor.line);
		const maybeCitation = lineBefore.includes("\\cite{");

		if (!maybeFrontMatter && !maybeHtml && !maybeCitation) {
			return null;
		}

		const doc = editor.getValue();
		const offset = editor.posToOffset(cursor);
		const ctx = analyzeCursorContext(doc, offset);

		if (
			ctx.kind === "markdown" ||
			ctx.kind === "script-block" ||
			ctx.kind === "style-block"
		) {
			return null;
		}

		// Avoid opening frontmatter key suggest on completely blank lines
		if (ctx.kind === "frontmatter-key" && ctx.prefix.length === 0) {
			return null;
		}

		this.lastContext = { offset, ctx };

		return {
			start: editor.offsetToPos(ctx.replaceFrom),
			end: editor.offsetToPos(ctx.replaceTo),
			query: ctx.prefix,
		};
	}

	public override async getSuggestions(
		context: EditorSuggestContext,
	): Promise<SuggestionCandidate[]> {
		const file = context.file;
		if (!file || file.extension !== "md" || !this.deps.isPreviewBound(file.path)) {
			return [];
		}

		const offset = context.editor.posToOffset(context.end);
		const doc = context.editor.getValue();
		const ctx =
			this.lastContext && this.lastContext.offset === offset
				? this.lastContext.ctx
				: analyzeCursorContext(doc, offset);

		let bibEntries: BibEntry[] | undefined;
		if (ctx.kind === "citation") {
			bibEntries = await this.resolveBibEntriesForFile(context.file, doc);
		}

		return buildSuggestionsForContext(ctx, { bibEntries }).slice(0, this.limit);
	}

	public override renderSuggestion(
		item: SuggestionCandidate,
		el: HTMLElement,
	): void {
		el.addClass("pfpdf-suggest-item");

		const header = el.createDiv({ cls: "pfpdf-suggest-header" });
		header.createSpan({
			cls: "pfpdf-suggest-label",
			text: item.label,
		});
		header.createSpan({
			cls: `pfpdf-suggest-kind pfpdf-suggest-kind-${item.kind}`,
			text: this.kindBadge(item.kind),
		});

		if (item.detail) {
			el.createDiv({
				cls: "pfpdf-suggest-detail",
				text: item.detail,
			});
		}
	}

	public override selectSuggestion(
		item: SuggestionCandidate,
		_evt: MouseEvent | KeyboardEvent,
	): void {
		const activeCtx = this.context;
		if (!activeCtx) return;

		const { editor } = activeCtx;
		const resolved = resolveSnippetInsertion(item.insertText);
		const startPos = editor.offsetToPos(item.replaceFrom);
		const endPos = editor.offsetToPos(item.replaceTo);

		editor.replaceRange(resolved.text, startPos, endPos);

		const targetCursorOffset = item.replaceFrom + resolved.cursorOffset;
		editor.setCursor(editor.offsetToPos(targetCursorOffset));
		this.close();
	}

	private kindBadge(kind: SuggestionCandidate["kind"]): string {
		switch (kind) {
			case "html-tag":
				return t("tag", "タグ");
			case "html-snippet":
				return t("snippet", "スニペット");
			case "html-close-tag":
				return t("close", "閉じタグ");
			case "html-attr":
				return t("attr", "属性");
			case "html-attr-value":
				return t("value", "値");
			case "frontmatter-key":
				return "pfpdf";
			case "frontmatter-value":
				return t("option", "選択肢");
			case "citation":
				return t("cite", "引用");
		}
	}

	private async resolveBibEntriesForFile(
		file: TFile | null,
		activeDocContent: string,
	): Promise<BibEntry[]> {
		if (!file) return [];

		const settings = this.deps.getSettings();
		const resolution = resolveProjectScope(
			file.path,
			settings.defaultBuildScope,
			settings.folderScopes,
		);
		const baseDir = getParentFolder(file.path);
		let bibPaths: string[] = [];

		// In folder scope, pfpdf loads front matter (including bibliography) from the first sorted .md file
		if (resolution.scope === "folder" && resolution.folderPath) {
			const folderPrefix = `${resolution.folderPath}/`;
			const siblingMdFiles = this.app.vault
				.getMarkdownFiles()
				.filter((f) => {
					const norm = normalizeVaultPath(f.path);
					if (!norm.startsWith(folderPrefix)) return false;
					const rest = norm.slice(folderPrefix.length);
					return !rest.includes("/");
				})
				.sort((a, b) => a.name.localeCompare(b.name));

			const firstFile = siblingMdFiles[0];
			if (firstFile) {
				const firstContent =
					firstFile.path === file.path
						? activeDocContent
						: await this.app.vault.cachedRead(firstFile);
				const firstFm = parseFrontMatter(firstContent);
				if (firstFm.fields.bibliography) {
					bibPaths = firstFm.fields.bibliography;
				}
			}
		}

		// Fall back to active file's own bibliography field
		if (bibPaths.length === 0) {
			const activeFm = parseFrontMatter(activeDocContent);
			if (activeFm.fields.bibliography) {
				bibPaths = activeFm.fields.bibliography;
			}
		}

		if (bibPaths.length === 0) return [];

		const seenKeys = new Set<string>();
		const entries: BibEntry[] = [];

		for (const relPath of bibPaths) {
			const resolvedPath = resolveRelativeVaultPath(baseDir, relPath);
			const abstractFile = this.app.vault.getAbstractFileByPath(resolvedPath);
			if (!(abstractFile instanceof TFile)) continue;

			const cached = this.bibCache.get(abstractFile.path);
			let parsed: BibEntry[];
			if (cached && cached.mtime === abstractFile.stat.mtime) {
				parsed = cached.entries;
			} else {
				const content = await this.app.vault.cachedRead(abstractFile);
				parsed = parseBibtex(content);
				this.bibCache.set(abstractFile.path, {
					mtime: abstractFile.stat.mtime,
					entries: parsed,
				});
			}

			for (const entry of parsed) {
				if (!seenKeys.has(entry.key)) {
					seenKeys.add(entry.key);
					entries.push(entry);
				}
			}
		}

		return entries;
	}
}
