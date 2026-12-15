import assert from "node:assert/strict";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { installStubPfpdf, pfpdfCommand } from "./pfpdf-fixture.mjs";
import { installedBrowserPath } from "./policy-checks.mjs";

async function setSetting(page, key, value) {
	await page.evaluate(async ({ key, value }) => {
		const tab = globalThis.app.setting.pluginTabs.find(tab => tab.id === "pfpdfdian");
		await tab.setControlValue(key, value);
	}, { key, value });
}

async function assertBlockedBuilds(page) {
	const result = await page.evaluate(async browserPath => {
		const { vault, plugins } = globalThis.app;
		const plugin = plugins.plugins.pfpdfdian;
		const targetFile = vault.getFileByPath("Setup.md");
		const builds = [];
		let starts = 0;
		const previous = { browserPath: plugin.settings.browserPath, hasSeenPdfRendererNotice: plugin.settings.hasSeenPdfRendererNotice };
		try {
			Object.assign(plugin.settings, { browserPath, hasSeenPdfRendererNotice: true });
			for (const exportPermanent of [false, true]) {
				builds.push(await plugin.buildPdfOnDemand({
					targetFile, exportPermanent, callbacks: { onStart: () => { starts++; } },
				}));
			}
			const doctor = await plugin.runDoctorDiagnostics();
			return { builds, starts, success: doctor.success, reason: doctor.classification };
		} finally {
			Object.assign(plugin.settings, previous);
		}
	}, installedBrowserPath());
	assert.deepEqual(result.builds, [null, null]);
	assert.equal(result.starts, 0);
	assert.equal(result.success, false);
	assert.match(result.reason, /pfpdf/i);
}

async function checkPinnedRecovery(page) {
	await page.evaluate(async () => {
		const { workspace, vault } = globalThis.app;
		const pane = workspace.getLeaf("split", "vertical");
		await pane.setViewState({ type: "pfpdfdian-preview", active: true });
		const [first, second] = workspace.getLeavesOfType("pfpdfdian-preview");
		first.view.bindFile(vault.getFileByPath("Setup.md"), true);
		second.view.bindFile(vault.getFileByPath("Recovery.md"), true);
	});
	const pinned = page.locator(".pfpdfdian-preview-container").filter({
		has: page.locator(".pfpdfdian-status-target", { hasText: "Recovery" }),
	});
	await pinned.getByRole("button", { name: "Preview options" }).click();
	await pinned.getByRole("checkbox", { name: "Pin preview" }).check();
	await pinned.getByRole("button", { name: "Preview options" }).click();
	await page.evaluate(async () => {
		const { workspace, vault } = globalThis.app;
		const editor = workspace.getLeavesOfType("markdown").find(leaf => leaf.view.file?.path === "Setup.md");
		await editor.openFile(vault.getFileByPath("Recovery.md"));
		workspace.setActiveLeaf(editor, { focus: true });
	});
	const bindings = () => page.evaluate(() => globalThis.app.workspace.getLeavesOfType("pfpdfdian-preview")
		.map(({ view }) => [view.isPinned(), view.getBoundFile()?.path]));
	for (const keepPin of [true, false]) {
		if (!keepPin) {
			await pinned.getByRole("button", { name: "Preview options" }).click();
			await pinned.getByRole("checkbox", { name: "Pin preview" }).uncheck();
			await pinned.getByRole("button", { name: "Preview options" }).click();
			await page.evaluate(() => {
				const { workspace } = globalThis.app;
				const editor = workspace.getLeavesOfType("markdown").find(leaf => leaf.view.file?.path === "Recovery.md");
				workspace.setActiveLeaf(editor, { focus: true });
			});
		}
		const expected = [[false, "Setup.md"], [keepPin, "Recovery.md"]];
		assert.deepEqual(await bindings(), expected);
		await setSetting(page, "pfpdfCommand", "node");
		await page.waitForFunction(() => document.querySelectorAll(".pfpdfdian-setup-required").length === 2);
		await setSetting(page, "pfpdfCommand", pfpdfCommand());
		await page.waitForFunction(() => document.querySelectorAll("iframe.pfpdf-live-iframe").length === 2);
		assert.deepEqual(await bindings(), expected);
	}
}

export async function checkPfpdfRequired(page, runtime) {
	const directory = join(runtime, "missing pfpdf");
	const theme = "Setup template";
	await setSetting(page, "pfpdfCommand", pfpdfCommand(directory));
	await setSetting(page, "customTemplatePath", theme);
	await page.evaluate(async theme => {
		const { vault, workspace, commands } = globalThis.app;
		await vault.createFolder(theme);
		await vault.create(theme + "/template.html",
			'<!doctype html><html><head></head><body><main id="setup-template" data-pfpdf-slot="content"></main></body></html>');
		await vault.create(theme + "/style.css", "body { margin: 0; }");
		await vault.create(theme + "/vivliostyle.css", "@page { margin: 20mm; }");
		await vault.create("setup.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>');
		await vault.create("setup.bib", "@book{setup, title={First}}");
		const file = await vault.create("Setup.md", [
			"---", "bibliography: setup.bib", "---", "![Figure](setup.svg)", "", "\\cite{setup}", "",
			'<div id="setup-script">Pending</div>', "", "<script>",
			'document.getElementById("setup-script").textContent = "Ran";', "</script>",
		].join("\n"));
		const editor = workspace.getLeaf("tab");
		await editor.openFile(file, { state: { mode: "source", source: true } });
		workspace.setActiveLeaf(editor, { focus: true });
		commands.executeCommandById("pfpdfdian:open-preview");
	}, theme);

	const preview = page.locator(".pfpdfdian-preview-container");
	const setup = preview.locator(".pfpdfdian-setup-required");
	const iframe = preview.locator("iframe.pfpdf-live-iframe");
	const localScript = preview.frameLocator("iframe.pfpdf-live-iframe")
		.locator("#setup-template #setup-script", { hasText: "Ran" });
	const highlighted = page.locator(".markdown-source-view .pfpdf-embedded-script-line").first();
	const checkUnavailable = async () => {
		await setup.filter({ hasText: /entry point is missing/i }).waitFor();
		await highlighted.waitFor({ state: "hidden" });
		assert.equal(await page.evaluate(() => globalThis.app.workspace
			.getLeavesOfType("pfpdfdian-preview")[0].view.isFileBound("Setup.md")), false);
		await iframe.waitFor({ state: "detached" });
	};
	const checkLocal = async () => {
		await localScript.waitFor({ state: "attached" });
		await highlighted.waitFor({ state: "attached" });
		await setup.waitFor({ state: "hidden" });
	};
	await checkUnavailable();
	await assertBlockedBuilds(page);

	await page.evaluate(async () => {
		const { workspace } = globalThis.app;
		const pane = workspace.getLeavesOfType("pfpdfdian-preview")[0];
		const state = pane.getViewState();
		pane.detach();
		await workspace.getLeaf("split", "vertical").setViewState({ ...state, active: true });
	});
	await checkUnavailable();
	await installStubPfpdf(directory);
	await setup.getByRole("button", { name: "Check again" }).click();
	await checkLocal();

	const status = preview.locator(".pfpdfdian-template-status");
	const template = await page.evaluate(async theme => {
		const { vault } = globalThis.app;
		const file = vault.getFileByPath(theme + "/template.html");
		const html = await vault.read(file);
		await vault.modify(file, html.replace("<main", '<div data-pfpdf-slot="unknown"></div><main'));
		return html;
	}, theme);
	await status.filter({ hasText: /Unknown template slot/i }).waitFor();
	await page.evaluate(async () => { await globalThis.app.commands.commands["pfpdfdian:rerun-scripts"].callback(); });
	assert.equal(await iframe.evaluate(frame => frame.hidden && !frame.srcdoc), true);
	await page.evaluate(async ({ theme, template }) => {
		const { vault } = globalThis.app;
		await vault.modify(vault.getFileByPath(theme + "/template.html"), template);
	}, { theme, template });
	await checkLocal();

	const gitTemplate = "git::https://example.invalid/template.git";
	await setSetting(page, "customTemplatePath", gitTemplate);
	await status.filter({ hasText: /Git templates are fetched during PDF builds/i }).waitFor();
	assert.doesNotMatch(await status.innerText(), /simplified preview/i);
	assert.equal(await setup.isVisible(), false);
	assert.equal(await iframe.evaluate(frame => frame.hidden && !frame.srcdoc), true);
	assert.ok(await preview.getByRole("button", { name: "Build PDF", exact: true }).isEnabled());
	await highlighted.waitFor({ state: "attached" });
	const build = () => page.evaluate(async browserPath => {
		const { workspace, plugins } = globalThis.app;
		const plugin = plugins.plugins.pfpdfdian;
		const previous = { browserPath: plugin.settings.browserPath, hasSeenPdfRendererNotice: plugin.settings.hasSeenPdfRendererNotice };
		try {
			Object.assign(plugin.settings, { browserPath, hasSeenPdfRendererNotice: true });
			await workspace.getLeavesOfType("pfpdfdian-preview")[0].view.triggerManualPdfBuild();
		} finally {
			Object.assign(plugin.settings, previous);
		}
	}, installedBrowserPath());
	const outdated = preview.locator(".pfpdfdian-pdf-outdated-banner");
	for (const [name, suffix] of [["setup.svg", "\n"], ["setup.bib", "\n@book{second, title={Second}}"]]) {
		await build();
		await preview.locator(".pfpdfdian-pdf-canvas").first().waitFor();
		assert.ok((await preview.locator(".pfpdfdian-build-log").textContent()).includes("--template " + gitTemplate));
		assert.equal(await outdated.isVisible(), false);
		await page.evaluate(async ({ name, suffix }) => {
			const { vault } = globalThis.app;
			await vault.append(vault.getFileByPath(name), suffix);
		}, { name, suffix });
		await outdated.waitFor({ timeout: 5000 });
	}
	await preview.getByRole("button", { name: "Live", exact: true }).click();
	await setSetting(page, "customTemplatePath", theme);
	await checkLocal();

	const finishBuild = await page.evaluateHandle(async browserPath => {
		const { vault, plugins } = globalThis.app;
		const plugin = plugins.plugins.pfpdfdian;
		const targetFile = vault.getFileByPath("Setup.md");
		const previous = { browserPath: plugin.settings.browserPath, hasSeenPdfRendererNotice: plugin.settings.hasSeenPdfRendererNotice };
		Object.assign(plugin.settings, { browserPath, hasSeenPdfRendererNotice: true });
		const reading = Promise.withResolvers();
		const release = Promise.withResolvers();
		const read = vault.read;
		vault.read = async function (file) {
			if (file === targetFile) {
				reading.resolve();
				await release.promise;
			}
			return read.call(this, file);
		};
		let starts = 0;
		const build = plugin.buildPdfOnDemand({ targetFile, callbacks: { onStart: () => { starts++; } } });
		await Promise.race([reading.promise, build.then(() => { throw new Error("Build ended before reading the source"); })]);
		return async () => {
			vault.read = read;
			release.resolve();
			const result = await build;
			Object.assign(plugin.settings, previous);
			return { starts, built: result?.success ?? false };
		};
	}, installedBrowserPath());
	await unlink(join(directory, "dist/launcher.js"));
	await checkUnavailable();
	const scriptsChanged = await page.evaluate(async () => {
		const { commands, plugins } = globalThis.app;
		const { settings } = plugins.plugins.pfpdfdian;
		const initial = settings.enableScriptsInLivePreview;
		await commands.commands["pfpdfdian:rerun-scripts"].callback();
		await commands.commands["pfpdfdian:toggle-scripts"].callback();
		return settings.enableScriptsInLivePreview !== initial;
	});
	assert.equal(scriptsChanged, false);
	await checkUnavailable();
	await page.evaluate(async () => {
		const { workspace, vault } = globalThis.app;
		const editor = workspace.getLeavesOfType("markdown").find(leaf => leaf.view.file?.path === "Setup.md");
		await editor.openFile(await vault.create("Recovery.md", "Current note"));
		workspace.setActiveLeaf(editor, { focus: true });
	});
	await installStubPfpdf(directory);
	await setup.getByRole("button", { name: "Check again" }).click();
	const recovered = preview.frameLocator("iframe.pfpdf-live-iframe").locator("#setup-template");
	await recovered.waitFor({ state: "attached" });
	const pending = await finishBuild.evaluate(finish => finish());
	await finishBuild.dispose();
	assert.deepEqual({ ...pending, note: (await recovered.innerText()).trim() },
		{ starts: 0, built: false, note: "Current note" });
	await page.evaluate(async () => {
		const { workspace, vault } = globalThis.app;
		const editor = workspace.getLeavesOfType("markdown").find(leaf => leaf.view.file?.path === "Recovery.md");
		await editor.openFile(vault.getFileByPath("Setup.md"), { state: { mode: "source", source: true } });
		workspace.setActiveLeaf(editor, { focus: true });
	});
	await checkLocal();
	await unlink(join(directory, "dist/launcher.js"));
	await checkUnavailable();
	await setSetting(page, "pfpdfCommand", pfpdfCommand());
	await checkLocal();

	await setSetting(page, "customTemplatePath", "");
	await preview.frameLocator("iframe.pfpdf-live-iframe").locator(".pfpdf-content #setup-script", { hasText: "Ran" }).waitFor();
	await status.waitFor({ state: "hidden" });
	await checkPinnedRecovery(page);
	await page.evaluate(() => {
		const { workspace } = globalThis.app;
		for (const pane of workspace.getLeavesOfType("pfpdfdian-preview")) pane.detach();
		workspace.getLeavesOfType("markdown").find(leaf => leaf.view.file?.path === "Recovery.md").detach();
	});
	return "Verified missing and removed CLI handling, restored panes, editor support, blocked builds, recheck and settings recovery, and Git template errors.";
}
