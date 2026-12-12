import assert from "node:assert/strict";
import { waitFor } from "./timing.mjs";

export async function checkSuggestionKeys(page) {
	const original = await page.evaluate(() => globalThis.__pfpdfE2eMdLeaf.view.editor.getValue());
	async function enterSuggestion(key, next) {
		await page.evaluate((content) => {
			const leaf = globalThis.__pfpdfE2eMdLeaf;
			globalThis.app.workspace.setActiveLeaf(leaf, { focus: true });
			const editor = leaf.view.editor;
			editor.setValue(content + "\n\n");
			editor.setCursor({ line: editor.lastLine(), ch: 0 });
			editor.focus();
		}, original);
		await page.keyboard.insertText("<de");
		const selected = page.locator(".pfpdf-suggest-item.is-selected .pfpdf-suggest-label").first();
		await selected.waitFor({ state: "visible" });
		const first = await selected.textContent();
		if (next) {
			await page.keyboard.press("ArrowDown");
			await waitFor(() => selected.textContent().then(value => value !== first), 5_000, "next suggestion");
		}
		const label = await selected.textContent();
		await page.keyboard.press(key);
		await selected.waitFor({ state: "hidden" });
		return page.evaluate(({ original, label }) => {
			const editor = globalThis.__pfpdfE2eMdLeaf.view.editor;
			return { inserted: editor.getValue().slice(original.length + 2), cursor: editor.getCursor(), label };
		}, { original, label });
	}
	try {
		for (const next of [false, true]) {
			const enter = await enterSuggestion("Enter", next);
			assert.ok(enter.inserted.startsWith("<") && enter.inserted.endsWith(">"));
			assert.deepEqual(await enterSuggestion("Tab", next), enter);
		}
		await page.keyboard.press("Escape");
		await page.evaluate(() => {
			const editor = globalThis.__pfpdfE2eMdLeaf.view.editor;
			const end = { line: editor.lastLine(), ch: editor.getLine(editor.lastLine()).length };
			editor.replaceRange("\n", end);
			editor.setCursor({ line: editor.lastLine(), ch: 0 });
		});
		await page.keyboard.press("Tab");
		const line = await page.evaluate(() => {
			const editor = globalThis.__pfpdfE2eMdLeaf.view.editor;
			return editor.getLine(editor.lastLine());
		});
		assert.match(line, /^\s+$/);
	} finally {
		await page.evaluate(content => globalThis.__pfpdfE2eMdLeaf.view.editor.setValue(content), original);
	}
}

export async function checkPreviewOnlyAssistance(page) {
	await page.evaluate(() => {
		const leaf = globalThis.__pfpdfE2eMdLeaf;
		globalThis.app.workspace.setActiveLeaf(leaf, { focus: true });
		const editor = leaf.view.editor;
		const line = editor.getValue().split("\n").indexOf("<script>");
		if (line < 0) throw new Error("Expected a script in Sample.md");
		const pos = { line, ch: 0 };
		editor.scrollIntoView({ from: pos, to: pos }, true);
	});

	await page.waitForFunction(() => {
		const leaf = globalThis.__pfpdfE2eMdLeaf;
		const container = leaf?.view?.containerEl;
		return Boolean(
			container?.querySelector(".pfpdf-embedded-script-line"),
		);
	});

	// Detach all preview leaves -> highlights and diagnostics must clear immediately
	await page.evaluate(() => {
		const app = globalThis.app;
		for (const leaf of app.workspace.getLeavesOfType("pfpdfdian-preview")) {
			leaf.detach();
		}
	});

	await page.waitForFunction(() => {
		const leaf = globalThis.__pfpdfE2eMdLeaf;
		const container = leaf?.view?.containerEl;
		if (!container) return false;
		return (
			!container.querySelector(".pfpdf-embedded-script-line") &&
			!container.querySelector(
				".pfpdf-diag-error, .pfpdf-diag-warning, .pfpdf-diag-info",
			)
		);
	});

	// Even a note with pfpdf front matter, broken HTML, and broken <script> gets zero assistance while preview is closed
	const unboundState = await page.evaluate(async () => {
		const app = globalThis.app;
		const plugin = app.plugins.plugins.pfpdfdian;
		const name = "UnboundPfpdfNote.md";
		const existing = app.vault.getAbstractFileByPath(name);
		if (existing) {
			await app.vault.delete(existing);
		}
		const file = await app.vault.create(
			name,
			[
				"---",
				"template: academic",
				"page_size: INVALID_SIZE",
				"---",
				"",
				"<div>hello</div>",
				"<div>unclosed",
				"<script>",
				"const x = ;",
				"</script>",
			].join("\n"),
		);
		const leaf = app.workspace.getLeaf("tab");
		await leaf.openFile(file, { state: { mode: "source", source: true } });
		app.workspace.setActiveLeaf(leaf, { focus: true });
		await new Promise((r) => setTimeout(r, 350));

		const cm = leaf.view.editor.cm;
		const docBefore = cm.state.doc.toString();
		const divIdx = docBefore.indexOf("<div>hello</div>");
		cm.dispatch({
			changes: { from: divIdx + 1, to: divIdx + 4, insert: "section" },
		});
		const docAfterRenameAttempt = cm.state.doc.toString();

		const hasScriptHighlight = Boolean(
			leaf.view.containerEl.querySelector(".pfpdf-embedded-script-line"),
		);
		const hasDiagMark = Boolean(
			leaf.view.containerEl.querySelector(
				".pfpdf-diag-error, .pfpdf-diag-warning, .pfpdf-diag-info",
			),
		);
		const cachedDiags = plugin.getEditorDiagnosticsForFiles([name]).size;
		return {
			hasScriptHighlight,
			hasDiagMark,
			cachedDiags,
			pairedRenameRan: docAfterRenameAttempt.includes("<section>hello</section>"),
		};
	});

	assert.equal(unboundState.hasScriptHighlight, false);
	assert.equal(unboundState.hasDiagMark, false);
	assert.equal(unboundState.cachedDiags, 0);
	assert.equal(unboundState.pairedRenameRan, false);

	return "Verified embedded highlight, diagnostics, and paired tag rename stay disabled without open preview and clear immediately upon closing preview.";
}
