import {
	Annotation,
	EditorSelection,
	EditorState,
	type Extension,
	type Range,
	StateEffect,
	StateField,
	Transaction,
} from "@codemirror/state";
import {
	Decoration,
	type DecorationSet,
	EditorView,
	type PluginValue,
	ViewPlugin,
	type ViewUpdate,
} from "@codemirror/view";
import type { PfpdfdianSettings } from "../core/settings";
import type { DiagnosticItem } from "../core/types";
import {
	computeAutoCloseTag,
	computePairedTagRename,
} from "./htmlCodeActions";
import { scanHtmlDocument } from "./htmlContext";
import { diagnoseMarkdownDocument } from "./htmlDiagnostics";
import { tokenizeCss, tokenizeJavaScript } from "./embeddedTokenizer";

export const diagnosticsUpdateEffect = StateEffect.define<DiagnosticItem[]>();
export const previewBindingChangedEffect = StateEffect.define<void>();

const pairedRenameAnnotation = Annotation.define<boolean>();

export interface PfpdfEditorExtensionDeps {
	getSettings: () => PfpdfdianSettings;
	/** Resolves the Vault-relative path of the file shown in this CM6 state (e.g. via Obsidian `editorInfoField`). */
	getFilePath?: (state: EditorState) => string | null;
	/** Returns true while the Markdown note is actively bound to an open PfpdfPreviewView. */
	isPreviewBound?: (filePath: string) => boolean;
	/** Returns true when the note is a non-first file in a folder-scoped build. */
	isNonFirstInFolder?: (filePath: string) => boolean;
	/** Optional existence check for relative bibliography files referenced by `filePath`. */
	bibliographyExists?: (filePath: string, relBibPath: string) => boolean;
	/** Invoked whenever document diagnostics update (feeds the Problems drawer). */
	onDiagnosticsChanged?: (filePath: string, items: DiagnosticItem[]) => void;
	/** Debounce interval in milliseconds for running diagnostics (default: 200). */
	diagnosticsDebounceMs?: number;
}

function isStatePreviewBound(
	state: EditorState,
	deps: PfpdfEditorExtensionDeps,
): boolean {
	const filePath = deps.getFilePath?.(state) ?? null;
	if (!filePath || !/\.md$/i.test(filePath)) {
		return false;
	}
	return Boolean(deps.isPreviewBound?.(filePath));
}

function buildDiagnosticDecorations(
	state: EditorState,
	items: readonly DiagnosticItem[],
): DecorationSet {
	const docLen = state.doc.length;
	if (docLen === 0 || items.length === 0) {
		return Decoration.none;
	}

	const ranges: Range<Decoration>[] = [];
	for (const item of items) {
		let from = Math.max(0, Math.min(item.from, docLen));
		let to = Math.max(from, Math.min(item.to, docLen));

		if (from === to) {
			if (to < docLen) {
				to = from + 1;
			} else if (from > 0) {
				from = to - 1;
			} else {
				continue;
			}
		}

		const mark = Decoration.mark({
			class: `pfpdf-diag-${item.severity}`,
			attributes: {
				title: item.message,
				"data-pfpdf-diag-source": item.source,
			},
		});
		ranges.push(mark.range(from, to));
	}

	return Decoration.set(ranges, true);
}

export const diagnosticsItemsField = StateField.define<DiagnosticItem[]>({
	create() {
		return [];
	},
	update(items, tr) {
		for (const effect of tr.effects) {
			if (effect.is(diagnosticsUpdateEffect)) {
				return effect.value;
			}
		}
		return items;
	},
});

const diagnosticsDecorationsField = StateField.define<DecorationSet>({
	create() {
		return Decoration.none;
	},
	update(deco, tr) {
		let next = deco.map(tr.changes);
		for (const effect of tr.effects) {
			if (effect.is(diagnosticsUpdateEffect)) {
				next = buildDiagnosticDecorations(tr.state, effect.value);
			}
		}
		return next;
	},
	provide: (field) => EditorView.decorations.from(field),
});

function buildEmbeddedHighlightDecorations(
	state: EditorState,
	deps: PfpdfEditorExtensionDeps,
): DecorationSet {
	if (!isStatePreviewBound(state, deps)) {
		return Decoration.none;
	}

	const docText = state.doc.toString();
	const docLen = docText.length;
	if (docLen === 0) {
		return Decoration.none;
	}

	const scan = scanHtmlDocument(docText);
	if (scan.embeddedBlocks.length === 0) {
		return Decoration.none;
	}

	const ranges: Range<Decoration>[] = [];

	for (const block of scan.embeddedBlocks) {
		const lineClass =
			block.kind === "script"
				? "pfpdf-embedded-script-line"
				: "pfpdf-embedded-style-line";
		const startLine = state.doc.lineAt(
			Math.max(0, Math.min(block.openTagFrom, docLen)),
		).number;
		const endPos = Math.max(
			block.openTagFrom,
			Math.min(block.closeTagTo > 0 ? block.closeTagTo - 1 : 0, docLen),
		);
		const endLine = state.doc.lineAt(endPos).number;
		const lineDeco = Decoration.line({ class: lineClass });

		for (let ln = startLine; ln <= endLine; ln++) {
			const line = state.doc.line(ln);
			ranges.push(lineDeco.range(line.from));
		}

		const code = docText.slice(block.contentFrom, block.contentTo);
		if (code.length === 0) continue;

		const tokens =
			block.kind === "script"
				? tokenizeJavaScript(code, block.contentFrom)
				: tokenizeCss(code, block.contentFrom);

		for (const tok of tokens) {
			const from = Math.max(0, Math.min(tok.from, docLen));
			const to = Math.max(from, Math.min(tok.to, docLen));
			if (to > from) {
				ranges.push(Decoration.mark({ class: tok.tokenClass }).range(from, to));
			}
		}
	}

	return Decoration.set(ranges, true);
}

export function createPfpdfEditorExtensions(
	deps: PfpdfEditorExtensionDeps,
): Extension[] {
	// 1. Auto-close HTML tag when typing '>' (only while preview is bound)
	const autoCloseExt = EditorView.inputHandler.of(
		(view, from, to, text): boolean => {
			if (text !== ">") return false;
			if (!deps.getSettings().enableHtmlAutoClose) return false;
			if (!isStatePreviewBound(view.state, deps)) return false;
			if (view.state.selection.ranges.length !== 1) return false;

			const prevDoc = view.state.doc.toString();
			const nextDoc = prevDoc.slice(0, from) + ">" + prevDoc.slice(to);
			const result = computeAutoCloseTag(nextDoc, from + 1);
			if (!result) return false;

			view.dispatch({
				changes: { from, to, insert: `>${result.insertText}` },
				selection: EditorSelection.cursor(from + 1),
				userEvent: "input.type",
			});
			return true;
		},
	);

	// 2. Atomic paired auto-rename HTML tag via transactionFilter (only while preview is bound)
	const autoRenameExt = EditorState.transactionFilter.of((tr) => {
		if (!tr.docChanged) return tr;
		if (!deps.getSettings().enableHtmlAutoRename) return tr;
		if (!isStatePreviewBound(tr.startState, deps)) return tr;
		if (tr.annotation(Transaction.remote)) return tr;
		if (tr.annotation(pairedRenameAnnotation)) return tr;
		if (tr.isUserEvent("undo") || tr.isUserEvent("redo")) return tr;

		let changeCount = 0;
		let changeFrom = 0;
		let changeTo = 0;
		let inserted = "";
		tr.changes.iterChanges((fromA, toA, _fromB, _toB, text) => {
			changeCount++;
			if (changeCount === 1) {
				changeFrom = fromA;
				changeTo = toA;
				inserted = text.toString();
			}
		});

		if (changeCount !== 1) return tr;

		const prevDoc = tr.startState.doc.toString();
		const nextDoc = tr.newDoc.toString();
		const edit = computePairedTagRename(
			prevDoc,
			nextDoc,
			changeFrom,
			changeTo,
			inserted,
		);
		if (!edit) return tr;

		return [
			tr,
			{
				changes: {
					from: edit.from,
					to: edit.to,
					insert: edit.insert,
				},
				sequential: true,
				annotations: pairedRenameAnnotation.of(true),
			},
		];
	});

	// 3. Embedded <script> & <style> token highlighting + block framing (only while preview is bound)
	const embeddedHighlightPlugin = ViewPlugin.fromClass(
		class implements PluginValue {
			decorations: DecorationSet;
			private lastFilePath: string | null;
			private lastBound: boolean;

			constructor(view: EditorView) {
				this.lastFilePath = deps.getFilePath?.(view.state) ?? null;
				this.lastBound = isStatePreviewBound(view.state, deps);
				this.decorations = buildEmbeddedHighlightDecorations(view.state, deps);
			}

			update(update: ViewUpdate): void {
				const bindingChanged = update.transactions.some((tr) =>
					tr.effects.some((e) => e.is(previewBindingChangedEffect)),
				);
				const currentFilePath = deps.getFilePath?.(update.state) ?? null;
				const currentBound = isStatePreviewBound(update.state, deps);

				if (
					update.docChanged ||
					bindingChanged ||
					currentFilePath !== this.lastFilePath ||
					currentBound !== this.lastBound
				) {
					this.lastFilePath = currentFilePath;
					this.lastBound = currentBound;
					this.decorations = buildEmbeddedHighlightDecorations(
						update.state,
						deps,
					);
				}
			}
		},
		{
			decorations: (plugin) => plugin.decorations,
		},
	);

	// 4. Debounced diagnostics runner -> wavy underlines + Problems drawer callback (only while preview is bound)
	const debounceMs = deps.diagnosticsDebounceMs ?? 200;
	const diagnosticsRunnerPlugin = ViewPlugin.fromClass(
		class implements PluginValue {
			private timer: number | null = null;
			private readonly editorWindow: Window;
			private microtaskScheduled = false;
			private destroyed = false;
			private lastFilePath: string | null;
			private lastBound: boolean;

			constructor(private readonly view: EditorView) {
				this.editorWindow = view.dom.ownerDocument.defaultView ?? window;
				this.lastFilePath = deps.getFilePath?.(view.state) ?? null;
				this.lastBound = isStatePreviewBound(view.state, deps);
				if (this.lastBound) {
					this.schedule();
				}
			}

			update(update: ViewUpdate): void {
				const bindingChanged = update.transactions.some((tr) =>
					tr.effects.some((e) => e.is(previewBindingChangedEffect)),
				);
				const currentFilePath = deps.getFilePath?.(update.state) ?? null;
				const currentBound = isStatePreviewBound(update.state, deps);
				const fileChanged = currentFilePath !== this.lastFilePath;
				const boundChanged = currentBound !== this.lastBound;
				const prevFilePath = this.lastFilePath;

				this.lastFilePath = currentFilePath;
				this.lastBound = currentBound;

				if (!currentBound) {
					this.cancelTimer();
					if (prevFilePath && (fileChanged || boundChanged)) {
						deps.onDiagnosticsChanged?.(prevFilePath, []);
					}
					if (currentFilePath && (boundChanged || bindingChanged)) {
						deps.onDiagnosticsChanged?.(currentFilePath, []);
					}
					const hasStaleItems =
						(update.state.field(diagnosticsItemsField, false)?.length ?? 0) > 0;
					if (hasStaleItems || boundChanged || bindingChanged || fileChanged) {
						this.scheduleImmediateRun();
					}
					return;
				}

				if (boundChanged || bindingChanged || fileChanged) {
					this.cancelTimer();
					this.scheduleImmediateRun();
					return;
				}

				if (update.docChanged) {
					this.schedule();
				}
			}

			destroy(): void {
				this.destroyed = true;
				this.cancelTimer();
			}

			private cancelTimer(): void {
				if (this.timer !== null) {
					this.editorWindow.clearTimeout(this.timer);
					this.timer = null;
				}
			}

			private schedule(): void {
				this.cancelTimer();
				this.timer = this.editorWindow.setTimeout(() => {
					this.timer = null;
					this.runNow();
				}, debounceMs);
			}

			private scheduleImmediateRun(): void {
				if (this.microtaskScheduled) return;
				this.microtaskScheduled = true;
				queueMicrotask(() => {
					this.microtaskScheduled = false;
					this.runNow();
				});
			}

			private runNow(): void {
				if (this.destroyed) return;
				const state = this.view.state;
				const filePath = deps.getFilePath?.(state) ?? "";
				const bound = isStatePreviewBound(state, deps);

				if (!bound) {
					const existing = state.field(diagnosticsItemsField, false);
					if (existing && existing.length > 0) {
						this.view.dispatch({
							effects: diagnosticsUpdateEffect.of([]),
						});
					}
					if (filePath) {
						deps.onDiagnosticsChanged?.(filePath, []);
					}
					return;
				}

				const doc = state.doc.toString();
				const settings = deps.getSettings();

				const items = diagnoseMarkdownDocument(doc, {
					filePath: filePath || undefined,
					enableHtmlDiagnostics: settings.enableHtmlDiagnostics,
					isPreviewBound: true,
					isNonFirstInFolder: filePath
						? Boolean(deps.isNonFirstInFolder?.(filePath))
						: false,
					bibliographyExists:
						filePath && deps.bibliographyExists
							? (relBibPath) => deps.bibliographyExists!(filePath, relBibPath)
							: undefined,
				});

				this.view.dispatch({
					effects: diagnosticsUpdateEffect.of(items),
				});
				deps.onDiagnosticsChanged?.(filePath, items);
			}
		},
	);

	return [
		autoCloseExt,
		autoRenameExt,
		embeddedHighlightPlugin,
		diagnosticsItemsField,
		diagnosticsDecorationsField,
		diagnosticsRunnerPlugin,
	];
}
