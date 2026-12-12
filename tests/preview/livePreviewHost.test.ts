// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InlinedPreviewDocument } from "../../src/preview/assetInliner";
import { LivePreviewHost } from "../../src/preview/livePreviewHost";
import { createSampleDoc } from "./iframeFixture";

function createInlinedDoc(
	overrides: Partial<InlinedPreviewDocument> = {},
): InlinedPreviewDocument {
	const base = createSampleDoc();
	return {
		...base,
		shellHash: "shell-1",
		effectiveShellHash: "eff-shell-1",
		binaryAssetHash: "images-1",
		pageSize: "A4",
		diagnostics: [],
		hasScripts: true,
		watchedLocalAssets: [],
		blockedExternalResources: [],
		...overrides,
	};
}

describe("LivePreviewHost", () => {
	afterEach(() => {
		document.body.innerHTML = "";
		vi.useRealTimers();
	});

	it("applies a pending edit once when the script setting changes", () => {
		vi.useFakeTimers();
		const host = new LivePreviewHost({
			container: document.body, enableScripts: true, allowExternalResources: false,
			liveDebounceMs: 50, scriptDebounceMs: 250,
		});
		try {
			const frame = host.getIframe();
			host.update(createInlinedDoc());
			expect(frame.srcdoc).toContain("from-js");
			host.update(createInlinedDoc({ title: "Pending edit" }), { forceFullReload: true });

			host.setOptions({ enableScripts: false });
			const disabled = frame.srcdoc;
			expect(disabled).toContain("Pending edit");
			expect(disabled).not.toContain("from-js");
			vi.advanceTimersByTime(250);
			expect(frame.srcdoc).toBe(disabled);

			host.rerunScripts();
			expect(frame.srcdoc).not.toContain("from-js");
			host.setOptions({ enableScripts: true });
			expect(frame.srcdoc).toContain("from-js");
		} finally {
			host.destroy();
		}
	});

	it("cannot replay a removed document or its queued edit when scripts are enabled again", () => {
		vi.useFakeTimers();
		const host = new LivePreviewHost({
			container: document.body, enableScripts: false, allowExternalResources: false,
			liveDebounceMs: 50, scriptDebounceMs: 250,
		});
		try {
			const frame = host.getIframe();
			host.update(createInlinedDoc());
			host.update(createInlinedDoc({ title: "Queued edit" }), { forceFullReload: true });
			host.clearDocument();
			host.setOptions({ enableScripts: true });
			host.rerunScripts();
			vi.advanceTimersByTime(250);
			expect(frame.srcdoc).toBe("");
			expect(host.getLastDocument()).toBeNull();

			host.update(createInlinedDoc({ title: "New note" }));
			expect(frame.srcdoc).toContain("New note");
			expect(frame.srcdoc).toContain("from-js");
		} finally {
			host.destroy();
		}
	});

	it("applies the same script policy to initial HTML and outgoing block patches", () => {
		const container = document.body.appendChild(document.createElement("div"));
		const host = new LivePreviewHost({
			container, enableScripts: false, allowExternalResources: false,
			liveDebounceMs: 0, scriptDebounceMs: 0,
		});
		try {
			const markup = '<textarea><script>example</script></textarea><template><script type="application/json">{}</script></template>';
			const doc = createInlinedDoc();
			doc.blocks[0] = { ...doc.blocks[0], html: markup };
			host.update(doc);
			const frame = host.getIframe();
			const page = new DOMParser().parseFromString(frame.srcdoc, "text/html");
			const initial = page.querySelector('[data-pfpdf-block-id="blk-0"]')!;
			expect(initial.querySelector("textarea")?.value).toBe("<script>example</script>");
			expect(initial.querySelector("template")?.content.querySelector("script")).toBeNull();
			const id = /var INSTANCE_ID = "([^"]+)";/.exec(frame.srcdoc)![1];
			window.dispatchEvent(new MessageEvent("message", {
				origin: "null", source: frame.contentWindow, data: { type: "pfpdf:ready", instanceId: id },
			}));
			const post = vi.spyOn(frame.contentWindow!, "postMessage");
			const block = { ...doc.blocks[0], html: markup + "<p>Updated</p>", hash: "updated" };
			host.update({ ...doc, blocks: [block, ...doc.blocks.slice(1)] }, { immediate: true });
			expect(post).toHaveBeenCalledWith(expect.objectContaining({
				type: "pfpdf:patch", ops: [expect.objectContaining({ block: expect.objectContaining({
					html: initial.innerHTML + "<p>Updated</p>",
				}) })],
			}), "*");
		} finally {
			host.destroy();
		}
	});

	it("applies zoom and page navigation without reloading the iframe", () => {
		const container = document.body.appendChild(document.createElement("div"));
		const onPageState = vi.fn();
		const host = new LivePreviewHost({
			container, enableScripts: true, allowExternalResources: false,
			liveDebounceMs: 0, scriptDebounceMs: 0, onPageState,
		});
		host.update(createInlinedDoc());
		const frame = host.getIframe();
		const srcdoc = frame.srcdoc;
		const instanceId = /var INSTANCE_ID = "([^"]+)";/.exec(srcdoc)![1];
		const send = (data: object) => window.dispatchEvent(new MessageEvent("message", {
			source: frame.contentWindow, origin: "null", data: { ...data, instanceId },
		}));
		const post = vi.spyOn(frame.contentWindow!, "postMessage");
		host.setZoom(0.5);
		host.jumpToPage(3);
		expect(post).not.toHaveBeenCalled();
		send({ type: "pfpdf:ready" });
		expect(post).toHaveBeenCalledWith({ type: "pfpdf:zoom", instanceId, mode: 0.5 }, "*");
		expect(post).toHaveBeenCalledWith({ type: "pfpdf:jump-page", instanceId, page: 3 }, "*");
		send({ type: "pfpdf:page-state", currentPage: 3, pageCount: 6, effectiveScale: 0.5 });
		expect(onPageState).toHaveBeenCalledWith({ currentPage: 3, pageCount: 6, effectiveScale: 0.5 });
		send({ type: "pfpdf:page-state", currentPage: 99, pageCount: 6, effectiveScale: 0.5 });
		expect(onPageState).toHaveBeenCalledTimes(1);
		expect(frame.srcdoc).toBe(srcdoc);
		host.destroy();
	});

	it("creates sandbox='allow-scripts' iframe WITHOUT allow-same-origin and validates message origin/source/instanceId", () => {
		const container = document.createElement("div");
		document.body.appendChild(container);

		const onConsole = vi.fn();
		const onInverseSync = vi.fn();
		const onReady = vi.fn();

		const host = new LivePreviewHost({
			container,
			enableScripts: true,
			allowExternalResources: false,
			liveDebounceMs: 50,
			scriptDebounceMs: 250,
			onConsole,
			onInverseSync,
			onReady,
		});

		const iframe = host.getIframe();
		expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
		expect(iframe.getAttribute("sandbox")).not.toContain("allow-same-origin");

		const doc = createInlinedDoc();
		host.update(doc);

		const match = /var INSTANCE_ID = "([^"]+)";/.exec(iframe.srcdoc);
		expect(match).not.toBeNull();
		const instanceId = match![1];

		// Reject message with bad origin (non-opaque)
		window.dispatchEvent(
			new MessageEvent("message", {
				origin: "https://evil.example",
				source: iframe.contentWindow,
				data: {
					type: "pfpdf:console",
					instanceId,
					level: "log",
					message: "spoofed origin",
					timestamp: 1,
				},
			}),
		);
		expect(onConsole).not.toHaveBeenCalled();

		// Reject message with wrong source
		window.dispatchEvent(
			new MessageEvent("message", {
				origin: "null",
				source: window,
				data: {
					type: "pfpdf:console",
					instanceId,
					level: "log",
					message: "spoofed source",
					timestamp: 1,
				},
			}),
		);
		expect(onConsole).not.toHaveBeenCalled();

		// Reject message with wrong instanceId
		window.dispatchEvent(
			new MessageEvent("message", {
				origin: "null",
				source: iframe.contentWindow,
				data: {
					type: "pfpdf:console",
					instanceId: "wrong-id",
					level: "log",
					message: "spoofed id",
					timestamp: 1,
				},
			}),
		);
		expect(onConsole).not.toHaveBeenCalled();

		// Accept valid opaque-origin message from iframe with matching instanceId
		window.dispatchEvent(
			new MessageEvent("message", {
				origin: "null",
				source: iframe.contentWindow,
				data: {
					type: "pfpdf:ready",
					instanceId,
				},
			}),
		);
		expect(onReady).toHaveBeenCalledTimes(1);

		window.dispatchEvent(
			new MessageEvent("message", {
				origin: "null",
				source: iframe.contentWindow,
				data: {
					type: "pfpdf:console",
					instanceId,
					level: "log",
					message: "legit log",
					timestamp: 123,
				},
			}),
		);
		expect(onConsole).toHaveBeenCalledWith({
			level: "log",
			message: "legit log",
			timestamp: 123,
		});

		window.dispatchEvent(
			new MessageEvent("message", {
				origin: "null",
				source: iframe.contentWindow,
				data: {
					type: "pfpdf:inverse-sync",
					instanceId,
					filePath: "note.md",
					line: 3,
				},
			}),
		);
		expect(onInverseSync).toHaveBeenCalledWith({ filePath: "note.md", line: 3 });

		host.destroy();
		expect(container.querySelector("iframe")).toBeNull();
	});

	it("applies dual debounce (liveDebounceMs for patch vs scriptDebounceMs for full reload) and restores scroll on reload", () => {
		vi.useFakeTimers();
		const container = document.createElement("div");
		document.body.appendChild(container);

		const host = new LivePreviewHost({
			container,
			enableScripts: true,
			allowExternalResources: false,
			liveDebounceMs: 50,
			scriptDebounceMs: 250,
		});

		const iframe = host.getIframe();
		const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage");

		const doc1 = createInlinedDoc();
		host.update(doc1);
		const id1 = /var INSTANCE_ID = "([^"]+)";/.exec(iframe.srcdoc)![1];

		// Mark iframe ready and record scroll state
		window.dispatchEvent(
			new MessageEvent("message", {
				origin: "null",
				source: iframe.contentWindow,
				data: { type: "pfpdf:ready", instanceId: id1 },
			}),
		);
		window.dispatchEvent(
			new MessageEvent("message", {
				origin: "null",
				source: iframe.contentWindow,
				data: {
					type: "pfpdf:scroll-state",
					instanceId: id1,
					scrollTop: 320,
					scrollRatio: 0.4,
					sourceFile: "note.md",
					sourceLine: 3,
				},
			}),
		);

		// 1. Plain paragraph edit -> uses liveDebounceMs (50ms) and sends pfpdf:patch
		const doc2 = createInlinedDoc({
			blocks: [
				doc1.blocks[0],
				{
					...doc1.blocks[1],
					html: '<div class="pfpdf-block" data-pfpdf-block-id="blk-1" data-source-file="note.md" data-source-line="3" data-source-line-end="3"><p>Edited</p></div>',
					hash: "h1-edited",
				},
				doc1.blocks[2],
			],
		});
		host.update(doc2);
		vi.advanceTimersByTime(49);
		expect(postSpy).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(postSpy).toHaveBeenCalledWith(
			expect.objectContaining({ type: "pfpdf:patch", instanceId: id1 }),
			"*",
		);

		// 2. Shell/script change -> uses scriptDebounceMs (250ms) and reloads srcdoc
		const prevSrcdoc = iframe.srcdoc;
		const doc3 = createInlinedDoc({ effectiveShellHash: "eff-shell-2" });
		host.update(doc3);
		vi.advanceTimersByTime(249);
		expect(iframe.srcdoc).toBe(prevSrcdoc);
		vi.advanceTimersByTime(1);
		expect(iframe.srcdoc).not.toBe(prevSrcdoc);

		const id2 = /var INSTANCE_ID = "([^"]+)";/.exec(iframe.srcdoc)![1];
		expect(id2).not.toBe(id1);

		// Once reloaded iframe signals pfpdf:ready, host posts pfpdf:restore-scroll
		postSpy.mockClear();
		window.dispatchEvent(
			new MessageEvent("message", {
				origin: "null",
				source: iframe.contentWindow,
				data: { type: "pfpdf:ready", instanceId: id2 },
			}),
		);
		expect(postSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				type: "pfpdf:restore-scroll",
				instanceId: id2,
				scrollTop: 320,
				sourceFile: "note.md",
				sourceLine: 3,
			}),
			"*",
		);

		host.destroy();
	});
});
