// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { collectDocument } from "../../src/core/collector";
import { inlinePreviewAssets, type InlinedPreviewDocument } from "../../src/preview/assetInliner";
import { computePreviewUpdatePlan } from "../../src/preview/blockDiff";
import { buildPreviewSrcdoc } from "../../src/preview/iframeBridge";
import { compileDocumentToPreview } from "../../src/preview/markdownCompiler";
import { templateSource } from "./templateFixture";

async function chapter(path: string, prefix: string) {
	const content = prefix + '<div>\n<input id="draft">\n</div>';
	const doc = collectDocument([{ path, content }], path, "folder");
	return inlinePreviewAssets(await compileDocumentToPreview(doc, { templateSource }), {
		baseDir: doc.baseDir,
		reader: { readText: async () => null, readBinary: async () => null },
		allowExternalResources: false,
	});
}

const instanceId = "mapping";

function mount(previous: InlinedPreviewDocument, enableScripts = false) {
	const iframe = document.body.appendChild(document.createElement("iframe"));
	const post = vi.spyOn(iframe.contentWindow!.parent, "postMessage").mockImplementation(() => {});
	const doc = iframe.contentDocument!;
	doc.open();
	doc.write(buildPreviewSrcdoc(previous, { instanceId, enableScripts, allowExternalResources: false }));
	doc.close();
	const send = (data: object) => iframe.contentWindow!.dispatchEvent(
		new MessageEvent("message", { data: { instanceId, ...data } }),
	);
	return {
		doc, post,
		scroll: (filePath: string, line: number) => send({ type: "pfpdf:scroll-to-line", filePath, line }),
		patch(next: InlinedPreviewDocument, syncCursor = true) {
			const plan = computePreviewUpdatePlan(previous, next);
			if (plan.kind !== "patch") throw new Error("Expected an incremental edit");
			send({ type: "pfpdf:patch", ops: plan.ops, syncCursor });
			previous = next;
		},
	};
}

afterEach(() => {
	vi.restoreAllMocks();
	document.body.replaceChildren();
});

it("keeps the live input and synchronizes both directions after edits and a chapter rename", async () => {
	const { doc, post, scroll, patch } = mount(await chapter("Book/01.md", "A\n\n"));
	const input = doc.querySelector<HTMLInputElement>("#draft")!;
	input.value = "unsaved";
	for (const [path, prefix, line] of [
		["Book/01.md", "A\n\nB\n\n", 5],
		["Book/01.md", "A\n\nB\n\n\n", 6],
		["Book/02 & final.md", "A\n\nB\n\n\n", 6],
		["Book/02 & final.md", "A\n\n", 3],
	] as const) {
		const next = await chapter(path, prefix);
		patch(next);
		const blocks = Array.from(doc.querySelectorAll<HTMLElement>("#pfpdf-blocks > .pfpdf-block"));
		expect(blocks.map(b => b.dataset.pfpdfBlockId)).toEqual(next.blocks.map(b => b.id));
		expect(blocks.at(-1)!.dataset.sourceLineEnd).toBe(String(line + 2));
		expect(doc.querySelector("#draft")).toBe(input);
		expect(input.value).toBe("unsaved");
		scroll(path, 1);
		expect(doc.querySelector(".pfpdf-sync-active")).toBe(blocks[0]);
		scroll(path, line + 1);
		expect(doc.querySelector(".pfpdf-sync-active")).toBe(blocks.at(-1));
		post.mockClear();
		input.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
		expect(post).toHaveBeenCalledWith({ type: "pfpdf:inverse-sync", instanceId, filePath: path, line }, "*");
	}
});

it("corrects a cursor highlight received before its edit", async () => {
	const path = "Book/01.md";
	const { doc, scroll, patch } = mount(await chapter(path, "A\n\nC\n\nD\n\n"));
	scroll(path, 5);
	expect(doc.querySelector(".pfpdf-sync-active")?.textContent?.trim()).toBe("D");
	patch(await chapter(path, "A\n\nB\n\nC\n\nD\n\n"));
	expect(doc.querySelector(".pfpdf-sync-active")?.textContent?.trim()).toBe("C");
	patch(await chapter(path, "A\n\nB\n\nEdited\n\nD\n\n"));
	expect(doc.querySelector(".pfpdf-sync-active")?.textContent?.trim()).toBe("Edited");
});

it("stops following the previous cursor if sync is disabled while the edit is pending", async () => {
	const path = "Book/01.md";
	const { doc, scroll, patch } = mount(await chapter(path, "A\n\nC\n\nD\n\n"));
	scroll(path, 5);
	patch(await chapter(path, "A\n\nB\n\nC\n\nD\n\n"), false);
	expect(doc.querySelector(".pfpdf-sync-active")).toBeNull();
	patch(await chapter(path, "A\n\nC\n\nD\n\n"));
	expect(doc.querySelector(".pfpdf-sync-active")).toBeNull();
});

it("ignores sibling elements added by document scripts when indexing blocks", async () => {
	const path = "Book/01.md";
	const script = '<script>document.currentScript.parentElement.before(document.createElement("aside"))</script>\n\n';
	const original = await chapter(path, "A\n\n" + script);
	const { doc, patch } = mount(original, true);
	const aside = doc.querySelector("#pfpdf-blocks > aside")!;
	expect(aside).not.toBeNull();
	patch(await chapter(path, "A\n\nB\n\n" + script));
	expect(aside.hasAttribute("data-pfpdf-block-id")).toBe(false);
	expect(doc.querySelector("#draft")!.closest(".pfpdf-block")!.getAttribute("data-source-line")).toBe("7");
	patch(original);
	expect(doc.querySelector("#pfpdf-blocks > aside")).toBe(aside);
	expect(doc.querySelector("#draft")!.closest(".pfpdf-block")!.getAttribute("data-source-line")).toBe("5");
});
