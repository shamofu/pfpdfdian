// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { createHtmlElement } from "../../src/core/dom";

it("uses the element factory of the target window and supports detached template documents", () => {
	const frame = document.body.appendChild(document.createElement("iframe"));
	try {
		const doc = frame.contentDocument!;
		const createEl = vi.fn((tag: string) => doc.createElement(tag));
		Object.defineProperty(frame.contentWindow, "createEl", { value: createEl });
		const button = createHtmlElement(doc, "button");
		expect(createEl).toHaveBeenCalledWith("button");
		expect(button.ownerDocument).toBe(doc);

		const template = new DOMParser().parseFromString("<main></main>", "text/html");
		expect(template.defaultView).toBeNull();
		expect(createHtmlElement(template, "span").ownerDocument).toBe(template);
	} finally {
		frame.remove();
	}
});
