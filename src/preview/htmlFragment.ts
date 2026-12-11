import { createHtmlElement } from "../core/dom";

/** Template contents stay in an inert document until the iframe receives the serialized HTML. */
export function parsePreviewFragment(html: string): HTMLTemplateElement {
	const inertDocument = createHtmlElement(document, "template").content.ownerDocument;
	const template = createHtmlElement(inertDocument, "template");
	const range = inertDocument.createRange();
	range.selectNodeContents(template);
	// eslint-disable-next-line no-unsanitized/method -- The fragment's context is an inert template document with no browsing context.
	template.content.append(range.createContextualFragment(html));
	return template;
}

/** Template contents live in separate fragments and are skipped by ordinary selectors. */
export function* previewElements(root: DocumentFragment, selector: string): Generator<Element> {
	for (const element of root.querySelectorAll(selector + ", template")) {
		if (element.localName === "template") {
			const content = (element as HTMLTemplateElement).content;
			if (content) yield* previewElements(content, selector);
		} else {
			yield element;
		}
	}
}
