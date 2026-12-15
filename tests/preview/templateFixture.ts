import { resolve } from "node:path";
import { parseFrontMatter } from "../../src/core/frontmatter";
import type { PfpdfTemplatePreset } from "../../src/core/frontmatterPresets";
import { readPreviewTemplate, selectPreviewTemplate, type PreviewTemplateSource } from "../../src/preview/templateSource";

export const templateSource: PreviewTemplateSource = {
	key: "test",
	html: '<!doctype html><html><head></head><body><header data-pfpdf-slot="cover"><h1 data-pfpdf-slot="title"></h1>' +
		'<img data-pfpdf-slot="logo"></header><main data-pfpdf-slot="content"></main></body></html>',
	css: "@page { margin: 20mm; }",
};

export async function installedPreset(preset: PfpdfTemplatePreset): Promise<PreviewTemplateSource> {
	const directory = resolve("node_modules/@pfnet-research/pfpdf");
	const selection = selectPreviewTemplate("pfpdf", process.cwd(), parseFrontMatter(""), preset, "");
	const result = await readPreviewTemplate(selection, directory);
	if (!result.source) throw new Error(result.reason);
	return result.source;
}
