import { t } from "../i18n";
import type { BibEntry } from "../core/bibtex";
import {
	mapCombinedLineToSource,
	type CollectedDocument,
} from "../core/collector";
import {
	DEFAULT_PFPDF_DIRECTION,
	DEFAULT_PFPDF_TEMPLATE,
	defaultPageSize,
	isValidTemplateValue,
} from "../core/frontmatterPresets";
import { fnv1aHash } from "../core/hash";
import type { DiagnosticItem } from "../core/types";
import { transformJapaneseEmphasis } from "./jaEmphasis";
import type { CompiledDocument } from "./compiledDocument";
import { assembleCompiledBlocks, parseMarkdownBlocks } from "./markdownBlocks";
import { RAW_SCRIPT_RE } from "./markdownHtml";
import { buildReferencesFooterHtml, preprocessMathAndCitations } from "./markdownPreprocess";
import { renderMarkdownExtensions, type PreviewRenderOptions } from "./markdownRenderers";
import { buildHeaderHtml, prepareTemplateShell, TITLE_LINE_BREAK } from "./markdownTemplate";
import { getTemplatePresetCss } from "./templatePresetStyles";
import type { PreviewTemplateSource } from "./templateSource";
import { liveTemplateStyles } from "./templateStyles";

export interface MarkdownCompileOptions extends PreviewRenderOptions {
	templateSource?: PreviewTemplateSource;
	cover?: boolean;
	toc?: boolean;
	title?: string;
	bibEntries?: readonly BibEntry[];
	templateOverride?: string;
}

export async function compileDocumentToPreview(
	doc: CollectedDocument,
	options: MarkdownCompileOptions = {},
): Promise<CompiledDocument> {
	const diagnostics: DiagnosticItem[] = [...doc.diagnostics];
	const fields = doc.frontMatter.fields;

	const rawTemplate = options.templateOverride?.trim() || fields.template?.trim() || DEFAULT_PFPDF_TEMPLATE;
	const preset = isValidTemplateValue(rawTemplate) ? rawTemplate : DEFAULT_PFPDF_TEMPLATE;

	const slides = doc.frontMatter.data.slides === true;
	const pageSize = fields.page_size?.trim() || defaultPageSize(slides);
	const lang = fields.lang?.trim() || "ja";
	const dir = fields.dir || DEFAULT_PFPDF_DIRECTION;

	// Index BibTeX entries by key
	const bibMap = new Map<string, BibEntry>();
	if (options.bibEntries) {
		for (const entry of options.bibEntries) {
			bibMap.set(entry.key, entry);
		}
	}

	const jaProcessed = transformJapaneseEmphasis(doc.combinedMarkdown);
	const preprocessed = preprocessMathAndCitations(jaProcessed, bibMap);

	for (const missing of preprocessed.missingCitations) {
		const loc = mapCombinedLineToSource(doc, missing.combinedLine);
		diagnostics.push({
			severity: "warning",
			source: "citation",
			message: t("Unknown citation key \"{key}\".", "引用キー「{key}」が見つかりません。", { key: missing.key }),
			line: loc.line,
			from: 0,
			to: 0,
			filePath: loc.filePath,
		});
	}

	const { rawBlocks, headings, mermaidItems } = parseMarkdownBlocks(doc, preprocessed.markdown);
	const { renderedMath, renderedMermaid } = preprocessed.mathItems.length > 0 || mermaidItems.length > 0
		? await renderMarkdownExtensions(doc, options, diagnostics, preprocessed.mathItems, mermaidItems)
		: { renderedMath: new Map<number, string>(), renderedMermaid: new Map<number, string>() };
	const { blocks, scriptOrStyleSignatures, hasScripts: blocksHaveScripts } = assembleCompiledBlocks(
		rawBlocks,
		renderedMath,
		renderedMermaid,
	);

	const inputName = doc.scope === "folder" ? doc.baseDir : doc.primaryFilePath;
	const fileTitle = inputName.split("/").at(-1)?.replace(/\.md$/i, "") || "Document";
	const coverTitle = options.title || fields.title || headings.find(h => h.level === 1)?.text || fileTitle;
	const title = coverTitle.replace(TITLE_LINE_BREAK, " ").trim();
	const shell = options.templateSource && prepareTemplateShell(options.templateSource, doc, headings, options, coverTitle);
	const templateCss = shell && options.templateSource
		? liveTemplateStyles(options.templateSource.css + "\n" + shell.inlineCss, pageSize)
		: getTemplatePresetCss(preset, pageSize);
	const headerHtml = shell?.html || buildHeaderHtml(doc, rawTemplate, headings);
	const footerHtml = buildReferencesFooterHtml(preprocessed.citedOrder, bibMap);

	const hasScripts = RAW_SCRIPT_RE.test(headerHtml) || RAW_SCRIPT_RE.test(footerHtml) || blocksHaveScripts;

	// Shell hash changes on front matter / template / header (cover+TOC) / footer (references) / any script or style block,
	// while remaining strictly stable on plain paragraph edits.
	const shellHash = fnv1aHash(
		[
			`template:${rawTemplate}`,
			`pageSize:${pageSize}`,
			`lang:${lang}`,
			`dir:${dir}`,
			`title:${title}`,
			`css:${templateCss}`,
			`header:${headerHtml}`,
			`footer:${footerHtml}`,
			`scripts:${scriptOrStyleSignatures.join(",")}`,
		].join("\u0000"),
	);

	return {
		templateShell: Boolean(shell), slides,
		shellHash,
		headerHtml,
		blocks,
		footerHtml,
		templateCss,
		pageSize,
		dir,
		lang,
		title,
		diagnostics,
		hasScripts,
	};
}
