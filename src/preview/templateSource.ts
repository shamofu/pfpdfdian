import { t } from "../i18n";
import * as fs from "node:fs";
import * as path from "node:path";
import postcss, { type AtRule } from "postcss";
import parseValue from "postcss-value-parser";
import { unescapeAll } from "markdown-it/lib/common/utils.mjs";
import { isBlankFrontMatterValue, type ParsedFrontMatter } from "../core/frontmatter";
import {
	DEFAULT_PFPDF_TEMPLATE,
	defaultPageSize,
	isValidTemplateValue,
	type PfpdfDirection,
} from "../core/frontmatterPresets";
import { fnv1aHash } from "../core/hash";
import { scanHtmlDocument } from "../editor/htmlContext";
import { parseCommandString, resolveWindowsExecutable, tokenizeCommandLine } from "../pdf/pfpdfRunner";
import { readPfpdfInstallation } from "../pdf/pfpdfInstallation";
import { DEFAULT_MAX_BINARY_BYTES, escapeHtmlAttr, getMimeType, parseTagAttributes } from "./assetInliner";

export interface PreviewTemplateSource {
	html: string;
	css: string;
	key: string;
}

export type PreviewTemplateResolution =
	| { source: PreviewTemplateSource; reason?: never }
	| { source?: never; reason: string };

export interface TemplateSelection {
	command: string;
	cwd: string;
	vaultRoot?: string;
	template: string;
	invalidReason?: string;
	slides: boolean;
	cover: boolean;
	toc: boolean;
	title?: string;
	pageSize: string;
	dir?: PfpdfDirection;
}

export function resolveTemplateArg(value: string, vaultRoot: string, cwd: string): string {
	if (isValidTemplateValue(value) || /^(?:https?:\/\/|git:\/\/|ssh:\/\/|git@|git::)/i.test(value) ||
		value.endsWith(".git") || path.isAbsolute(value)) return value;
	const local = path.resolve(cwd, value);
	if (fs.existsSync(local)) return local;
	const vault = path.resolve(vaultRoot, value);
	return fs.existsSync(vault) ? vault : value;
}

/** Mirrors pfPDF's CLI-over-front-matter precedence without launching a process while typing. */
export function selectPreviewTemplate(command: string, cwd: string, fm: ParsedFrontMatter,
	templateArg: string | undefined, extraArgs: string, vaultRoot?: string): TemplateSelection {
	let args: string[];
	let valid = true;
	try {
		args = [...parseCommandString(command).baseArgs, ...(templateArg ? ["--template", templateArg] : []),
			...tokenizeCommandLine(extraArgs)];
	} catch {
		args = [];
		valid = false;
	}
	const values = new Map<string, string>();
	const flags = new Set<string>();
	const valueFlags = new Set(["--input", "--output", "--template", "--template-preset", "--title",
		"--logo", "--font-dir", "--browser-path", "--render-timeout-ms", "--log-level"]);
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (valueFlags.has(arg)) {
			const value = args[++i];
			if (value === undefined || (values.has(arg) && arg !== "--font-dir")) valid = false;
			else values.set(arg, value);
		} else {
			if (flags.has(arg) && arg.startsWith("--")) valid = false;
			flags.add(arg);
		}
	}
	const preset = values.get("--template-preset");
	if ((preset !== undefined && (!isValidTemplateValue(preset) || values.has("--template"))) ||
		(flags.has("--cover") && flags.has("--no-cover")) || (flags.has("--toc") && flags.has("--no-toc"))) valid = false;
	const slides = fm.data.slides === true;
	const fmTemplate = fm.data.template;
	const invalidDocumentTemplate = !isBlankFrontMatterValue(fmTemplate) && !isValidTemplateValue(fmTemplate);
	const invalidReason = invalidDocumentTemplate
		? t("The document's template property accepts only bundled presets. Clear the property and select the custom template from the preview header or plugin settings.", "文書の template プロパティに指定できるのは付属のプリセットだけです。独自のテンプレートを使うには、このプロパティを空にして、プレビュー上部またはプラグイン設定で選んでください。")
		: !valid ? t("The pfpdf template or build arguments are invalid or conflict with one another.", "pfpdf のテンプレートやビルド引数に誤り、または競合があります。") : undefined;
	const template = values.get("--template-preset") ?? values.get("--template") ?? fm.fields.template ?? DEFAULT_PFPDF_TEMPLATE;
	return {
		command, cwd, vaultRoot, template: invalidReason ? "" : template, invalidReason, slides,
		cover: flags.has("--cover") || (!flags.has("--no-cover") && fm.data.cover !== false),
		toc: flags.has("--toc") || (!flags.has("--no-toc") && fm.fields.toc !== false),
		title: values.get("--title"),
		pageSize: fm.fields.page_size || defaultPageSize(slides),
		dir: fm.fields.dir,
	};
}

const io = fs.promises;

/** Follow the selected npm/pnpm launcher, including Windows shims. Never execute a wrapper to preview a note. */
async function findTemplateRoot(command: string, cwd: string, files: Set<string>): Promise<string | undefined> {
	if (!command) return;
	const parsed = parseCommandString(command);
	let executable: string | undefined;
	if (/^node(?:\.exe)?$/i.test(path.basename(parsed.command))) {
		const script = parsed.baseArgs[0];
		if (script) executable = path.resolve(cwd, script);
	} else if (/^pfpdf(?:\.cmd|\.bat|\.ps1|\.exe)?$/i.test(path.basename(parsed.command))) {
		if (process.platform === "win32") {
			executable = resolveWindowsExecutable(parsed.command, cwd, process.env).executable;
		} else if (parsed.command.includes("/")) {
			executable = path.resolve(cwd, parsed.command);
		} else {
			executable = (process.env.PATH ?? "").split(path.delimiter)
				.map(dir => path.join(dir, parsed.command)).find(file => fs.existsSync(file));
		}
	}
	const installation = executable && await readPfpdfInstallation(executable, files);
	return installation ? path.join(installation.directory, "resources", "templates") : undefined;
}

function localReference(value: string): boolean {
	return !!value && !/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(value);
}

function inside(base: string, file: string): boolean {
	const relative = path.relative(base, file);
	return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

async function templateFile(file: string, roots: string[], files: Set<string>): Promise<string | undefined> {
	if (!roots.some(root => inside(root, file))) return;
	files.add(file);
	const canonical = await io.realpath(file).catch(() => undefined);
	if (!canonical || !roots.some(root => inside(root, canonical))) return;
	files.add(canonical);
	return canonical;
}

function referencePath(directory: string, url: string): string | undefined {
	try {
		const pathname = decodeURIComponent(url.split(/[?#]/, 1)[0]);
		if (pathname && !pathname.includes("\0")) return path.resolve(directory, pathname);
	} catch { /* A malformed URI cannot name a local resource. */ }
	return undefined;
}

/** Expand imports in place with their media conditions and resolve assets relative to their own stylesheet. */
async function readStylesheet(file: string, roots: string[], files: Set<string>, ancestors: string[] = []): Promise<string> {
	const canonical = await templateFile(file, roots, files);
	if (!canonical) throw new Error(t("Template stylesheet missing or outside the allowed directories: {file}", "スタイルシート「{file}」が見つからないか、許可されたフォルダーの外にあります。", { file }));
	if (ancestors.includes(canonical)) throw new Error(t("Circular template stylesheet import: {file}", "スタイルシート「{file}」の読み込み指定が循環しています。", { file }));
	return expandTemplateCss(await io.readFile(canonical, "utf8"), canonical, roots, files, ancestors);
}

async function templateAsset(url: string, directory: string, roots: string[], files: Set<string>): Promise<string> {
	const asset = referencePath(directory, url);
	const mime = asset ? getMimeType(asset) : "application/octet-stream";
	const real = asset && mime !== "application/octet-stream" ? await templateFile(asset, roots, files) : undefined;
	const stats = real ? await io.stat(real) : undefined;
	if (!real || !stats?.isFile() || stats.size > DEFAULT_MAX_BINARY_BYTES) return "data:,";
	const fragment = url.indexOf("#");
	return "data:" + mime + ";base64," + (await io.readFile(real)).toString("base64") +
		(fragment < 0 ? "" : url.slice(fragment));
}

async function expandTemplateCss(text: string, canonical: string, roots: string[], files: Set<string>,
	ancestors: string[] = []): Promise<string> {
	const css = postcss.parse(text, { from: canonical });
	const directory = path.dirname(canonical);
	const imports: AtRule[] = [];
	css.walkAtRules(/^import$/i, rule => { imports.push(rule); });
	for (const rule of imports) {
		const nodes = parseValue(rule.params).nodes;
		const target = nodes.find(n => n.type !== "comment" && n.type !== "space");
		const url = target?.type === "string" ? target.value :
			target?.type === "function" && target.value.toLowerCase() === "url" ? target.nodes[0]?.value : undefined;
		if (!url || !localReference(url)) throw new Error(t("Template import is unavailable locally", "テンプレートが読み込むスタイルシートをローカルで参照できません"));
		const importFile = referencePath(directory, url);
		if (!importFile) throw new Error(t("Invalid template import", "テンプレートのスタイルシートの読み込み指定に誤りがあります"));
		let imported = await readStylesheet(importFile, roots, files, [...ancestors, canonical]);
		const tail = nodes.slice(nodes.indexOf(target!) + 1).filter(n => n.type !== "space" && n.type !== "comment");
		const layer = tail[0]?.value.toLowerCase() === "layer" ? tail.shift() : undefined;
		const supports = tail[0]?.type === "function" && tail[0].value.toLowerCase() === "supports" ? tail.shift() : undefined;
		if (tail.length) imported = "@media " + rule.params.slice(tail[0].sourceIndex) + " {" + imported + "}";
		if (supports?.type === "function") imported = "@supports (" + parseValue.stringify(supports.nodes) + ") {" + imported + "}";
		if (layer) imported = "@layer " + (layer.type === "function" ? parseValue.stringify(layer.nodes) : "") + " {" + imported + "}";
		rule.replaceWith(postcss.parse(imported).nodes);
	}
	const assets: Promise<void>[] = [];
	css.walkDecls(decl => {
		if (!/url\(/i.test(decl.value)) return;
		const parsed = parseValue(decl.value);
		const replacements: Promise<void>[] = [];
		parsed.walk(node => {
			if (node.type !== "function" || node.value.toLowerCase() !== "url") return;
			const arg = node.nodes[0];
			if (!arg || !localReference(arg.value)) return false;
			replacements.push(templateAsset(arg.value, directory, roots, files).then(uri => { arg.value = uri; }));
			return false;
		});
		if (replacements.length) assets.push(Promise.all(replacements).then(() => { decl.value = parsed.toString(); }));
	});
	await Promise.all(assets);
	return css.toString();
}

/** Decode URL attributes without interpreting Markdown escapes in a filesystem path. */
function decodeAttribute(value: string): string {
	return value.replace(/&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi, match => unescapeAll(match));
}

async function inlineTemplateImage(attributes: string, directory: string, roots: string[], files: Set<string>) {
	let rewritten = attributes;
	for (const attr of parseTagAttributes(attributes).reverse()) {
		if (attr.name !== "src" && attr.name !== "srcset") continue;
		const value = decodeAttribute(attr.value).trim();
		let replacement: string;
		if (attr.name === "srcset") {
			// A data URL may contain commas within the URL; descriptors end at the candidate separator.
			const candidates = value.matchAll(/(data:[^\s]+|[^\s,]+)([^,]*)(,|$)/gi);
			const rewrittenCandidates: string[] = [];
			for (const [, url, descriptor] of candidates) {
				const target = localReference(url) ? await templateAsset(url, directory, roots, files) : url;
				rewrittenCandidates.push(target + descriptor);
			}
			replacement = rewrittenCandidates.join(", ");
		} else {
			if (!localReference(value)) continue;
			replacement = await templateAsset(value, directory, roots, files);
		}
		rewritten = rewritten.slice(0, attr.start) + attr.name + '="' + escapeHtmlAttr(replacement) + '"' +
			rewritten.slice(attr.end);
	}
	return rewritten;
}

async function readTemplateMarkup(file: string, roots: string[], files: Set<string>) {
	const html = await io.readFile(file, "utf8");
	const scan = scanHtmlDocument(html);
	const head = scan.tagPairs.find(pair => pair.lowerTagName === "head");
	const body = scan.tags.find(tag => tag.lowerTagName === "body" && tag.kind === "open");
	const bodyEnd = scan.tags.find(tag => tag.lowerTagName === "body" && tag.kind === "close")?.from ?? html.length;
	if (!body || !scan.tags.some(tag => tag.kind === "open" && tag.lowerTagName === "html") ||
		!scan.tags.some(tag => tag.kind === "open" && tag.lowerTagName === "head")) {
		throw new Error(t("{file} must declare html, head, and body elements.", "{file} には html、head、body 要素が必要です。", { file: path.basename(file) }));
	}
	const slots = scan.tags.filter(tag => tag.kind !== "close" && tag.attrs["data-pfpdf-slot"] === "content");
	if (slots.length !== 1 || slots[0].kind === "void" || slots[0].from < body.from || slots[0].from >= bodyEnd ||
		scan.tagPairs.some(pair => (pair.lowerTagName === "template" || pair.open.attrs["data-pfpdf-slot"] === "cover") &&
			slots[0].from >= pair.open.to && slots[0].from < pair.close.from)) {
		throw new Error(t("{file} must contain one data-pfpdf-slot=\"content\" inside the body and outside the cover.", "{file} には data-pfpdf-slot=\"content\" を持つ要素が 1 つ必要です。body 内で表紙の外に配置してください。", { file: path.basename(file) }));
	}
	let start = 0;
	const parts: string[] = [];
	const styles: string[] = [];
	for (const tag of scan.tags) {
		if (tag.kind === "close") continue;
		if ((tag.lowerTagName === "img" || tag.lowerTagName === "source") && tag.from >= body.to && tag.from < bodyEnd) {
			const attributes = html.slice(tag.nameTo, tag.to);
			const rewritten = await inlineTemplateImage(attributes, path.dirname(file), roots, files);
			parts.push(html.slice(start, tag.nameTo), rewritten);
			start = tag.to;
			continue;
		}
		if (!head || tag.from < head.open.to || tag.from >= head.close.from) continue;
		let text: string;
		let end = tag.to;
		if (tag.lowerTagName === "style" && (!tag.attrs.type || tag.attrs.type === "text/css")) {
			const block = scan.embeddedBlocks.find(block => block.openTagFrom === tag.from);
			if (!block) continue;
			text = await expandTemplateCss(html.slice(block.contentFrom, block.contentTo), file, roots, files);
			end = block.closeTagTo;
		} else if (tag.lowerTagName === "link" && tag.attrs.rel?.toLowerCase().split(/\s+/).includes("stylesheet")) {
			const href = decodeAttribute(tag.attrs.href ?? "");
			const css = href && localReference(href) ? referencePath(path.dirname(file), href) : undefined;
			if (!css) throw new Error(t("Template stylesheet is unavailable locally", "テンプレートのスタイルシートをローカルで参照できません"));
			text = await readStylesheet(css, roots, files);
		} else continue;
		parts.push(html.slice(start, tag.from));
		start = end;
		if (!("disabled" in tag.attrs) && !/\balternate\b/i.test(tag.attrs.rel ?? "")) {
			styles.push(tag.attrs.media ? "@media " + tag.attrs.media + " {" + text + "}" : text);
		}
	}
	parts.push(html.slice(start));
	return { html: parts.join(""), css: styles.join("\n") };
}

export async function readPreviewTemplate(selection: TemplateSelection, files = new Set<string>()): Promise<PreviewTemplateResolution> {
	try {
		const { command, cwd, template, slides } = selection;
		if (!template) return { reason: selection.invalidReason ?? t("No template was selected.", "テンプレートが選択されていません。") };
		if (/^git::/i.test(template)) return { reason: t("Git templates are fetched during PDF builds. Choose a local copy to use this template in Live Preview.", "Git テンプレートは PDF を作成するときに取得します。ライブプレビューで使うにはローカルのコピーを選んでください。") };
		if (/^(?:https?:|ssh:|git:|git@)/i.test(template)) return { reason: t("pfPDF Git template sources start with git::. Choose a local directory for Live Preview.", "pfpdf の Git テンプレートの取得元は git:: で始まります。ライブプレビューではローカルのフォルダーを選んでください。") };
		const bundled = isValidTemplateValue(template);
		const root = bundled || slides ? await findTemplateRoot(command, cwd, files) : undefined;
		if ((bundled || slides) && !root) return { reason: t("Live Preview could not locate the installed pfpdf templates. Check the pfpdf command in settings.", "インストール済みの pfpdf テンプレートが見つかりません。設定で pfpdf コマンドを確認してください。") };
		const requested = bundled ? path.join(root!, template) : path.resolve(cwd, template);
		files.add(requested);
		const dir = await io.realpath(requested).catch(() => undefined);
		if (!dir || !(await io.stat(dir)).isDirectory()) return { reason: t("Template directory missing or unreadable: {path}", "テンプレートフォルダー「{path}」が見つからないか、読み取れません。", { path: requested }) };
		const roots = [bundled ? await io.realpath(root!) : dir];
		if (!bundled && selection.vaultRoot) {
			const vault = await io.realpath(selection.vaultRoot);
			if (inside(vault, dir)) roots.push(vault);
		}
		if (slides && !bundled) roots.push(await io.realpath(root!));
		const slideHtml = path.join(dir, "slides-template.html");
		if (slides) files.add(slideHtml);
		const prefix = slides && fs.existsSync(slideHtml) ? "slides-" : "";
		if (slides && !prefix) {
			const slideStyle = path.join(dir, "slides-style.css");
			files.add(slideStyle);
			if (fs.existsSync(slideStyle)) return { reason: t("slides-template.html is required when slides-style.css is present.", "slides-style.css を使うには slides-template.html が必要です。") };
		}
		const htmlPath = path.join(dir, prefix + "template.html");
		const canonicalHtml = await templateFile(htmlPath, roots, files);
		if (!canonicalHtml) return { reason: t("Template HTML missing or outside the allowed directories: {path}", "テンプレートの HTML ファイル「{path}」が見つからないか、許可されたフォルダーの外にあります。", { path: htmlPath }) };
		const head = await readTemplateMarkup(canonicalHtml, roots, files);
		const style = path.join(dir, prefix + "style.css");
		const paged = path.join(dir, prefix + "vivliostyle.css");
		files.add(paged);
		const sheets = [...(slides ? [path.join(root!, "slides.css")] : []), style];
		if (!prefix || fs.existsSync(paged)) sheets.push(paged);
		const css = [...await Promise.all(sheets.map(file => readStylesheet(file, roots, files))), head.css].join("\n");
		return { source: { html: head.html, css, key: fnv1aHash(head.html + "\0" + css) } };
	} catch (error) {
		return { reason: error instanceof Error ? error.message : t("Unable to read the selected template.", "選択したテンプレートを読み取れませんでした。") };
	}
}

/** One active template per pane. Watch parent directories to survive atomically replaced CSS files. */
export class PreviewTemplateCache {
	private key = "";
	private pending?: Promise<PreviewTemplateResolution>;
	private retry = false;
	private watchers: fs.FSWatcher[] = [];
	constructor(private readonly changed: () => void) {}

	resolve(selection: TemplateSelection): Promise<PreviewTemplateResolution> {
		const key = JSON.stringify([selection.command, selection.cwd, selection.vaultRoot, selection.template, selection.slides, selection.invalidReason]);
		if (key === this.key && this.pending && !this.retry) return this.pending;
		this.clear();
		this.key = key;
		const files = new Set<string>();
		const request = readPreviewTemplate(selection, files).then(result => {
			if (this.pending !== request) return result;
			this.retry = !result.source;
			const directories = new Map<string, Set<string>>();
			const matchName = (name: string) => process.platform === "win32" ? name.toLowerCase() : name;
			for (const file of files) {
				let child = file;
				let dir = path.dirname(child);
				// A new subdirectory can supply a previously missing import or image.
				while (dir !== child && !fs.existsSync(dir)) {
					child = dir;
					dir = path.dirname(dir);
				}
				const children = directories.get(dir) ?? new Set<string>();
				children.add(matchName(path.basename(child)));
				directories.set(dir, children);
			}
			for (const [dir, children] of directories) {
				try {
					const watcher = fs.watch(dir, { persistent: false }, (_event, name) => {
						if (this.pending !== request || (name && !children.has(matchName(name)))) return;
						this.clear();
						this.changed();
					});
					watcher.on("error", () => {
						if (this.pending === request) this.clear();
						watcher.close();
					});
					this.watchers.push(watcher);
				} catch { this.retry = true; }
			}
			return result;
		});
		this.pending = request;
		return request;
	}

	clear(): void {
		for (const watcher of this.watchers) watcher.close();
		this.watchers = [];
		this.key = "";
		this.pending = undefined;
		this.retry = false;
	}
}
