import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseFrontMatter } from "../../src/core/frontmatter";
import { PreviewTemplateCache, readPreviewTemplate, resolveTemplateArg, selectPreviewTemplate } from "../../src/preview/templateSource";

describe("local template resolution", () => {
	let root: string;
	let cache: PreviewTemplateCache | undefined;
	const note = (fields = "") => parseFrontMatter(`---\n${fields}\n---\nText`);
	const html = (body: string) => '<!doctype html><html><head></head><body>' + body + '</body></html>';
	const selection = (template: string, command = "pfpdf") =>
		selectPreviewTemplate(command, root, note(), template, "");

	beforeEach(async () => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), "pfpdfdian template-"));
	});
	afterEach(async () => {
		cache?.clear();
		cache = undefined;
		expect(path.dirname(root)).toBe(path.normalize(os.tmpdir()).replace(/[/\\]$/, ""));
		await fs.rm(root, { recursive: true, force: true });
	});

	async function put(file: string, text: string) {
		await fs.mkdir(path.dirname(file), { recursive: true });
		await fs.writeFile(file, text);
	}

	async function makeTemplate(dir: string, css = ".body { color: blue }") {
		await Promise.all([
			put(path.join(dir, "template.html"), html('<main data-pfpdf-slot="content"></main>')),
			put(path.join(dir, "style.css"), css),
			put(path.join(dir, "vivliostyle.css"), "@page { margin: 10mm }"),
		]);
	}

	it("applies document settings, template overrides and command-line values in pfPDF order", () => {
		const fm = note("template: academic\ncover: false\ntoc: true\nslides: true\ndir: rtl");
		expect(selectPreviewTemplate("pfpdf", root, fm, undefined, "")).toMatchObject({
			template: "academic", cover: false, toc: true, slides: true, pageSize: "960pt 540pt", dir: "rtl",
		});
		expect(selectPreviewTemplate('pfpdf --title "My report"', root, fm, "compact", "--cover --no-toc")).toMatchObject({
			template: "compact", title: "My report", cover: true, toc: false,
		});
		expect(selectPreviewTemplate("pfpdf", root, fm, undefined, "--template-preset book").template).toBe("book");
		expect(selectPreviewTemplate("pfpdf", root, note(), undefined, "").template).toBe("default");
		// Conflicting flags do not produce a successful build with a different template.
		expect(selectPreviewTemplate("pfpdf", root, fm, "compact", "--template-preset book").template).toBe("");
		expect(selectPreviewTemplate("pfpdf", root, fm, undefined, "--no-cover --cover").template).toBe("");
		expect(selectPreviewTemplate("pfpdf", root, note("template: ./custom"), undefined, "").template).toBe("");
	});

	it("resolves a local override against the command working directory then the vault root", async () => {
		const cwd = path.join(root, "notes");
		await fs.mkdir(path.join(root, "theme"));
		expect(resolveTemplateArg("theme", root, cwd)).toBe(path.join(root, "theme"));
		await fs.mkdir(path.join(cwd, "theme"), { recursive: true });
		expect(resolveTemplateArg("theme", root, cwd)).toBe(path.join(cwd, "theme"));
		expect(resolveTemplateArg("academic", root, cwd)).toBe("academic");
	});

	it.each([
		["pfpdf.cmd", '"%~dp0\\..\\node_modules\\@pfnet-research\\pfpdf\\dist\\launcher.js"'],
		["pfpdf.cmd", '"%dp0%\\..\\node_modules\\@pfnet-research\\pfpdf\\dist\\launcher.js"'],
		["pfpdf", '"$basedir_abs"/\'../node_modules/@pfnet-research/pfpdf/dist/launcher.js\''],
	])("reads a bundled preset through an installed %s shim", async (name, invocation) => {
		const shim = path.join(root, "bin", name);
		const pkg = path.join(root, "node_modules", "@pfnet-research", "pfpdf");
		const templates = path.join(pkg, "resources", "templates");
		await makeTemplate(path.join(templates, "academic"), '@import "../common.css";');
		await Promise.all([
			put(path.join(templates, "common.css"), ".shared { color: purple }"),
			put(path.join(pkg, "dist", "launcher.js"), ""),
			put(path.join(pkg, "package.json"), JSON.stringify({ name: "@pfnet-research/pfpdf", bin: { pfpdf: "dist/launcher.js" } })),
			put(shim, "node " + invocation),
		]);
		const command = '"' + shim + '"';
		const changed = vi.fn();
		cache = new PreviewTemplateCache(changed);
		const selected = selection("academic", command);
		expect((await cache.resolve(selected)).source?.css).toContain("color: purple");
		await put(path.join(templates, "common.css"), ".shared { color: green }");
		await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
		expect((await cache.resolve(selected)).source?.css).toContain("color: green");
	});

	it("expands imported CSS with its cascade conditions and resolves assets from the imported file", async () => {
		const dir = path.join(root, "theme");
		await makeTemplate(dir, '@import url("parts/print.css?v=2") layer(paper) supports(display: grid) print;');
		await put(path.join(dir, "parts", "print.css"), '.mark { background: url("../media/ink.svg#mark") }');
		await put(path.join(dir, "media", "ink.svg"), "<svg/>");
		const { source } = await readPreviewTemplate(selection(dir));
		expect(source?.css).toMatch(/@layer paper\s*\{\s*@supports \(display: grid\)\s*\{\s*@media print/);
		expect(source?.css).toContain("data:image/svg+xml;base64,PHN2Zy8+#mark");
		expect(source?.css).not.toContain("@import");
	});

	it("embeds template-relative images and responsive alternatives, and reloads them when edited", async () => {
		const dir = path.join(root, "theme");
		await makeTemplate(dir);
		const logo = path.join(dir, "logo&mark.svg");
		await put(logo, "<svg/>");
		await put(path.join(root, "private.svg"), "outside");
		await put(path.join(dir, "template.html"), html('<img data-pfpdf-slot="logo" src="logo&amp;mark.svg#symbol">' +
			'<picture><source srcset="logo&amp;mark.svg 1x, https://example.test/logo.svg 2x">' +
			'<img src=../private.svg></picture><main data-pfpdf-slot="content"></main>'));
		const changed = vi.fn();
		cache = new PreviewTemplateCache(changed);
		const { source } = await cache.resolve(selection(dir));
		expect(source?.html).toContain('src="data:image/svg+xml;base64,PHN2Zy8+#symbol"');
		expect(source?.html).toContain('srcset="data:image/svg+xml;base64,PHN2Zy8+ 1x, https://example.test/logo.svg 2x"');
		expect(source?.html).toContain('<img src="data:,">');
		await put(logo, "<svg>updated</svg>");
		await vi.waitFor(() => expect(changed).toHaveBeenCalled());
		expect((await cache.resolve(selection(dir))).source?.key).not.toBe(source?.key);
	});

	it("explains unsupported sources and unusable local files", async () => {
		const git = await readPreviewTemplate(selection("git::https://example.test/templates.git"));
		expect(git.reason).toMatch(/Git templates.*PDF builds/);
		const invalid = selectPreviewTemplate("pfpdf", root, note("template: ./local"), "academic", "");
		expect((await readPreviewTemplate(invalid)).reason).toContain("bundled presets");
		const dir = path.join(root, "theme");
		await makeTemplate(dir);
		for (const body of ['<main></main>', '<main data-pfpdf-slot="content"></main><aside data-pfpdf-slot="content"></aside>',
			'<header data-pfpdf-slot="cover"><main data-pfpdf-slot="content"></main></header>']) {
			await put(path.join(dir, "template.html"), html(body));
			expect((await readPreviewTemplate(selection(dir))).reason).toContain('data-pfpdf-slot="content"');
		}
		await makeTemplate(dir);
		await fs.unlink(path.join(dir, "vivliostyle.css"));
		expect((await readPreviewTemplate(selection(dir))).reason).toContain("vivliostyle.css");
	});

	it("loads the selected slide variant and shared slide stylesheet through an explicit Node launcher", async () => {
		const pkg = path.join(root, "node_modules", "@pfnet-research", "pfpdf");
		const script = path.join(pkg, "dist", "launcher.js");
		const templates = path.join(pkg, "resources", "templates");
		const preset = path.join(templates, "default");
		await makeTemplate(preset);
		await Promise.all([
			put(script, ""),
			put(path.join(pkg, "package.json"), JSON.stringify({ name: "@pfnet-research/pfpdf", bin: { pfpdf: "dist/launcher.js" } })),
			put(path.join(templates, "slides.css"), ".slide { width: 960pt }"),
			put(path.join(preset, "slides-template.html"), html('<main data-pfpdf-slot="content">slide variant</main>')),
			put(path.join(preset, "slides-style.css"), ".inside { margin: 0 }"),
		]);
		const selected = selectPreviewTemplate('node "' + script + '"', root, note("slides: true"), undefined, "");
		const { source } = await readPreviewTemplate(selected);
		expect(source?.html).toBe(html('<main data-pfpdf-slot="content">slide variant</main>'));
		expect(source?.css).toContain(".slide");
		expect(source?.css).toContain(".inside");
		expect(source?.css).not.toContain(".body");
		await fs.unlink(path.join(preset, "slides-template.html"));
		expect((await readPreviewTemplate(selected)).reason).toContain("slides-template.html");
	});

	it("caches across edits, invalidates replaced imports, and stops watching a deselected template", async () => {
		const a = path.join(root, "a");
		const b = path.join(root, "b");
		const imported = path.join(a, "sub", "theme.css");
		await makeTemplate(a, '@import "./sub/theme.css";');
		await put(imported, "p { margin: 2px }");
		await makeTemplate(b);
		const changed = vi.fn();
		cache = new PreviewTemplateCache(changed);
		const selected = selection(a);
		const first = cache.resolve(selected);
		expect(cache.resolve({ ...selected, title: "Next title" })).toBe(first);
		const { source: original } = await first;
		expect(original?.css).toContain("margin: 2px");
		const replacement = path.join(a, "sub", "replacement.css");
		await put(replacement, "p { margin: 4px }");
		await fs.rename(replacement, imported);
		await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
		const { source: updated } = await cache.resolve(selected);
		expect(updated?.css).toContain("margin: 4px");
		expect(updated?.key).not.toBe(original?.key);
		const forB = cache.resolve(selection(b));
		await forB;
		await put(imported, "p { margin: 6px }");
		expect(cache.resolve(selection(b))).toBe(forB);
	});

	it("retries missing template files and confines local assets and imports to their template root", async () => {
		const dir = path.join(root, "theme");
		cache = new PreviewTemplateCache(vi.fn());
		expect((await cache.resolve(selection(dir))).reason).toContain("theme");
		await makeTemplate(dir, '.mark { background: url("../outside.svg"), url("large.png"), url("bad%") }');
		await put(path.join(root, "outside.svg"), "outside");
		await put(path.join(dir, "large.png"), "");
		await fs.truncate(path.join(dir, "large.png"), 10 * 1024 * 1024 + 1);
		const files = new Set<string>();
		const { source } = await readPreviewTemplate(selection(dir), files);
		expect(source?.css.match(/data:,/g)).toHaveLength(3);
		expect(files.has(path.join(root, "outside.svg"))).toBe(false);
		expect((await cache.resolve(selection(dir))).source?.key).toBe(source?.key);
		await put(path.join(dir, "style.css"), '@import "../outside.css";');
		await put(path.join(root, "outside.css"), ".outside { color: red }");
		expect((await readPreviewTemplate(selection(dir))).reason).toContain("outside.css");
		const { source: shared } = await readPreviewTemplate({ ...selection(dir), vaultRoot: root });
		expect(shared?.css).toContain(".outside { color: red }");
	});

	it("applies linked and embedded head styles after template sheets in their original order", async () => {
		const dir = path.join(root, "theme");
		await makeTemplate(dir);
		await put(path.join(dir, "template.html"), '<html><head><link rel="stylesheet" href="nested/print.css" media="print">' +
			'<style>@import "extra.css"; main { max-width: 15cm }</style></head><body><main data-pfpdf-slot="content"></main></body></html>');
		await put(path.join(dir, "nested", "print.css"), "@page { margin: 10mm }");
		await put(path.join(dir, "extra.css"), "main { max-width: 16cm }");
		const files = new Set<string>();
		const { source } = await readPreviewTemplate(selection(dir), files);
		expect(source?.css).toMatch(/@media print\s*\{\s*@page\s*\{\s*margin: 10mm.*max-width: 16cm.*max-width: 15cm/s);
		expect(source?.html).toContain('data-pfpdf-slot="content"');
		expect(source?.html).not.toMatch(/<style|<link/);
		expect(files.has(await fs.realpath(path.join(dir, "extra.css")))).toBe(true);
		expect(files.has(await fs.realpath(path.join(dir, "nested", "print.css")))).toBe(true);
	});
});
