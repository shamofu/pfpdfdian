// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildPreviewSrcdoc, stripUserScripts } from "../../src/preview/iframeBridge";
import { createSampleDoc } from "./iframeFixture";

describe("iframeBridge", () => {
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
});
