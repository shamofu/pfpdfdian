import type { App, Editor, EditorSuggestContext, TFile } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { PfpdfEditorSuggest } from "../../src/editor/pfpdfSuggest";

function createMockEditor(doc: string): Editor {
	const lines = doc.split("\n");
	return {
		getLine: (n: number) => lines[n] ?? "",
		getValue: () => doc,
		posToOffset: (pos: { line: number; ch: number }) => {
			let offset = 0;
			for (let i = 0; i < pos.line; i++) {
				offset += (lines[i]?.length ?? 0) + 1;
			}
			return offset + pos.ch;
		},
		offsetToPos: (offset: number) => {
			let rem = offset;
			for (let i = 0; i < lines.length; i++) {
				const len = lines[i].length;
				if (rem <= len) {
					return { line: i, ch: rem };
				}
				rem -= len + 1;
			}
			return { line: lines.length - 1, ch: lines[lines.length - 1]?.length ?? 0 };
		},
	} as unknown as Editor;
}

function makeFile(filePath: string): TFile {
	const name = filePath.split("/").pop() ?? filePath;
	const dot = name.lastIndexOf(".");
	const extension = dot === -1 ? "" : name.slice(dot + 1);
	return {
		path: filePath,
		name,
		extension,
		stat: { mtime: 1 },
	} as unknown as TFile;
}

describe("PfpdfEditorSuggest — preview-bound gating", () => {
	it("drops citation results when the preview becomes unavailable during lookup", async () => {
		let bound = true;
		const suggest = new PfpdfEditorSuggest({} as App, {
			isPreviewBound: () => bound,
			getCitationEntries: async () => {
				bound = false;
				return [{ key: "citation", type: "book", fields: { title: "Example" }, line: 1 }];
			},
		});
		const editor = createMockEditor("\\cite{");
		const position = { line: 0, ch: 6 };
		const items = await suggest.getSuggestions({
			editor, file: makeFile("Sample.md"), start: position, end: position, query: "",
		});
		expect(bound).toBe(false);
		expect(items).toEqual([]);
	});

	it("accepts the highlighted suggestion on plain Tab only when a choice is available", () => {
		const suggest = new PfpdfEditorSuggest({} as App, {
			getCitationEntries: async () => [],
			isPreviewBound: () => true,
		});
		const register = vi.mocked(suggest.scope.register);
		expect(register).toHaveBeenCalledWith([], "Tab", expect.any(Function));
		const handle = register.mock.calls[0][2];
		const chooser = (suggest as unknown as {
			suggestions: { useSelectedItem: ReturnType<typeof vi.fn> };
		}).suggestions.useSelectedItem;
		const tab = { isComposing: false } as KeyboardEvent;
		const context = { key: "Tab", vkey: "Tab", modifiers: "" };
		const press = (event: KeyboardEvent) => handle(event, context);
		expect(press(tab)).toBeUndefined();
		suggest.context = {} as EditorSuggestContext;
		expect(press({ isComposing: true } as KeyboardEvent)).toBeUndefined();
		expect(chooser).not.toHaveBeenCalled();
		chooser.mockReturnValueOnce(false).mockReturnValueOnce(true);
		expect(press(tab)).toBeUndefined();
		expect(press(tab)).toBe(false);
		expect(chooser).toHaveBeenLastCalledWith(tab);
	});
	it("triggers and returns suggestions only for preview-bound .md files", async () => {
		let boundFile: string | null = null;
		const suggest = new PfpdfEditorSuggest({} as App, {
			getCitationEntries: async () => [],
			isPreviewBound: (fp) => fp === boundFile,
		});

		const editor = createMockEditor("<sc");
		const cursor = { line: 0, ch: 3 };
		const mdFile = makeFile("Sample.md");
		const txtFile = makeFile("Sample.txt");

		// Unbound .md -> does not trigger
		expect(suggest.onTrigger(cursor, editor, mdFile)).toBeNull();
		expect(
			await suggest.getSuggestions({
				editor,
				file: mdFile,
				start: { line: 0, ch: 0 },
				end: cursor,
				query: "sc",
			} as unknown as EditorSuggestContext),
		).toEqual([]);

		// Bind Sample.md -> triggers and returns suggestions
		boundFile = "Sample.md";
		const trigger = suggest.onTrigger(cursor, editor, mdFile);
		expect(trigger).not.toBeNull();
		const items = await suggest.getSuggestions({
			editor,
			file: mdFile,
			start: trigger!.start,
			end: trigger!.end,
			query: trigger!.query,
		} as unknown as EditorSuggestContext);
		expect(items.some((i) => i.label === "<script>")).toBe(true);

		// Different .md file while Sample.md is bound -> does not trigger
		expect(suggest.onTrigger(cursor, editor, makeFile("Other.md"))).toBeNull();

		// Non-.md file even if path matches -> does not trigger
		boundFile = "Sample.txt";
		expect(suggest.onTrigger(cursor, editor, txtFile)).toBeNull();
	});

	it("closes active suggest popup when its file is unbound from preview", () => {
		let bound = true;
		const suggest = new PfpdfEditorSuggest({} as App, {
			getCitationEntries: async () => [],
			isPreviewBound: () => bound,
		});

		const mdFile = makeFile("Sample.md");
		(suggest as unknown as { context: { file: TFile } }).context = {
			file: mdFile,
		};

		const closeSpy = vi.spyOn(suggest, "close");

		suggest.closeIfUnbound();
		expect(closeSpy).not.toHaveBeenCalled();

		bound = false;
		suggest.closeIfUnbound();
		expect(closeSpy).toHaveBeenCalledTimes(1);
	});
});
