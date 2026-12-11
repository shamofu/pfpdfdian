export function createHtmlElement<K extends keyof HTMLElementTagNameMap>(
	doc: Document,
	tag: K,
): HTMLElementTagNameMap[K] {
	// Detached template documents have no window. Standalone preview windows use the native DOM.
	return doc.defaultView?.createEl?.(tag) ?? doc.createElement(tag);
}
