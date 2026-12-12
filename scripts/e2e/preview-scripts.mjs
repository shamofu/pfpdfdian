import assert from "node:assert/strict";

export async function checkScriptSync(page) {
	const second = await page.evaluateHandle(async () => {
		const { vault, workspace } = globalThis.app;
		const file = await vault.create("Script peer.md", globalThis.__pfpdfE2eMdLeaf.view.editor.getValue());
		const leaf = workspace.getLeaf("split", "horizontal");
		await leaf.setViewState({ type: "pfpdfdian-preview", active: true });
		leaf.view.bindFile(file, true);
		return { leaf, file };
	});
	const previews = page.locator(".pfpdfdian-preview-container");
	const checkBoth = async enabled => {
		for (const preview of [previews.first(), previews.nth(1)]) {
			const scripts = preview.getByLabel("Run scripts", { exact: true });
			assert.equal(await scripts.isChecked(), enabled, "Run scripts must agree in both previews");
			const frame = preview.frameLocator("iframe.pfpdf-live-iframe");
			const target = frame.locator("#e2e-script-target");
			await target.filter({ hasText: enabled ? "script-executed" : "pending" }).waitFor({ state: "attached" });
			assert.equal(Boolean(await target.getAttribute("data-boot-id")), enabled);
			const policy = await frame.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
			assert.equal(policy.includes("script-src-attr 'none'"), !enabled);
		}
	};
	try {
		await checkBoth(true);
		const toolbar = previews.filter({ has: page.locator(".pfpdfdian-status-target", { hasText: "Sample.md" }) });
		await toolbar.getByRole("button", { name: "Preview options" }).click();
		await toolbar.getByRole("checkbox", { name: "Run scripts" }).uncheck();
		await page.keyboard.press("Escape");
		await page.waitForFunction(async () =>
			(await globalThis.app.plugins.plugins.pfpdfdian.loadData()).enableScriptsInLivePreview === false);
		await checkBoth(false);

		await page.evaluate(async () => {
			const frames = document.querySelectorAll("iframe.pfpdf-live-iframe");
			const reloads = Array.from(frames, frame => new Promise(resolve =>
				frame.addEventListener("load", () => resolve(), { once: true })));
			globalThis.app.commands.executeCommandById("pfpdfdian:rerun-scripts");
			await Promise.all(reloads);
		});
		await checkBoth(false);

		await page.evaluate(async () => {
			const settings = globalThis.app.setting.pluginTabs.find(tab => tab.id === "pfpdfdian");
			await settings.setControlValue("enableScriptsInLivePreview", true);
		});
		await checkBoth(true);

		await page.evaluate(async () => {
			const { commands, plugins } = globalThis.app;
			const plugin = plugins.plugins.pfpdfdian;
			const save = plugin.saveData;
			try {
				plugin.saveData = async () => { throw new Error("Simulated write failure"); };
				await commands.commands["pfpdfdian:toggle-scripts"].callback();
			} finally {
				plugin.saveData = save;
			}
		});
		await page.locator(".notice").filter({ hasText: "Could not save the Live Preview script setting" }).waitFor();
		await checkBoth(false);

		await second.evaluate(({ file }) => globalThis.app.vault.delete(file));
		const emptyFrame = previews.locator("iframe.pfpdf-live-iframe[hidden]");
		await emptyFrame.waitFor({ state: "attached" });
		await toolbar.getByRole("button", { name: "Preview options" }).click();
		await toolbar.getByRole("checkbox", { name: "Run scripts" }).check();
		await page.keyboard.press("Escape");
		await toolbar.frameLocator("iframe.pfpdf-live-iframe").locator("#e2e-script-target[data-boot-id]").waitFor({ state: "attached" });
		assert.ok(await emptyFrame.evaluate(frame => !frame.srcdoc), "Enabling scripts must not reload a deleted note");
	} finally {
		await second.evaluate(({ leaf }) => leaf.detach());
		await second.dispose();
	}
}
