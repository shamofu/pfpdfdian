export function createHtmlElement<K extends keyof HTMLElementTagNameMap>(
	doc: Document,
	tag: K,
): HTMLElementTagNameMap[K] {
	// DOMParser documents have no window, and sandboxed preview windows have no Obsidian element factory.
	return doc.defaultView?.createEl?.(tag) ?? doc.createElement(tag);
}
