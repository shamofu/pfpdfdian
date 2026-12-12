// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../../src/i18n";
import { buildPreviewSrcdoc } from "../../src/preview/iframeBridge";
import { createSampleDoc } from "./iframeFixture";

/**
 * Mount a generated `srcdoc` HTML string inside a real child `<iframe>` in jsdom
 * so `iframe.contentWindow.parent === window` and scripts run in isolation.
 */
function mountSrcdocInIframe(srcdoc: string): {
	iframe: HTMLIFrameElement;
	win: Window;
	doc: Document;
} {
	const iframe = document.createElement("iframe");
	document.body.appendChild(iframe);
	const win = iframe.contentWindow!;
	const doc = iframe.contentDocument!;
	doc.open();
	doc.write(srcdoc);
	doc.close();
	return { iframe, win, doc };
}

describe("iframeBridge", () => {
	it("uses the interface language for preview messages and the document language for its HTML", () => {
		setLanguage("ja");
		try {
			const sample = { ...createSampleDoc(), lang: "en" };
			const { doc } = mountSrcdocInIframe(buildPreviewSrcdoc(sample, {
				enableScripts: false, allowExternalResources: false, instanceId: "language",
			}));
			expect(doc.documentElement.lang).toBe("en");
			expect(doc.title).toBe("Live Preview Test");
			expect(doc.body.textContent).toContain("First paragraph");
			expect(doc.querySelector('script[data-pfpdf-bridge="runtime"]')?.textContent)
				.toContain("テンプレートの本文の幅を取得できないため");
		} finally {
			setLanguage("en");
		}
	});

	afterEach(() => {
		document.head.innerHTML = "";
		document.body.innerHTML = "";
		vi.useRealTimers();
	});

	it("patches only the targeted [data-pfpdf-block-id] DOM node on pfpdf:patch without disturbing siblings", () => {
		const doc = createSampleDoc();
		const srcdoc = buildPreviewSrcdoc(doc, {
			enableScripts: false,
			allowExternalResources: false,
			instanceId: "inst-patch",
		});

		const { win, doc: iframeDoc } = mountSrcdocInIframe(srcdoc);
		const container = iframeDoc.getElementById("pfpdf-blocks");
		expect(container).not.toBeNull();
		expect(container!.children.length).toBe(3);

		const siblingBefore = container!.children[0];
		const siblingAfter = container!.children[2];
		const customMarker = "untouched-state";
		(siblingBefore as HTMLElement).dataset.keep = customMarker;
		(siblingAfter as HTMLElement).dataset.keep = customMarker;

		// Patch with mismatched instanceId must be ignored
		win.dispatchEvent(
			new MessageEvent("message", {
				data: {
					type: "pfpdf:patch",
					instanceId: "wrong-instance",
					ops: [
						{
							type: "replace",
							index: 1,
							block: {
								id: "blk-1",
								sourceFile: "note.md",
								startLine: 3,
								endLine: 3,
								html: "<p>Should not apply</p>",
								hash: "h-wrong",
								hasScriptOrStyle: false,
							},
						},
					],
				},
			}),
		);
		expect(container!.children[1].textContent).toBe("Second paragraph");

		// Valid replace patch targeting blk-1
		win.dispatchEvent(
			new MessageEvent("message", {
				data: {
					type: "pfpdf:patch",
					instanceId: "inst-patch",
					ops: [
						{
							type: "replace",
							index: 1,
							block: {
								id: "blk-1",
								sourceFile: "note.md",
								startLine: 3,
								endLine: 4,
								html: '<div class="pfpdf-block" data-pfpdf-block-id="blk-1" data-source-file="note.md" data-source-line="3" data-source-line-end="4"><p>Updated second paragraph</p></div>',
								hash: "h1-updated",
								hasScriptOrStyle: false,
							},
						},
					],
				},
			}),
		);

		expect(container!.children.length).toBe(3);
		expect(container!.children[0]).toBe(siblingBefore);
		expect(container!.children[2]).toBe(siblingAfter);
		expect((container!.children[0] as HTMLElement).dataset.keep).toBe(customMarker);
		expect((container!.children[2] as HTMLElement).dataset.keep).toBe(customMarker);
		expect(container!.children[1].textContent).toBe("Updated second paragraph");
		expect(container!.children[1].getAttribute("data-source-line-end")).toBe("4");

		// Insert + remove ops preserve siblings
		win.dispatchEvent(
			new MessageEvent("message", {
				data: {
					type: "pfpdf:patch",
					instanceId: "inst-patch",
					ops: [
						{
							type: "insert",
							index: 1,
							block: {
								id: "blk-inserted",
								sourceFile: "note.md",
								startLine: 2,
								endLine: 2,
								html: "<p>Inserted</p>",
								hash: "h-ins",
								hasScriptOrStyle: false,
							},
						},
						{
							type: "remove",
							index: 2,
						},
					],
				},
			}),
		);

		expect(container!.children.length).toBe(3);
		expect(container!.children[0]).toBe(siblingBefore);
		expect(container!.children[2]).toBe(siblingAfter);
		expect(container!.children[1].getAttribute("data-pfpdf-block-id")).toBe(
			"blk-inserted",
		);
		expect(container!.children[1].textContent).toBe("Inserted");
	});

	it("emits inverse-sync on dblclick and Ctrl/Cmd+Click and forwards console logs to parent", async () => {
		const posted: unknown[] = [];
		const onMessage = (ev: MessageEvent) => {
			posted.push(ev.data);
		};
		window.addEventListener("message", onMessage);

		try {
			const doc = createSampleDoc();
			doc.blocks[2].html =
				'<div class="pfpdf-block" data-pfpdf-block-id="blk-2" data-source-file="note.md" data-source-line="5" data-source-line-end="6"><div id="target"></div><script>document.getElementById("target").textContent = "from-js"; console.log("hello", 42);</script></div>';
			const srcdoc = buildPreviewSrcdoc(doc, {
				enableScripts: true,
				allowExternalResources: false,
				instanceId: "inst-sync",
			});

			const { doc: iframeDoc } = mountSrcdocInIframe(srcdoc);

			// User script ran when enableScripts is true
			expect(iframeDoc.getElementById("target")?.textContent).toBe("from-js");

			// Trigger dblclick inverse-sync on second block
			const p = iframeDoc.querySelector('[data-pfpdf-block-id="blk-1"] p');
			expect(p).not.toBeNull();
			p!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));

			// Trigger Ctrl+Click inverse-sync on first block
			const p0 = iframeDoc.querySelector('[data-pfpdf-block-id="blk-0"] p');
			p0!.dispatchEvent(
				new MouseEvent("click", { bubbles: true, ctrlKey: true }),
			);

			// jsdom delivers postMessage asynchronously on macrotask queue
			await new Promise((resolve) => setTimeout(resolve, 10));

			expect(
				posted.some(
					(m) =>
						typeof m === "object" &&
						m !== null &&
						(m as Record<string, unknown>).type === "pfpdf:console" &&
						(m as Record<string, unknown>).instanceId === "inst-sync" &&
						(m as Record<string, unknown>).message === "hello 42",
				),
			).toBe(true);

			expect(
				posted.some(
					(m) =>
						typeof m === "object" &&
						m !== null &&
						(m as Record<string, unknown>).type === "pfpdf:inverse-sync" &&
						(m as Record<string, unknown>).instanceId === "inst-sync" &&
						(m as Record<string, unknown>).filePath === "note.md" &&
						(m as Record<string, unknown>).line === 3,
				),
			).toBe(true);

			expect(
				posted.some(
					(m) =>
						typeof m === "object" &&
						m !== null &&
						(m as Record<string, unknown>).type === "pfpdf:inverse-sync" &&
						(m as Record<string, unknown>).instanceId === "inst-sync" &&
						(m as Record<string, unknown>).filePath === "note.md" &&
						(m as Record<string, unknown>).line === 1,
				),
			).toBe(true);
		} finally {
			window.removeEventListener("message", onMessage);
		}
	});
});
