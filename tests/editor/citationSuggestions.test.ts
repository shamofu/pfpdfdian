import { MarkdownView, type App, type Editor, type TFile, type WorkspaceLeaf } from "obsidian";
import { expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../src/core/settings";
import type { BuildScope } from "../../src/core/types";
import { PfpdfEditorSuggest } from "../../src/editor/pfpdfSuggest";
import { PfpdfPreviewView, type PfpdfPreviewPluginHost } from "../../src/view/PfpdfPreviewView";
import { TFile as MockFile } from "../mocks/obsidian";

vi.mock("obsidian", async importOriginal => ({
	...await importOriginal<typeof import("../mocks/obsidian")>(),
	Component: class {},
	SuggestModal: class {},
	MarkdownView: class {},
	ItemView: class {
		readonly app: App;
		constructor(leaf: { app: App }) {
			this.app = leaf.app;
		}
	},
}));

function note(bibliography: string) {
	return "---\nbibliography: " + bibliography + "\n---\nText";
}

function openDocument(
	contents: Record<string, string>,
	active: string,
	scope: BuildScope = "folder",
	buffers: Record<string, string> = {},
) {
	const files = Object.keys(contents).map(path => new MockFile(path) as unknown as TFile);
	const lookup = (path: string) => files.find(file => file.path === path);
	const file = lookup(active)!;
	const cachedRead = vi.fn(async (source: TFile) => contents[source.path]);
	const app = {
		vault: {
			getAbstractFileByPath: lookup,
			getFolderByPath: (dir: string) => ({ children: files.filter(f => f.path === dir + "/" + f.name) }),
			cachedRead,
		},
		workspace: {
			getLeavesOfType: () => Object.entries(buffers).map(([path, value]) => ({
				view: Object.assign(Object.create(MarkdownView.prototype), {
					file: lookup(path), editor: { getValue: () => value },
				}),
			})),
		},
	} as unknown as App;
	const settings = { ...DEFAULT_SETTINGS, defaultBuildScope: scope };
	const preview = new PfpdfPreviewView({ app } as unknown as WorkspaceLeaf, {
		settings, pfpdf: { directory: "/installed/pfpdf" }, notifyPreviewBindingChanged: vi.fn(),
	} as unknown as PfpdfPreviewPluginHost);
	Object.assign(preview, { isViewOpen: true });
	preview.bindFile(file);
	const suggest = new PfpdfEditorSuggest(app, {
		isPreviewBound: path => preview.isFileBound(path),
		getCitationEntries: (source, text) => preview.getCitationEntries(source, text),
	});
	async function complete(text = contents[active]) {
		const doc = text + "\n\n\\cite{";
		const end = { line: doc.split("\n").length - 1, ch: 6 };
		const editor = { getValue: () => doc, posToOffset: () => doc.length } as unknown as Editor;
		return suggest.getSuggestions({ file, editor, start: end, end, query: "" });
	}
	return { complete, cachedRead };
}

it("uses the first nonblank bibliography across direct chapters in pfPDF byte order", async () => {
	const { complete } = openDocument({
		"Book/a.md": note("active.bib"),
		"Book/0.md": note('""'),
		"Book/Z.md": note("shared.bib"),
		"Book/1/sub.md": note("active.bib"),
		"Book/active.bib": "@book{active, title={Active}}",
		"Book/shared.bib": "@book{shared, title={Shared}}",
	}, "Book/a.md");
	expect((await complete()).map(item => item.label)).toEqual(["shared"]);
});

it("respects unsaved sibling changes and gives the current editor precedence over other open copies", async () => {
	const { complete } = openDocument({
		"Book/A.md": "First",
		"Book/B.md": note("saved.bib"),
		"Book/saved.bib": "@book{saved, title={Saved}}",
		"Book/live.bib": "@book{live, title={Live}}",
	}, "Book/A.md", "folder", { "Book/A.md": note("saved.bib"), "Book/B.md": note("live.bib") });
	expect((await complete()).map(item => item.label)).toEqual(["live"]);
	expect((await complete(note("saved.bib"))).map(item => item.label)).toEqual(["saved"]);
});

it("keeps the first declared list, resolves vault paths, and takes the first copy of a key", async () => {
	const { complete } = openDocument({
		"Book/A.md": note('["../a%20b.bib", "./second.bib", "missing.bib", "../../outside.bib"]'),
		"Book/B.md": note("ignored.bib"),
		"a b.bib": "@book{shared, title={First}}",
		"Book/second.bib": "@book{shared, title={Second}}\n@book{extra, title={Other}}",
		"Book/ignored.bib": "@book{ignored, title={Ignored}}",
		"outside.bib": "@book{outside, title={Outside}}",
	}, "Book/B.md");
	const suggestions = await complete();
	expect(suggestions.map(item => item.label)).toEqual(["extra", "shared"]);
	expect(suggestions[1].detail).toContain("First");
});

it("does not replace an invalid nonblank bibliography with a later chapter's list", async () => {
	const { complete } = openDocument({
		"Book/A.md": note("[]"),
		"Book/B.md": note("ignored.bib"),
		"Book/ignored.bib": "@book{ignored, title={Ignored}}",
	}, "Book/B.md");
	expect(await complete()).toEqual([]);
});

it("keeps the newer bibliography when an older read finishes last", async () => {
	const { complete, cachedRead } = openDocument({
		"Book/A.md": note("refs.bib"),
		"Book/refs.bib": "@book{new, title={New}}",
	}, "Book/A.md");
	let finishFirst!: (text: string) => void;
	cachedRead.mockReturnValueOnce(new Promise(resolve => { finishFirst = resolve; }));
	const pending = complete();
	await vi.waitFor(() => expect(cachedRead).toHaveBeenCalledOnce());
	const [bib] = cachedRead.mock.calls[0];
	bib.stat.mtime++;
	expect((await complete()).map(item => item.label)).toEqual(["new"]);
	finishFirst("@book{old, title={Old}}");
	await pending;
	expect((await complete()).map(item => item.label)).toEqual(["new"]);
	expect(cachedRead).toHaveBeenCalledTimes(2);
});

it.each([["Book/", "file"], ["", "folder"]] as const)("uses only editor text for %s in %s scope", async (base, scope) => {
	const { complete, cachedRead } = openDocument({
		[base + "A.md"]: note("ignored.bib"),
		[base + "B.md"]: "Second",
		[base + "live.bib"]: "@book{live, title={Live}}",
	}, base + "B.md", scope);
	expect((await complete(note("live.bib"))).map(item => item.label)).toEqual(["live"]);
	expect(await complete()).toEqual([]);
	expect(cachedRead.mock.calls.map(([file]) => file.path)).toEqual([base + "live.bib"]);
});
