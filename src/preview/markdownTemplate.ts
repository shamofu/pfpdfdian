import { createHtmlElement } from "../core/dom";
import { t } from "../i18n";
import type { CollectedDocument } from "../core/collector";
import { DEFAULT_PFPDF_DIRECTION } from "../core/frontmatterPresets";
import type { HeadingItem } from "./markdownBlocks";
import type { PreviewTemplateSource } from "./templateSource";
import { inlineStylesFromHead } from "./templateStyles";

export const TITLE_LINE_BREAK = /<br\s*\/?>/gi;

function setTextLines(element: Element, lines: string[]): void {
	const markup = element.ownerDocument;
	element.replaceChildren();
	for (const [i, line] of lines.entries()) {
		if (i > 0) element.append(createHtmlElement(markup, "br"));
		element.append(line);
	}
}

function createTemplateToc(markup: Document, headings: HeadingItem[], title: string): HTMLElement {
	const nav = createHtmlElement(markup, "nav");
	nav.className = "pfpdf-toc";
	nav.setAttribute("role", "doc-toc");
	const heading = createHtmlElement(markup, "h2");
	heading.className = "pfpdf-toc-title";
	heading.textContent = title;
	const list = createHtmlElement(markup, "ol");
	for (const { id, text } of headings) {
		const item = createHtmlElement(markup, "li");
		const link = createHtmlElement(markup, "a");
		link.setAttribute("href", `#${id}`);
		link.textContent = text;
		item.append(link);
		list.append(item);
	}
	nav.append(heading, list);
	return nav;
}

const slotNames = new Set(["content", "cover", "title", "subtitle", "author", "series", "date", "confidential", "toc", "logo"]);

function templateSlots(markup: Document) {
	const slots = new Map<string, HTMLElement>();
	for (const element of markup.querySelectorAll<HTMLElement>("[data-pfpdf-slot]")) {
		const name = element.getAttribute("data-pfpdf-slot") ?? "";
		if (!slotNames.has(name)) throw new Error(t("Unknown template slot “{name}”.", "テンプレートに未対応のスロット「{name}」があります。", { name }));
		if (slots.has(name)) throw new Error(t('Duplicate data-pfpdf-slot="{name}".', 'テンプレートの data-pfpdf-slot="{name}" が重複しています。', { name }));
		slots.set(name, element);
	}
	const logo = slots.get("logo");
	if (logo && logo.localName !== "img") throw new Error(t("The logo slot must be an <img> element.", "logo スロットには <img> 要素を指定してください。"));
	const cover = slots.get("cover");
	if (cover && (cover === markup.body || !markup.body.contains(cover))) {
		throw new Error(t("Place the cover slot inside the body.", "cover スロットを body の内側に配置してください。"));
	}
	if (cover?.contains(slots.get("toc") ?? null)) {
		throw new Error(t("The cover slot cannot contain the toc slot.", "cover スロットの外に toc スロットを配置してください。"));
	}
	return slots;
}

/** Hydrate the same template slots pfpdf uses, leaving a hole for patched blocks. */
export function prepareTemplateShell(
	source: PreviewTemplateSource,
	doc: CollectedDocument,
	headings: HeadingItem[],
	options: { cover?: boolean; toc?: boolean },
	title: string,
): { html: string; inlineCss: string } | undefined {
	if (!source.html || typeof DOMParser === "undefined") return;
	const markup = new DOMParser().parseFromString(source.html, "text/html");
	const slots = templateSlots(markup);
	const content = slots.get("content");
	if (!content || !markup.body.contains(content) || content.parentElement?.closest("[data-pfpdf-slot]") ||
		content.closest("template, textarea, select, title, script, style, iframe, noscript, xmp, noembed, noframes, plaintext")) return;
	const fields = doc.frontMatter.fields;
	const hasCover = options.cover ?? doc.frontMatter.data.cover !== false;
	const body = markup.body;
	const slides = doc.frontMatter.data.slides === true;
	if (slides) {
		body.setAttribute("data-pfpdf-slides", "");
		slots.get("cover")?.setAttribute("data-pfpdf-slide", "title");
	}
	if (fields.confidential) body.setAttribute("data-pfpdf-confidential", "");
	body.classList.add(hasCover ? "pfpdf-has-cover" : "pfpdf-no-cover");
	if (!hasCover) slots.get("cover")?.remove();
	const epoch = typeof process !== "undefined" ? process.env?.SOURCE_DATE_EPOCH : undefined;
	const utc = epoch !== undefined && /^\d+$/.test(epoch) && Number.isFinite(new Date(Number(epoch) * 1000).getTime());
	const now = utc ? new Date(Number(epoch) * 1000) : new Date();
	const year = utc ? now.getUTCFullYear() : now.getFullYear();
	const month = 1 + (utc ? now.getUTCMonth() : now.getMonth());
	const day = utc ? now.getUTCDate() : now.getDate();
	const japanese = /^ja(?:-|$)/i.test(fields.lang || (/[\u3040-\u30ff\u3400-\u9fff]/.test(doc.combinedMarkdown) ? "ja" : "en"));
	const date = japanese ? `${year} 年 ${month} 月 ${day} 日` : `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
	const metadata: Record<string, string | undefined> = {
		title, series: fields.series, date: fields.date || date,
		subtitle: typeof doc.frontMatter.data.subtitle === "string" ? doc.frontMatter.data.subtitle : undefined,
		confidential: fields.confidential ? "Confidential" : undefined,
	};
	for (const [name, value] of Object.entries(metadata)) {
		const el = slots.get(name);
		if (!el) continue;
		if (value) setTextLines(el, value.split(TITLE_LINE_BREAK));
		else el.remove();
	}
	const author = slots.get("author");
	if (author) {
		const raw = doc.frontMatter.data.author;
		const names = (Array.isArray(raw) ? raw : [raw]).filter((n): n is string => typeof n === "string" && !!n.trim());
		if (names.length) {
			author.classList.add("pfpdf-authors");
			author.replaceChildren();
			for (const [i, name] of names.entries()) {
				if (i > 0) author.append(", ");
				const span = createHtmlElement(markup, "span");
				span.className = "pfpdf-author";
				setTextLines(span, name.trim().split(/\r?\n/));
				author.append(span);
			}
		} else author.remove();
	}
	const logo = slots.get("logo");
	if (logo) {
		if (typeof fields.logo === "string" && fields.logo) logo.setAttribute("src", fields.logo);
		else if (fields.logo === false || !logo.getAttribute("src")) logo.remove();
	}
	const toc = slots.get("toc");
	if ((options.toc ?? fields.toc ?? true) && headings.length) {
		const nav = createTemplateToc(markup, headings, japanese ? "目次" : "Table of Contents");
		if (toc) toc.replaceChildren(nav);
		else content.before(nav);
	} else toc?.remove();
	if (!body.contains(content)) return;
	content.replaceChildren(markup.createComment("pfpdfdian-live-content"));
	const shell = createHtmlElement(markup, "div");
	const surface = createHtmlElement(markup, "div");
	for (const attribute of markup.documentElement.attributes) shell.setAttribute(attribute.name, attribute.value);
	for (const attribute of body.attributes) surface.setAttribute(attribute.name, attribute.value);
	shell.setAttribute("data-pfpdf-template-html", "");
	surface.setAttribute("data-pfpdf-template-body", "");
	shell.setAttribute("dir", fields.dir ?? DEFAULT_PFPDF_DIRECTION);
	shell.setAttribute("lang", fields.lang ?? "ja");
	while (body.firstChild) surface.appendChild(body.firstChild);
	shell.appendChild(surface);
	const inlineCss = inlineStylesFromHead(markup);
	return { html: shell.outerHTML, inlineCss };
}
