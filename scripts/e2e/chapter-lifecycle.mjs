import assert from "node:assert/strict";
import { join } from "node:path";

async function checkFolderCitation(page, frame, path) {
	await page.evaluate(path => {
		const { workspace } = globalThis.app;
		const leaf = workspace.getLeavesOfType("markdown").find(item => item.view.file?.path === path);
		workspace.setActiveLeaf(leaf, { focus: true });
		const editor = leaf.view.editor;
		editor.setCursor({ line: editor.lastLine(), ch: editor.getLine(editor.lastLine()).length });
		editor.focus();
	}, path);
	await page.keyboard.insertText(" See \\cite{chap");
	const selected = page.locator(".pfpdf-suggest-item.is-selected .pfpdf-suggest-label");
	await selected.waitFor({ timeout: 5_000 });
	assert.equal(await selected.textContent(), "chapter2026");
	await page.keyboard.press("Tab");
	await page.keyboard.insertText("}");
	await frame.locator('a.pfpdf-citation[href="#pfpdf-ref-chapter2026"]').waitFor({ state: "attached" });
}

export async function checkChapterLifecycle(page, root) {
	const folder = "Chapter lifecycle";
	const invalidTheme = "Incomplete lifecycle theme";
	const first = folder + "/01-first.md";
	const second = folder + "/02-second.md";
	const added = folder + "/03-added.md";
	const renamed = folder + "/00-preface.md";
	const renamedFolder = "Renamed chapter lifecycle";
	const replacement = renamedFolder + "/new.md";
	await page.evaluate(async ({ folder, invalidTheme, first, second, command }) => {
		const { vault, plugins } = globalThis.app;
		const plugin = plugins.plugins.pfpdfdian;
		Object.assign(plugin.settings, { defaultBuildScope: "file", pfpdfCommand: command, customTemplatePath: "", extraArgs: "" });
		await plugin.saveSettings();
		await vault.createFolder(folder);
		await vault.createFolder(invalidTheme);
		await vault.create(first, "# First chapter\n\nLifecycle first.");
		await vault.create("chapter-refs.bib", "@book{chapter2026, title={Shared references}}\n");
		await vault.create(second, "---\ntemplate: academic\ntitle: Later chapter title\nbibliography: ../chapter-refs.bib\n---\n# Second chapter");
	}, { folder, invalidTheme, first, second, command: `"${process.execPath}" "${join(root, "node_modules/@pfnet-research/pfpdf/dist/launcher.js")}"` });

	const preview = page.locator(".pfpdfdian-preview-container").first();
	const frame = preview.frameLocator("iframe.pfpdf-live-iframe");
	const target = preview.locator(".pfpdfdian-status-target");
	const template = preview.getByRole("combobox", { name: "Template" });
	const blocks = path => frame.locator(`#pfpdf-blocks [data-source-file="${path}"]`);
	const showChapter = (path, openPreview = false) => page.evaluate(async ({ path, openPreview }) => {
		const { vault, workspace, commands } = globalThis.app;
		const editor = workspace.getLeavesOfType("markdown")[0] || workspace.getLeaf("tab");
		await editor.openFile(vault.getAbstractFileByPath(path), { state: { mode: "source" } });
		workspace.setActiveLeaf(editor, { focus: true });
		if (openPreview) commands.executeCommandById("pfpdfdian:open-preview");
	}, { path, openPreview });
	const removeChapter = path => page.evaluate(async path => {
		const { vault } = globalThis.app;
		await vault.delete(vault.getAbstractFileByPath(path));
	}, path);

	await showChapter(first, true);
	await target.filter({ hasText: "File · " + first }).waitFor();
	await template.selectOption("book");
	await frame.locator(".book-cover").waitFor({ state: "attached" });
	await showChapter(second);
	await target.filter({ hasText: "File · " + second }).waitFor();
	await template.selectOption("compact");
	await frame.locator(".compact-header").waitFor({ state: "attached" });
	await preview.getByRole("button", { name: "Create folder document" }).click();
	await frame.locator(".academic-cover").waitFor({ state: "attached" });
	await blocks(first).first().waitFor({ state: "attached" });
	await blocks(second).first().waitFor({ state: "attached" });
	assert.equal(await template.inputValue(), "");

	await template.selectOption("choose-local");
	await page.getByRole("textbox", { name: "Template directory" }).fill(invalidTheme);
	await page.locator(".suggestion-item").filter({ hasText: invalidTheme }).first().click();
	const status = preview.locator(".pfpdfdian-template-status");
	await status.filter({ hasText: /template\.html/i }).waitFor();
	assert.doesNotMatch(await status.innerText(), /simplified preview/i);
	assert.ok(await preview.locator("iframe.pfpdf-live-iframe").evaluate(frame => frame.hidden && !frame.srcdoc));
	assert.ok(await preview.getByRole("button", { name: "Build PDF", exact: true }).isEnabled());
	await template.selectOption("notebook");
	await frame.locator(".notebook-cover").waitFor({ state: "attached" });
	await status.waitFor({ state: "hidden" });

	await page.evaluate(() => {
		for (const leaf of globalThis.app.workspace.getLeavesOfType("pfpdfdian-preview")) leaf.detach();
	});
	await showChapter(first, true);
	await target.filter({ hasText: "Folder · " + folder }).waitFor();
	await frame.locator(".notebook-cover").waitFor({ state: "attached" });
	assert.equal(await template.inputValue(), "notebook");
	await checkFolderCitation(page, frame, first);
	await preview.getByRole("button", { name: "Release folder document" }).click();
	await frame.locator(".book-cover").waitFor({ state: "attached" });
	assert.equal(await template.inputValue(), "book");
	await showChapter(second);
	await frame.locator(".compact-header").waitFor({ state: "attached" });
	assert.equal(await template.inputValue(), "compact");
	await preview.getByRole("button", { name: "Create folder document" }).click();
	await frame.locator(".notebook-cover").waitFor({ state: "attached" });

	await page.evaluate(async path => { await globalThis.app.vault.create(path, "---\ntitle: Added chapter title\n---\n# Added chapter"); }, added);
	await blocks(added).first().waitFor({ state: "attached" });
	await showChapter(first);
	await page.waitForFunction(path => globalThis.app.workspace.getLeavesOfType("pfpdfdian-preview")[0]?.view.getBoundFile()?.path === path, first);
	await page.evaluate(async ({ added, renamed }) => {
		const { vault, workspace } = globalThis.app;
		const view = workspace.getLeavesOfType("pfpdfdian-preview")[0].view;
		const renderer = view.renderer;
		const collect = renderer.collectSourceInputs;
		let collections = 0;
		renderer.collectSourceInputs = (...args) => {
			collections++;
			return collect.apply(renderer, args);
		};
		globalThis.finishChapterRenameCount = () => {
			renderer.collectSourceInputs = collect;
			delete globalThis.finishChapterRenameCount;
			return collections;
		};
		await vault.rename(vault.getAbstractFileByPath(added), renamed);
	}, { added, renamed });
	await frame.locator('[data-pfpdf-slot="title"]').filter({ hasText: "Added chapter title" }).waitFor({ state: "attached" });
	await blocks(renamed).first().waitFor({ state: "attached" });
	assert.deepEqual(await frame.locator("#pfpdf-blocks > [data-source-file]").evaluateAll(nodes =>
		[...new Set(nodes.map(node => node.dataset.sourceFile))]), [renamed, first, second]);
	assert.equal(await page.evaluate(() => globalThis.finishChapterRenameCount()), 1, "Renaming a sibling chapter must collect the folder once");
	await showChapter(renamed);
	await page.waitForFunction(path => globalThis.app.workspace.getLeavesOfType("pfpdfdian-preview")[0]?.view.getBoundFile()?.path === path, renamed);
	await preview.getByRole("button", { name: "Preview options" }).click();
	await preview.getByRole("checkbox", { name: "Pin preview" }).check();
	await preview.getByRole("button", { name: "Preview options" }).click();
	const setCommand = value => page.evaluate(async value => {
		await globalThis.app.setting.pluginTabs.find(tab => tab.id === "pfpdfdian").setControlValue("pfpdfCommand", value);
	}, value);
	const previous = await page.evaluate(() => globalThis.app.plugins.plugins.pfpdfdian.settings.pfpdfCommand);
	await setCommand("node");
	await preview.locator(".pfpdfdian-setup-required").waitFor();
	await removeChapter(renamed);
	await setCommand(previous);
	await frame.locator('[data-pfpdf-slot="title"]').filter({ hasText: "Later chapter title" }).waitFor({ state: "attached" });
	await blocks(renamed).first().waitFor({ state: "detached" });
	await removeChapter(first);
	await blocks(first).first().waitFor({ state: "detached" });
	await blocks(second).first().waitFor({ state: "attached" });
	await removeChapter(second);
	await preview.locator(".pfpdfdian-live-empty").waitFor();
	await preview.locator("iframe.pfpdf-live-iframe").waitFor({ state: "hidden" });
	await page.evaluate(async ({ folder, renamedFolder }) => {
		const { vault } = globalThis.app;
		await vault.rename(vault.getAbstractFileByPath(folder), renamedFolder);
	}, { folder, renamedFolder });
	await target.filter({ hasText: "Folder · " + renamedFolder }).waitFor();
	await page.evaluate(async path => { await globalThis.app.vault.create(path, "# Restored chapter"); }, replacement);
	await blocks(replacement).first().waitFor({ state: "attached" });
	await frame.locator(".notebook-cover").waitFor({ state: "attached" });
	assert.equal(await template.inputValue(), "notebook");
	return "Completed and rendered a citation from another chapter. Restored distinct file selections after release and the folder selection after reopen. Verified one collection per sibling rename, first/last deletion, recovery after renaming an empty pinned folder, and the missing-template explanation.";
}
