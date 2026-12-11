// @vitest-environment jsdom
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../src/core/settings";
import type { DiagnosticItem } from "../../src/core/types";
import {
	createPfpdfEditorExtensions,
	diagnosticsItemsField,
	previewBindingChangedEffect,
} from "../../src/editor/htmlEditorExtensions";

async function flushMicrotasks(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
}

describe("htmlEditorExtensions — preview-only lifecycle in CM6 EditorView", () => {
	const views: EditorView[] = [];

	afterEach(() => {
		while (views.length > 0) {
			views.pop()?.destroy();
		}
		document.body.innerHTML = "";
	});

	it("toggles embedded highlights, diagnostics, auto-close, and auto-rename dynamically with previewBindingChangedEffect", async () => {
		let boundFile: string | null = null;
		const diagUpdates: Array<{ filePath: string; count: number }> = [];

		const parent = document.createElement("div");
		document.body.appendChild(parent);

		const doc = [
			"---",
			"template: academic",
			"page_size: INVALID_SIZE",
			"---",
			"",
			"<div>unclosed",
			"<script>",
			"const x = 1;",
			"</script>",
		].join("\n");

		const view = new EditorView({
			parent,
			state: EditorState.create({
				doc,
				extensions: createPfpdfEditorExtensions({
					getSettings: () => ({ ...DEFAULT_SETTINGS }),
					getFilePath: () => "Sample.md",
					isPreviewBound: (fp) => fp === boundFile,
					onDiagnosticsChanged: (filePath, items: DiagnosticItem[]) => {
						diagUpdates.push({ filePath, count: items.length });
					},
					diagnosticsDebounceMs: 10,
				}),
			}),
		});
		views.push(view);

		await flushMicrotasks();

		// 1. Before preview is opened: no highlights, no diagnostics
		expect(parent.querySelector(".pfpdf-embedded-script-line")).toBeNull();
		expect(view.state.field(diagnosticsItemsField)).toEqual([]);
		expect(parent.querySelector(".pfpdf-diag-error")).toBeNull();

		// Auto-close inputHandler returns false when unbound
		const inputHandlers = view.state.facet(EditorView.inputHandler);
		const testDivPos = view.state.doc.length;
		view.dispatch({
			changes: { from: testDivPos, to: testDivPos, insert: "\n<section" },
			selection: EditorSelection.cursor(testDivPos + "\n<section".length),
		});
		const posBeforeGt = view.state.doc.length;
		const defaultInsert = () =>
			view.state.update({
				changes: { from: posBeforeGt, to: posBeforeGt, insert: ">" },
			});
		const handledUnbound = inputHandlers.some((h) =>
			h(view, posBeforeGt, posBeforeGt, ">", defaultInsert),
		);
		expect(handledUnbound).toBe(false);

		// 2. Open preview for Sample.md -> dispatch previewBindingChangedEffect
		boundFile = "Sample.md";
		view.dispatch({ effects: previewBindingChangedEffect.of() });
		await flushMicrotasks();

		expect(parent.querySelector(".pfpdf-embedded-script-line")).not.toBeNull();
		expect(view.state.field(diagnosticsItemsField).length).toBeGreaterThan(0);
		expect(parent.querySelector(".pfpdf-diag-error")).not.toBeNull();

		// Auto-close inputHandler now activates for '>'
		const handledBound = inputHandlers.some((h) =>
			h(view, posBeforeGt, posBeforeGt, ">", defaultInsert),
		);
		expect(handledBound).toBe(true);
		expect(view.state.doc.toString()).toContain("<section></section>");

		// 3. Close preview -> dispatch previewBindingChangedEffect
		boundFile = null;
		view.dispatch({ effects: previewBindingChangedEffect.of() });
		await flushMicrotasks();

		expect(parent.querySelector(".pfpdf-embedded-script-line")).toBeNull();
		expect(view.state.field(diagnosticsItemsField)).toEqual([]);
		expect(parent.querySelector(".pfpdf-diag-error")).toBeNull();
		expect(diagUpdates[diagUpdates.length - 1]).toEqual({
			filePath: "Sample.md",
			count: 0,
		});
	});

	it("keeps editing assistance disabled when another file is bound to preview", async () => {
		const onDiagnosticsChanged = vi.fn();
		const parent = document.createElement("div");
		document.body.appendChild(parent);

		const view = new EditorView({
			parent,
			state: EditorState.create({
				doc: "<script>const broken = ;</script>",
				extensions: createPfpdfEditorExtensions({
					getSettings: () => ({ ...DEFAULT_SETTINGS }),
					getFilePath: () => "NoteB.md",
					isPreviewBound: (fp) => fp === "NoteA.md",
					onDiagnosticsChanged,
					diagnosticsDebounceMs: 10,
				}),
			}),
		});
		views.push(view);

		view.dispatch({ effects: previewBindingChangedEffect.of() });
		await flushMicrotasks();

		expect(parent.querySelector(".pfpdf-embedded-script-line")).toBeNull();
		expect(view.state.field(diagnosticsItemsField)).toEqual([]);
	});
});
