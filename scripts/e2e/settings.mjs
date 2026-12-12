import assert from "node:assert/strict";
import { join } from "node:path";
import { waitForPluginReady } from "./application.mjs";
import { checkJapaneseBrowserPicker } from "./browser-picker.mjs";
import { checkJapaneseBuild } from "./build-log.mjs";
import { installedBrowserPath } from "./policy-checks.mjs";
import { waitFor } from "./timing.mjs";

const EXPECTED_COMMANDS = [
	"pfpdfdian:open-preview",
	"pfpdfdian:build-pdf",
	"pfpdfdian:export-pdf",
	"pfpdfdian:edit-frontmatter",
	"pfpdfdian:rerun-scripts",
	"pfpdfdian:toggle-scripts",
	"pfpdfdian:run-doctor",
];

export async function checkCleanLoad(page, distManifest, resultsDir) {
	const info = await page.evaluate((expectedCommands) => {
		const app = globalThis.app;
		const plugin = app.plugins.plugins.pfpdfdian;
		const registeredCommands = expectedCommands.filter((id) =>
			Boolean(app.commands.commands[id]),
		);
		return {
			version: plugin?.manifest?.version ?? null,
			settings: structuredClone(plugin?.settings ?? null),
			vaultFiles: app.vault.getFiles().map(file => file.path),
			registeredCommands,
		};
	}, EXPECTED_COMMANDS);

	assert.equal(info.version, distManifest.version);
	assert.deepEqual(info.vaultFiles, []);
	assert.deepEqual(info.registeredCommands, EXPECTED_COMMANDS);
	assert.equal(info.settings.enableScriptsInLivePreview, true);
	assert.equal(info.settings.allowExternalResourcesInLivePreview, false);
	assert.equal(info.settings.defaultBuildScope, "file");
	assert.equal(info.settings.pdfOutputMode, "temp");
	assert.equal(info.settings.browserPath, "");

	await page.screenshot({ path: join(resultsDir, "ready.png") });
	return `Loaded pfpdfdian v${info.version} with ${info.registeredCommands.length} commands and clean defaults.`;
}

export async function checkSearchableSettings(page, root) {
	await page.evaluate(() => {
		globalThis.app.setting.open();
		globalThis.app.setting.openTabById("pfpdfdian");
	});
	const stub = `"${process.execPath}" "${join(root, "scripts", "e2e", "stub-pfpdf.mjs")}"`;
	try {
		const settingsPage = await waitFor(async () => {
			for (const candidate of page.context().pages()) {
				if (await candidate.getByPlaceholder("pfpdf", { exact: true }).isVisible()) return candidate;
			}
			return null;
		}, 20_000, "the plugin settings window");
		const command = settingsPage.getByPlaceholder("pfpdf", { exact: true });
		const browserField = settingsPage.locator(".setting-item")
			.filter({ hasText: "Chromium executable path" }).getByRole("textbox");
		const debounce = settingsPage.getByPlaceholder("50", { exact: true });
		assert.equal(await debounce.inputValue(), "50");
		assert.equal(await browserField.inputValue(), "");
		await command.fill("  " + stub + "  ");
		await command.press("Tab");
		await page.waitForFunction(async (value) =>
			(await globalThis.app.plugins.plugins.pfpdfdian.loadData())?.pfpdfCommand === value, stub);
		await settingsPage.getByRole("button", { name: "Run pfpdf --doctor" }).click();
		await settingsPage.locator(".pfpdfdian-doctor-output").filter({ hasText: "pfpdf stub doctor ok" }).waitFor();
		await browserField.fill(installedBrowserPath());
		await browserField.press("Tab");
		await page.waitForFunction(async value =>
			(await globalThis.app.plugins.plugins.pfpdfdian.loadData())?.browserPath === value, installedBrowserPath());
		await debounce.fill("75");
		await debounce.press("Tab");
		await page.waitForFunction(async () =>
			(await globalThis.app.plugins.plugins.pfpdfdian.loadData())?.liveDebounceMs === 75);
		await command.fill("");
		await browserField.fill("");
		await debounce.fill("50");
		await debounce.press("Tab");
		await page.waitForFunction(async () => {
			const settings = await globalThis.app.plugins.plugins.pfpdfdian.loadData();
			return settings?.pfpdfCommand === "pfpdf" && settings.browserPath === "" && settings.liveDebounceMs === 50;
		});
	} finally {
		await page.evaluate(() => globalThis.app.setting.close());
	}
	return "Rendered plugin settings, persisted normalized values, and ran the CLI diagnostic from the settings tab.";
}

export async function checkJapaneseInterface(page, browserCache, root, resultsDir, selectedBrowser) {
	await page.evaluate(() => localStorage.setItem("language", "ja"));
	await page.reload({ waitUntil: "commit" });
	await waitForPluginReady(page, 30_000);
	await checkJapaneseBrowserPicker(page, browserCache, root, resultsDir);
	await checkJapaneseBuild(page, root, selectedBrowser);
	return "Opened Japanese settings and disclosure, selected a cached browser with a wrapped, left-aligned path, and built a PDF with the original CLI output.";
}
