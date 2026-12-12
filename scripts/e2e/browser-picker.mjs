import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

async function windowShowing(page, locator) {
	const deadline = Date.now() + 15000;
	do {
		for (const candidate of page.context().pages()) {
			if (await locator(candidate).isVisible()) return candidate;
		}
		await delay(50);
	} while (Date.now() < deadline);
	throw new Error("The expected browser setting or picker window did not open");
}

async function openSettings(page) {
	await page.evaluate(() => {
		globalThis.app.setting.open();
		globalThis.app.setting.openTabById("pfpdfdian");
	});
	return windowShowing(page, p => p.getByRole("button", { name: /^Find installed browsers/ }));
}

function browserRow(settings) {
	return settings.locator(".setting-item").filter({ has: settings.getByRole("textbox", { name: "Chromium executable path" }) });
}

async function waitSaved(page, key, value) {
	await page.waitForFunction(async ({ key, value }) => {
		const plugin = globalThis.app.plugins.plugins.pfpdfdian;
		return plugin.settings[key] === value && (await plugin.loadData())?.[key] === value;
	}, { key, value });
}

async function openPicker(page, row) {
	await row.getByRole("button", { name: /^Find installed browsers/ }).click();
	const modal = await windowShowing(page, p => p.getByText("Installed browsers", { exact: true }));
	await modal.getByRole("status").filter({ hasText: "The pfpdf default browser is not installed." }).waitFor();
	return modal;
}

async function closePicker(modal, choice) {
	if (choice) await modal.getByRole("button").filter({ has: modal.getByText(choice, { exact: true }) }).click();
	else await modal.getByRole("button", { name: "Cancel", exact: true }).click();
	await modal.getByText("Installed browsers", { exact: true }).waitFor({ state: "hidden" });
}

async function assertBlocked(page, title) {
	const blocked = await page.evaluate(async () => {
		const { vault, plugins } = globalThis.app;
		const targetFile = vault.getAbstractFileByPath("Offline PDF.md");
		const results = [];
		for (const exportPermanent of [false, true]) {
			let starts = 0;
			const result = await plugins.plugins.pfpdfdian.buildPdfOnDemand({ targetFile, exportPermanent,
				callbacks: { onStart: () => { starts++; } } });
			results.push({ starts, success: result?.success ?? false });
		}
		return results;
	});
	assert.deepEqual(blocked, [{ starts: 0, success: false }, { starts: 0, success: false }], title);
}

export async function checkBrowserPicker(page, root, browserPath) {
	const command = `"${join(root, "node_modules", ".bin", process.platform === "win32" ? "pfpdf.cmd" : "pfpdf")}"`;
	await page.evaluate(async command => {
		const { vault, plugins } = globalThis.app;
		const plugin = plugins.plugins.pfpdfdian;
		await vault.create("Offline PDF.md", "# Offline PDF\n\nA local document.\n");
		Object.assign(plugin.settings, { pfpdfCommand: command, browserPath: "", extraArgs: "", pdfOutputMode: "temp", customTemplatePath: "" });
		await plugin.saveSettings();
	}, command);
	const settings = await openSettings(page);
	const row = browserRow(settings);
	const field = row.getByRole("textbox");
	let saved;
	let detail;
	try {
		await assertBlocked(page, "An absent default browser must stop Build and Export before the CLI starts");
		await windowShowing(page, p => p.locator(".notice").filter({ hasText: /choose Find installed browsers/i }).first());
		const picker = await openPicker(page, row);
		const paths = await picker.locator(".pfpdfdian-browser-candidate small").allTextContents();
		const canonical = path => {
			const resolved = realpathSync.native(path);
			return process.platform === "win32" ? resolved.toLowerCase() : resolved;
		};
		const expectedPath = canonical(browserPath);
		const listed = paths.find(path => canonical(path) === expectedPath);
		assert.ok(listed || process.env.PFPDF_BROWSER_PATH, "Expected the installed system browser in the picker: " + browserPath);
		const choice = listed ?? paths[0];
		saved = listed ?? browserPath;
		if (!choice) {
			await picker.getByText("chrome://version", { exact: true }).waitFor();
			await picker.getByText("edge://version", { exact: true }).waitFor();
			await picker.getByText(/Copy the Executable Path and paste it/i).waitFor();
		}
		await closePicker(picker);
		await waitSaved(page, "browserPath", "");
		if (choice) await closePicker(await openPicker(page, row), choice);
		else await field.fill(browserPath);
		await waitSaved(page, "browserPath", choice ?? browserPath);
		assert.equal(await field.inputValue(), choice ?? browserPath);
		await closePicker(await openPicker(page, row));
		await waitSaved(page, "browserPath", choice ?? browserPath);

		const flag = `--browser-path "${browserPath}"`;
		for (const [key, cliField, base, source] of [
			["extraArgs", settings.getByPlaceholder("--log-level debug", { exact: true }), "", /--browser-path is set in Extra CLI arguments/i],
			["pfpdfCommand", settings.getByPlaceholder("pfpdf", { exact: true }), command, /--browser-path is set in pfpdf command/i],
		]) {
			const configured = base ? base + " " + flag : flag;
			await cliField.fill(configured);
			await cliField.press("Tab");
			await waitSaved(page, key, configured);
			await row.getByText(source).waitFor();
			assert.ok(await field.isDisabled());
			assert.ok(await row.getByRole("button", { name: /^Find installed browsers/ }).isDisabled());
			await assertBlocked(page, "Duplicate browser options must stop Build and Export before the CLI starts");
			const duplicate = key === "pfpdfCommand" ? "Chromium executable path and pfpdf command" : "Chromium executable path and Extra CLI arguments";
			await windowShowing(page, p => p.locator(".notice").filter({ hasText: duplicate }).first());
			if (key === "pfpdfCommand") {
				await row.getByRole("button", { name: "Clear saved path" }).click();
				await waitSaved(page, "browserPath", "");
				await row.getByText(source).waitFor();
			}
			const titled = (base + ' --title "--browser-path"').trim();
			await cliField.fill(titled);
			await cliField.press("Tab");
			await waitSaved(page, key, titled);
			await row.getByRole("textbox", { disabled: false }).waitFor();
			assert.ok(await row.getByRole("button", { name: /^Find installed browsers/ }).isEnabled());
			await cliField.fill(base);
			await cliField.press("Tab");
			await waitSaved(page, key, base);
		}
		if (listed) {
			await closePicker(await openPicker(page, row), listed);
			detail = "Selected the detected browser in the picker.";
		} else {
			await field.fill(browserPath);
			detail = choice ? "Selected a detected browser, then entered the portable executable manually."
				: "Verified the empty-list instructions and entered the portable executable manually.";
		}
		await waitSaved(page, "browserPath", saved);
	} finally {
		await page.evaluate(() => globalThis.app.setting.close());
	}
	await checkSavedBrowser(page, saved);
	return { saved, detail: detail + " Cancelled with empty and saved settings, verified both CLI argument sources and duplicate protection, and reopened Settings." };
}

export async function checkSavedBrowser(page, browserPath) {
	const settings = await openSettings(page);
	try {
		assert.equal(await browserRow(settings).getByRole("textbox").inputValue(), browserPath);
		await waitSaved(page, "browserPath", browserPath);
	} finally {
		await page.evaluate(() => globalThis.app.setting.close());
	}
}

function readPickerCommands(page) {
	return page.evaluate(async () => {
		const plugin = globalThis.app.plugins.plugins.pfpdfdian;
		const persisted = await plugin.loadData();
		return {
			currentCommand: plugin.settings.pfpdfCommand,
			persistedCommand: persisted?.pfpdfCommand ?? null,
		};
	});
}

function readPickerState(modal) {
	return modal.evaluateAll(([element]) => element ? {
		status: element.querySelector('[role="status"]')?.textContent ?? null,
		candidatePaths: [...element.querySelectorAll(".pfpdfdian-browser-candidate small")].map(path => path.textContent),
	} : null);
}

export async function checkJapaneseBrowserPicker(page, browserCache, root, resultsDir) {
	// This executable-shaped fixture exercises discovery and persistence. It is
	// never launched. The offline build test exercises an actual browser.
	const fixture = join(browserCache, "chrome", process.platform === "linux"
		? "linux-157.0.8103.78/chrome-linux64/chrome"
		: "win64-157.0.8103.78/chrome-win64/chrome.exe");
	await mkdir(dirname(fixture), { recursive: true });
	await writeFile(fixture, "", { mode: 0o755 });
	const command = `"${process.execPath}" "${join(root, "node_modules/@pfnet-research/pfpdf/dist/launcher.js")}"`;
	const pickerModal = p => p.locator(".modal").filter({ has: p.locator(".pfpdfdian-browser-candidates") });
	let activeWindow = page;
	let commands = { currentCommand: null, persistedCommand: null };
	let pickerState = { status: null, candidatePaths: [] };
	try {
		await page.evaluate(async command => {
			const plugin = globalThis.app.plugins.plugins.pfpdfdian;
			Object.assign(plugin.settings, { pfpdfCommand: command, browserPath: "", extraArgs: "" });
			await plugin.saveSettings();
			globalThis.app.setting.open();
			globalThis.app.setting.openTabById("pfpdfdian");
		}, command);
		const find = p => p.getByRole("button", { name: /^インストール済みのブラウザーを探す/ });
		activeWindow = await windowShowing(page, find);
		await activeWindow.getByText("pfpdf コマンド", { exact: true }).first().waitFor();
		commands = await readPickerCommands(page);
		assert.equal(commands.currentCommand, command, "The active pfpdf command changed before opening the Japanese picker.");
		assert.equal(commands.persistedCommand, command, "The persisted pfpdf command differs from the Japanese picker fixture.");
		await find(activeWindow).click();
		activeWindow = await windowShowing(page, pickerModal);
		const picker = pickerModal(activeWindow);
		await picker.getByText("インストール済みのブラウザー", { exact: true }).waitFor();
		await picker.getByRole("status").filter({ hasText: /\S/, hasNotText: "インストール済みのブラウザーを確認中…" }).waitFor();
		pickerState = await readPickerState(picker) ?? pickerState;
		assert.equal(pickerState.status, "pfpdf の既定のブラウザーが見つかりました。", "The Japanese picker did not find the fixture's managed browser.");
		assert.ok(pickerState.candidatePaths.includes(fixture), `Expected the Japanese picker to list ${fixture}. Candidates: ${JSON.stringify(pickerState.candidatePaths)}`);
		const card = picker.getByRole("button").filter({ has: activeWindow.getByText(fixture, { exact: true }) });
		const geometry = await card.evaluate(button => {
			const modal = button.closest(".modal");
			modal.style.width = "300px";
			modal.style.minWidth = "0";
			const box = button.getBoundingClientRect();
			const css = getComputedStyle(button);
			const expected = box.left + parseFloat(css.borderLeftWidth) + parseFloat(css.paddingLeft);
			const rects = child => {
				const range = button.ownerDocument.createRange();
				range.selectNodeContents(child);
				return [...range.getClientRects()].filter(rect => rect.width > 0);
			};
			const label = rects(button.querySelector("span"));
			const path = rects(button.querySelector("small"));
			return { nameOffset: label[0].left - expected, pathOffsets: path.map(r => r.left - expected),
				fits: path.every(r => r.right <= box.right + 1) };
		});
		assert.ok(Math.abs(geometry.nameOffset) <= 2, "Browser name must start at the button's left padding.");
		assert.ok(geometry.pathOffsets.length >= 2, "Expected a long executable path to wrap in the narrow picker.");
		assert.ok(geometry.pathOffsets.every(offset => Math.abs(offset) <= 2) && geometry.fits,
			"Every wrapped path line must align with the browser name and fit inside its button.");
		await card.click();
		await waitSaved(page, "browserPath", fixture);
	} catch (error) {
		const screenshot = activeWindow.isClosed() ? page : activeWindow;
		await Promise.allSettled([
			screenshot.screenshot({ path: join(resultsDir, "japanese-browser-picker.png"), timeout: 5000 }),
			(async () => {
				const state = await readPickerState(pickerModal(screenshot)).catch(() => null);
				const actualCommands = await readPickerCommands(page).catch(() => commands);
				const report = {
					error: String(error), expectedPath: fixture, expectedCommand: command,
					...actualCommands, ...(state ?? pickerState),
				};
				await writeFile(join(resultsDir, "japanese-browser-picker.json"), JSON.stringify(report, null, 2));
			})(),
		]);
		await page.evaluate(() => globalThis.app.setting.close()).catch(() => {});
		throw error;
	}
	await page.evaluate(() => globalThis.app.setting.close());
}
