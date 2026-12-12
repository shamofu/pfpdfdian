// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../../src/i18n";
import type { InlinedPreviewDocument } from "../../src/preview/assetInliner";
import {
	buildPreviewSrcdoc,
	stripUserScripts,
	type PreviewBridgeDocument,
} from "../../src/preview/iframeBridge";
import { LivePreviewHost } from "../../src/preview/livePreviewHost";

function createSampleDoc(): PreviewBridgeDocument {
	return {
		lang: "ja",
		dir: "auto",
		title: "Live Preview Test",
		templateCss: "body { color: #111; }",
		headerHtml: '<section class="pfpdf-cover"><h1>Live Preview Test</h1></section>',
		blocks: [
			{
				id: "blk-0",
				sourceFile: "note.md",
				startLine: 1,
				endLine: 1,
				html: '<div class="pfpdf-block" data-pfpdf-block-id="blk-0" data-source-file="note.md" data-source-line="1" data-source-line-end="1"><p>First paragraph</p></div>',
				hash: "h0",
				hasScriptOrStyle: false,
			},
			{
				id: "blk-1",
				sourceFile: "note.md",
				startLine: 3,
				endLine: 3,
				html: '<div class="pfpdf-block" data-pfpdf-block-id="blk-1" data-source-file="note.md" data-source-line="3" data-source-line-end="3"><p>Second paragraph</p></div>',
				hash: "h1",
				hasScriptOrStyle: false,
			},
			{
				id: "blk-2",
				sourceFile: "note.md",
				startLine: 5,
				endLine: 6,
				html: '<div class="pfpdf-block" data-pfpdf-block-id="blk-2" data-source-file="note.md" data-source-line="5" data-source-line-end="6"><div id="target"></div><script>document.getElementById("target").textContent = "from-js";</script></div>',
				hash: "h2",
				hasScriptOrStyle: true,
			},
		],
		footerHtml: "",
	};
}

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

	it("injects strict offline CSP when allowExternalResources is false and permits https: when true", () => {
		const doc = createSampleDoc();
		const offlineSrcdoc = buildPreviewSrcdoc(doc, {
			enableScripts: true,
			allowExternalResources: false,
			instanceId: "inst-1",
		});
		expect(offlineSrcdoc).toContain("default-src 'none'; script-src 'unsafe-inline';");
		expect(offlineSrcdoc).toContain("connect-src 'none';");

		const externalSrcdoc = buildPreviewSrcdoc(doc, {
			enableScripts: true,
			allowExternalResources: true,
			instanceId: "inst-2",
		});
		expect(externalSrcdoc).toContain("default-src 'none'; script-src 'unsafe-inline' https:;");
		expect(externalSrcdoc).toContain("connect-src https:;");
		expect(externalSrcdoc).toContain("var WAIT_FOR_LOAD = true;");
	});

	it.each([false, true])("authorizes only its own bridges when scripts are disabled (external resources: %s)", allowExternalResources => {
		const options = { enableScripts: false, allowExternalResources, instanceId: "same-instance" };
		const doc = createSampleDoc();
		const render = () => new DOMParser().parseFromString(buildPreviewSrcdoc(doc, options), "text/html");
		const page = render();
		const head = page.querySelector<HTMLScriptElement>('script[data-pfpdf-bridge="head"]');
		const nonce = head!.nonce;
		expect(nonce).toMatch(/^[a-zA-Z0-9+/]{22}==$/);
		expect(page.querySelectorAll("[nonce]")).toHaveLength(2);
		expect(page.querySelector<HTMLScriptElement>('script[data-pfpdf-bridge="runtime"]')?.nonce).toBe(nonce);
		expect(render().querySelector<HTMLScriptElement>("script[nonce]")?.nonce).not.toBe(nonce);
		const csp = page.querySelector<HTMLMetaElement>('meta[http-equiv="Content-Security-Policy"]')!.content;
		expect(csp).toContain(`script-src 'nonce-${nonce}'; script-src-attr 'none';`);
		expect(csp).toContain(allowExternalResources ? "img-src data: blob: https:;" : "img-src data: blob:;");
	});

	it("strips user <script> tags when enableScripts is false while preserving bridge scripts and escaped code", () => {
		const doc = createSampleDoc();
		doc.blocks.push({
			id: "blk-3",
			sourceFile: "note.md",
			startLine: 8,
			endLine: 8,
			html: '<div class="pfpdf-block" data-pfpdf-block-id="blk-3" data-source-file="note.md" data-source-line="8" data-source-line-end="8"><pre><code>&lt;script&gt;alert(1)&lt;/script&gt;</code></pre></div>',
			hash: "h3",
			hasScriptOrStyle: false,
		});

		const srcdoc = buildPreviewSrcdoc(doc, {
			enableScripts: false,
			allowExternalResources: false,
			instanceId: "inst-no-js",
		});

		expect(srcdoc).not.toContain(
			'document.getElementById("target").textContent = "from-js"',
		);
		expect(srcdoc).toContain("<!-- pfpdf-script-disabled -->");
		expect(srcdoc).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
		expect(srcdoc).toContain('data-pfpdf-bridge="runtime"');
		expect(stripUserScripts('<p>ok</p><SCRIPT type="module">bad()</SCRIPT>')).toBe(
			"<p>ok</p><!-- pfpdf-script-disabled -->",
		);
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
