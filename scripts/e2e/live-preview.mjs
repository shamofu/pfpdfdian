import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pfpdfCommand } from "./pfpdf-fixture.mjs";
import { assertDrawerBodyClearOfStatusBar, assertFooterUnobstructed, checkPageLayout } from "./preview-layout.mjs";
import { checkScriptSync } from "./preview-scripts.mjs";
import { bounded, waitFor } from "./timing.mjs";

export async function checkLivePreview(page, root, resultsDir) {
	const fixture = await readFile(join(root, "tests", "e2e", "fixtures", "Sample.md"), "utf8");
	await page.evaluate(async ({ markdown, command }) => {
		const app = globalThis.app;
		const plugin = app.plugins.plugins.pfpdfdian;
		plugin.settings.pfpdfCommand = command;
		plugin.notifySettingsChanged();
		const file = await app.vault.create("Sample.md", markdown);
		const leaf = app.workspace.getLeaf("tab");
		await leaf.openFile(file, { state: { mode: "source", source: false } });
		app.workspace.setActiveLeaf(leaf, { focus: true });
		globalThis.__pfpdfE2eMdLeaf = leaf;
		app.commands.executeCommandById("pfpdfdian:open-preview");
	}, { markdown: fixture, command: pfpdfCommand() });

	const previewRoot = page.locator(".pfpdfdian-preview-container").first();
	await previewRoot.waitFor({ state: "visible" });

	const iframeLocator = previewRoot.locator("iframe.pfpdf-live-iframe");
	await iframeLocator.waitFor({ state: "visible" });

	const emptyPlaceholder = previewRoot.locator(".pfpdfdian-live-empty");
	await emptyPlaceholder.waitFor({ state: "hidden" });
	const emptyDisplay = await emptyPlaceholder.evaluate(
		(el) => getComputedStyle(el).display,
	);
	assert.equal(
		emptyDisplay,
		"none",
		`Expected .pfpdfdian-live-empty computed display to be none when hidden, got ${emptyDisplay}.`,
	);

	const sandboxState = await page.evaluate(() => {
		const iframe = document.querySelector("iframe.pfpdf-live-iframe");
		return {
			sandbox: iframe?.getAttribute("sandbox") ?? null,
			contentDocumentIsNull: iframe ? iframe.contentDocument === null : false,
		};
	});
	assert.equal(sandboxState.sandbox, "allow-scripts");
	assert.equal(sandboxState.contentDocumentIsNull, true);

	const frame = page.frameLocator("iframe.pfpdf-live-iframe");
	await frame.locator('[data-pfpdf-template-body] .pfpdf-content').waitFor({ state: "attached" });
	await frame
		.locator("#e2e-script-target", { hasText: "script-executed" })
		.waitFor({ state: "visible" });
	await frame
		.locator("#e2e-sandbox-check", { hasText: "isolated" })
		.waitFor({ state: "visible" });
	await frame
		.locator("#pfpdf-blocks strong", { hasText: "「重要」" })
		.waitFor({ state: "visible" });
	await frame
		.locator("#pfpdf-blocks code", { hasText: "**「コード」** $x$ \\cite{literal}" })
		.waitFor({ state: "visible" });

	const initialBootId =
		(await frame
			.locator("#e2e-script-target")
			.getAttribute("data-boot-id")) ?? "";
	assert.ok(initialBootId.length > 0, "Expected non-empty script boot id.");

	await assertFooterUnobstructed(previewRoot);
	const pressed = previewRoot.getByRole("button", { name: "Live", exact: true, pressed: true });
	assert.deepEqual(await pressed.evaluate(button => {
		const style = getComputedStyle(button);
		return [style.textDecorationLine, style.textDecorationThickness];
	}), ["underline", "2px"]);
	const diagnosticStyles = await page.locator(".markdown-source-view .cm-content").first().evaluate(editor => {
		const marker = editor.appendChild(document.createElement("span"));
		try {
			return ["error", "warning", "info"].map(severity => {
				marker.className = "pfpdf-diag-" + severity;
				const style = getComputedStyle(marker);
				return [style.textDecorationLine, style.textDecorationStyle];
			});
		} finally {
			marker.remove();
		}
	});
	assert.deepEqual(diagnosticStyles, [["underline", "wavy"], ["underline", "wavy"], ["underline", "dotted"]]);
	await previewRoot.locator(".pfpdfdian-drawer-header").waitFor({ state: "hidden" });
	await page.screenshot({ path: join(resultsDir, "live-preview.png") });
	await previewRoot.getByRole("button", { name: "Preview options" }).click();
	await previewRoot.locator(".pfpdfdian-status-target", { hasText: "Sample.md" }).waitFor();
	await previewRoot.getByRole("button", { name: "Console", exact: true }).click();
	await previewRoot
		.locator(".pfpdfdian-console-message", {
			hasText: "pfpdfdian-e2e-console-ok",
		})
		.waitFor({ state: "visible" });

	await assertDrawerBodyClearOfStatusBar(
		previewRoot,
		"live-preview expanded Console drawer",
	);

	await previewRoot.locator('.pfpdfdian-drawer-tab[data-tab="console"]').click();
	const detail = "Verified sandboxed allow-scripts iframe, JA emphasis, literal inline code, script DOM execution, parent isolation, and Console drawer.";
	return { initialBootId, detail };
}

export async function checkIncrementalEdit(page, initialBootId) {
	const targetLine = await page.evaluate(() => {
		const leaf = globalThis.__pfpdfE2eMdLeaf;
		globalThis.app.workspace.setActiveLeaf(leaf, { focus: true });
		const editor = leaf.view.editor;
		const line = editor.getValue().split("\n").findIndex(text => text.includes('id="e2e-script-target"'));
		if (line < 0) throw new Error("Expected the script target in Sample.md");
		editor.replaceRange("E2E incremental patch ok.\n\n", { line, ch: 0 });
		editor.setCursor({ line, ch: 0 });
		editor.focus();
		return line + 2;
	});
	await page.keyboard.press("ArrowRight");

	const frame = page.frameLocator("iframe.pfpdf-live-iframe");
	await frame
		.locator("#pfpdf-blocks")
		.getByText("E2E incremental patch ok.")
		.waitFor({ state: "visible" });

	const target = frame.locator("#e2e-script-target");
	assert.equal(
		await target.getAttribute("data-boot-id"),
		initialBootId,
		"Plain text edit should apply incremental patch without reloading iframe.",
	);
	await frame.locator(".pfpdf-sync-active", { hasText: "E2E incremental patch ok." }).waitFor({ timeout: 3_000 });
	await target.dblclick();
	await page.waitForFunction(line => globalThis.__pfpdfE2eMdLeaf.view.editor.getCursor().line === line, targetLine);
	return "Inserting a paragraph preserved the running script and double-click selected the shifted source line.";
}

export async function checkLiveMultipageZoom(page, resultsDir, initialBootId) {
	const previewRoot = page.locator(".pfpdfdian-preview-container").first();
	const frame = page.frameLocator("iframe.pfpdf-live-iframe");
	const sheets = frame.locator(".pfpdf-page-canvas[data-page-number]");
	await waitFor(() => sheets.count().then(n => n >= 6), 15_000, "Live pagination");
	await checkPageLayout(previewRoot, sheets, previewRoot.locator(".pfpdfdian-live-pane"),
		() => page.screenshot({ path: join(resultsDir, "live-pages.png") }));
	const original = await page.evaluate(() => ({
		width: window.innerWidth, height: window.innerHeight,
		theme: globalThis.app.vault.getConfig("theme"),
	}));
	try {
		await page.setViewportSize({ width: 1800, height: 920 });
		await page.evaluate(() => globalThis.app.changeTheme("obsidian"));
		await page.locator("body.theme-dark").waitFor();
		await assertFooterUnobstructed(previewRoot);
		await checkPageLayout(previewRoot, sheets, previewRoot.locator(".pfpdfdian-live-pane"),
			() => page.screenshot({ path: join(resultsDir, "live-pages-wide-dark.png") }));
	} finally {
		await page.evaluate(theme => globalThis.app.changeTheme(theme), original.theme ?? "system");
		await page.setViewportSize({ width: original.width, height: original.height });
	}
	assert.equal(await frame.locator("#e2e-script-target").getAttribute("data-boot-id"), initialBootId);
	return "Live pages wrapped at different zoom levels and retained the running script.";
}

export async function checkDisabledScripts(page, resultsDir) {
	await bounded(checkScriptSync(page, resultsDir), 45_000, "synchronizing script execution across two previews");
	await page.evaluate(() => globalThis.app.commands.executeCommandById("pfpdfdian:toggle-scripts"));
	const frame = page.frameLocator("iframe.pfpdf-live-iframe");
	await frame.getByText("pending", { exact: true }).first().waitFor({ state: "attached" });
	const csp = frame.locator('meta[http-equiv="Content-Security-Policy"]');
	const policy = await csp.getAttribute("content");
	assert.match(policy, /script-src-attr 'none'/);
	assert.equal(await frame.locator("#e2e-script-target").getAttribute("data-boot-id"), null);
	const button = frame.getByRole("button", { name: "Count", exact: true });
	await button.click();
	assert.equal(await button.textContent(), "Count");
	await page.evaluate(() => {
		const editor = globalThis.__pfpdfE2eMdLeaf.view.editor;
		const line = editor.getValue().split("\n").findIndex(text => text.includes('id="e2e-counter"'));
		const old = editor.getLine(line);
		editor.replaceRange(old.replace(">Count<", ">Count again<"), { line, ch: 0 }, { line, ch: old.length });
	});
	const updated = frame.getByRole("button", { name: "Count again", exact: true });
	await updated.click();
	assert.equal(await updated.textContent(), "Count again");
	assert.equal(await csp.getAttribute("content"), policy, "Expected a block patch in the same document.");
	const controls = page.locator(".pfpdfdian-preview-container").first();
	await checkPageLayout(controls, frame.locator(".pfpdf-page-canvas[data-page-number]"),
		controls.locator(".pfpdfdian-live-pane"), async () => {});
	return "Both previews followed the script setting. Scripts stayed disabled across reloads and a block patch, and page navigation remained active.";
}

export async function checkPaginatedEditorSync(page) {
	const frame = page.frameLocator("iframe.pfpdf-live-iframe");
	const heading = frame.getByRole("heading", { name: "Footnotes and references", exact: true });
	await heading.dblclick();
	await page.waitForFunction(() => {
		const editor = globalThis.__pfpdfE2eMdLeaf.view.editor;
		return editor.getLine(editor.getCursor().line) === "## Footnotes and references";
	});
	await page.evaluate(() => {
		const editor = globalThis.__pfpdfE2eMdLeaf.view.editor;
		const line = editor.getValue().split("\n").indexOf("## Tables");
		if (line < 0) throw new Error("Expected table section");
		editor.setCursor({ line, ch: 0 });
		editor.focus();
	});
	await page.keyboard.press("ArrowRight");
	await frame.locator(".pfpdf-sync-active", { hasText: "Tables" }).waitFor();
	return "Double-click on a later sheet selects its source line, and the editor cursor highlights the matching preview block.";
}
