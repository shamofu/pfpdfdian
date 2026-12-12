import assert from "node:assert/strict";

export async function checkFrontMatterPresets(page) {
	const values = select => select.evaluate(el => Array.from(el.options, option => option.value));
	const header = page.locator(".pfpdfdian-preview-container").getByRole("combobox", { name: "Template", exact: true });
	const templates = ["", "default", "academic", "book", "compact", "notebook", "pfn", "technical"];
	assert.deepEqual(await values(header), [...templates, "choose-local"]);

	await page.evaluate(() => {
		const { workspace, commands } = globalThis.app;
		workspace.setActiveLeaf(globalThis.__pfpdfE2eMdLeaf, { focus: true });
		commands.executeCommandById("pfpdfdian:edit-frontmatter");
	});
	const modal = page.locator(".pfpdf-frontmatter-modal");
	const dropdown = label => modal.locator(".setting-item")
		.filter({ has: page.getByText(label, { exact: true }) })
		.getByRole("combobox");
	assert.deepEqual(await values(dropdown("Template")), templates);
	assert.equal(await dropdown("Template").inputValue(), "default");
	assert.deepEqual(await values(dropdown("Page size")), [
		"", "A4", "A3", "A5", "JIS-B4", "JIS-B5", "ISO-B4", "ISO-B5", "Letter", "Legal", "__custom__",
	]);
	assert.deepEqual(await values(dropdown("Text direction (dir)")), ["", "auto", "ltr", "rtl"]);
	await modal.getByRole("button", { name: "Cancel" }).click();
	await modal.waitFor({ state: "hidden" });
	return "Verified template choices in the preview and the order of the front matter dropdowns.";
}
