import { createHtmlElement } from "../core/dom";
import type { CollectedDocument } from "../core/collector";
import { DEFAULT_PFPDF_DIRECTION } from "../core/frontmatterPresets";
import type { HeadingItem } from "./markdownBlocks";
import { escapeHtml, escapeHtmlAttr } from "./markdownHtml";
import type { PreviewTemplateSource } from "./templateSource";
import { inlineStylesFromHead } from "./templateStyles";

export const TITLE_LINE_BREAK = /<br\s*\/?>/gi;

/**
 * Escapes HTML in `title` while allowing `<br>`, `<br/>`, and `<br />`.
 */
function formatTitleHtml(title: string): string {
	return title
		.split(TITLE_LINE_BREAK)
		.map((segment) => escapeHtml(segment))
		.join("<br>");
}

export function buildHeaderHtml(
	doc: CollectedDocument,
	resolvedTemplate: string,
	headings: HeadingItem[],
): string {
	const fields = doc.frontMatter.fields;
	const parts: string[] = [];

	if (fields.confidential === true) {
		parts.push('<div class="pfpdf-confidential-badge">CONFIDENTIAL</div>');
	}

	const hasCoverMeta = Boolean(
		fields.title ||
			fields.author ||
			fields.date ||
			fields.series ||
			(typeof fields.logo === "string" && fields.logo.trim().length > 0),
	);

	if (hasCoverMeta) {
		if (resolvedTemplate === "compact") {
			const metaParts: string[] = [];
			if (fields.author) {
				metaParts.push(`<span>${escapeHtml(fields.author)}</span>`);
			}
			if (fields.date) {
				metaParts.push(`<span>${escapeHtml(fields.date)}</span>`);
			}
			const titlePart = fields.title
				? `<h1 class="pfpdf-compact-title">${formatTitleHtml(fields.title)}</h1>`
				: "";
			const metaHtml =
				metaParts.length > 0
					? `<div class="pfpdf-compact-meta">${metaParts.join(" · ")}</div>`
					: "";
			parts.push(
				`<div class="pfpdf-compact-header">${titlePart}${metaHtml}</div>`,
			);
		} else {
			const coverParts: string[] = [];
			if (typeof fields.logo === "string" && fields.logo.trim().length > 0) {
				coverParts.push(
					`<img class="pfpdf-cover-logo" src="${escapeHtmlAttr(fields.logo.trim())}" alt="Logo">`,
				);
			}
			if (fields.series) {
				coverParts.push(
					`<p class="pfpdf-cover-series">${escapeHtml(fields.series)}</p>`,
				);
			}
			if (fields.title) {
				coverParts.push(
					`<h1 class="pfpdf-cover-title">${formatTitleHtml(fields.title)}</h1>`,
				);
			}
			const metaItems: string[] = [];
			if (fields.author) {
				metaItems.push(
					`<span class="pfpdf-cover-author">${escapeHtml(fields.author)}</span>`,
				);
			}
			if (fields.date) {
				metaItems.push(
					`<span class="pfpdf-cover-date">${escapeHtml(fields.date)}</span>`,
				);
			}
			if (metaItems.length > 0) {
				coverParts.push(
					`<div class="pfpdf-cover-meta">${metaItems.join("")}</div>`,
				);
			}
			parts.push(`<section class="pfpdf-cover">${coverParts.join("\n")}</section>`);
		}
	}

	const tocEnabled =
		fields.toc === true ||
		(fields.toc === undefined && doc.frontMatter.hasFrontMatter);

	if (tocEnabled && headings.length > 0) {
		const tocItems = headings
			.map((h) => {
				const clampedLevel = Math.max(1, Math.min(4, h.level));
				return `<li class="pfpdf-toc-item pfpdf-toc-level-${clampedLevel}"><a href="#${escapeHtmlAttr(h.id)}">${escapeHtml(h.text)}</a></li>`;
			})
			.join("\n");
		parts.push(
			`<nav class="pfpdf-toc" aria-label="Table of Contents"><h2 class="pfpdf-toc-title">Table of Contents</h2><ul class="pfpdf-toc-list">${tocItems}</ul></nav>`,
		);
	}

	return parts.join("\n");
}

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
	const content = markup.querySelector<HTMLElement>('[data-pfpdf-slot="content"]');
	if (!content || !markup.body.contains(content)) return;
	const fields = doc.frontMatter.fields;
	const hasCover = options.cover ?? doc.frontMatter.data.cover !== false;
	const slots = (name: string) => markup.querySelector<HTMLElement>(`[data-pfpdf-slot="${name}"]`);
	const body = markup.body;
	const slides = doc.frontMatter.data.slides === true;
	if (slides) {
		body.setAttribute("data-pfpdf-slides", "");
		slots("cover")?.setAttribute("data-pfpdf-slide", "title");
	}
	if (fields.confidential) body.setAttribute("data-pfpdf-confidential", "");
	body.classList.add(hasCover ? "pfpdf-has-cover" : "pfpdf-no-cover");
	if (!hasCover) slots("cover")?.remove();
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
		const el = slots(name);
		if (!el) continue;
		if (value) setTextLines(el, value.split(TITLE_LINE_BREAK));
		else el.remove();
	}
	const author = slots("author");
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
	const logo = slots("logo");
	if (logo) {
		if (typeof fields.logo === "string" && fields.logo) logo.setAttribute("src", fields.logo);
		else if (fields.logo === false || !logo.getAttribute("src")) logo.remove();
	}
	const toc = slots("toc");
	if ((options.toc ?? fields.toc ?? true) && headings.length) {
		const nav = createTemplateToc(markup, headings, japanese ? "目次" : "Table of Contents");
		if (toc) toc.replaceChildren(nav);
		else content.before(nav);
	} else toc?.remove();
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
