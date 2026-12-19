import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildMinimalPdfBuffer } from "./stub-pfpdf.mjs";
import { bounded } from "./timing.mjs";

async function openBuildNote(page, command, browserPath, note, showNotice = false) {
	await page.evaluate(async ({ command, browserPath, note, showNotice }) => {
		const { commands, plugins, vault, workspace } = globalThis.app;
		const plugin = plugins.plugins.pfpdfdian;
		Object.assign(plugin.settings, {
			pfpdfCommand: command, browserPath, extraArgs: "", pdfOutputMode: "temp",
			defaultBuildScope: "file", customTemplatePath: "", hasSeenPdfRendererNotice: !showNotice,
		});
		await plugin.saveSettings();
		for (const leaf of workspace.getLeavesOfType("pfpdfdian-preview")) leaf.detach();
		plugin.notifySettingsChanged();
		const file = await vault.create(note, "# PDF\n\nBuild log test.\n");
		const editor = workspace.getLeaf("tab");
		await editor.openFile(file);
		workspace.setActiveLeaf(editor, { focus: true });
		commands.executeCommandById("pfpdfdian:open-preview");
	}, { command, browserPath, note, showNotice });
	const preview = page.locator(".pfpdfdian-preview-container");
	await preview.locator("iframe.pfpdf-live-iframe").waitFor();
	return preview;
}

export async function checkPendingCancellation(page, command, runtime, browserPath) {
	const note = "Pending PDF.md";
	const preview = await openBuildNote(page, command, browserPath, note);
	await preview.frameLocator("iframe.pfpdf-live-iframe").getByText("Build log test.", { exact: true }).first().waitFor();
	const build = preview.getByRole("button", { name: "Build PDF", exact: true });
	const cancel = preview.getByRole("button", { name: "Cancel", exact: true });
	const directory = await mkdtemp(join(runtime, "pending-"));
	const output = join(directory, "Pending PDF.pdf");
	const previous = buildMinimalPdfBuffer("Keep this PDF");
	await writeFile(output, previous);
	for (const exporting of [false, true]) {
		const pending = await page.evaluateHandle(({ directory, note }) => {
			const { plugins, vault } = globalThis.app;
			const plugin = plugins.plugins.pfpdfdian;
			const { pdfOutputMode, customOutputDir } = plugin.settings;
			Object.assign(plugin.settings, { pdfOutputMode: "custom", customOutputDir: directory });
			const read = vault.read;
			const build = plugin.buildPdfOnDemand;
			const release = Promise.withResolvers();
			const requests = [];
			const jobs = [];
			let starts = 0;
			let reading = false;
			vault.read = async function (file) {
				if (file.path === note && requests.length) {
					reading = true;
					await release.promise;
				}
				return read.call(this, file);
			};
			plugin.buildPdfOnDemand = function (options) {
				requests.push(options.exportPermanent);
				const callbacks = options.callbacks;
				const result = build.call(this, {
					...options,
					callbacks: { ...callbacks, onStart(info) { starts++; callbacks?.onStart?.(info); } },
				});
				jobs.push(result);
				return result;
			};
			return {
				get reading() { return reading; },
				async finish() {
					vault.read = read;
					plugin.buildPdfOnDemand = build;
					release.resolve();
					try {
						await Promise.all(jobs);
						return { requests, starts };
					} finally {
						Object.assign(plugin.settings, { pdfOutputMode, customOutputDir });
					}
				},
			};
		}, { directory, note });
		let observed;
		try {
			if (exporting) {
				await page.evaluate(() => { globalThis.app.commands.executeCommandById("pfpdfdian:export-pdf"); });
			} else {
				await build.click();
			}
			await page.waitForFunction(state => state.reading, pending);
			await cancel.click();
		} finally {
			observed = await bounded(pending.evaluate(state => state.finish()), 30_000, "settling cancelled PDF work");
			await pending.dispose();
		}
		assert.deepEqual(observed, { requests: [exporting], starts: 0 });
		assert.deepEqual(await readFile(output), previous);
		await build.waitFor();
	}
	return "Cancelling a pending export or build submitted no extra request, started no CLI and preserved the existing PDF.";
}

export async function checkBuildLog(page, command, runtime, browserPath) {
	const preview = await openBuildNote(page, command, browserPath, "Streaming log.md");
	const toggle = preview.getByRole("button", { name: "Toggle build log", exact: true });
	const build = preview.getByRole("button", { name: "Build PDF", exact: true });
	const cancel = preview.getByRole("button", { name: "Cancel", exact: true });
	const handle = preview.getByRole("separator", { name: "Resize drawer", exact: true });
	const drawer = preview.locator(".pfpdfdian-drawer-container");
	const log = preview.locator(".pfpdfdian-build-log");
	const pane = preview.locator(".pfpdfdian-build-log-pane");
	await page.emulateMedia({ reducedMotion: "no-preference" });
	for (const mode of ["success", "failure", "cancel"]) {
		if (mode === "cancel") await page.emulateMedia({ reducedMotion: "reduce" });
		const directory = await mkdtemp(join(runtime, "stream-" + mode + "-"));
		await page.evaluate(async ({ mode, directory }) => {
			const plugin = globalThis.app.plugins.plugins.pfpdfdian;
			plugin.settings.extraArgs = `--fixture-mode ${mode} --fixture-directory "${directory}"`;
			await plugin.saveSettings();
		}, { mode, directory });
		await build.click();
		await cancel.waitFor();
		await log.locator(".pfpdfdian-build-log-stdout", { hasText: mode + " output 100" }).waitFor();
		await log.locator(".pfpdfdian-build-log-stderr", { hasText: "組版の途中経過" }).waitFor();
		assert.equal(await toggle.getAttribute("aria-expanded"), "true");
		const hasHeightTransition = await drawer.evaluate(el => {
			const style = getComputedStyle(el);
			return style.transitionProperty.split(", ").some(name => name === "height" || name === "all")
				&& style.transitionDuration.split(", ").some(duration => parseFloat(duration) > 0);
		});
		assert.equal(hasHeightTransition, mode !== "cancel", "The height transition must honor reduced motion.");
		if (mode === "cancel") {
			assert.doesNotMatch(await log.innerText(), /failure next page/);
			await cancel.click();
			await build.waitFor();
			assert.equal(await toggle.getAttribute("aria-expanded"), "true");
			await log.locator(".pfpdfdian-build-log-system", { hasText: "[Cancelled]" }).waitFor();
			assert.equal(await log.locator(".pfpdfdian-build-log-failure").count(), 0);
			continue;
		}
		if (mode === "success") {
			await page.waitForFunction(() => {
				const el = document.querySelector(".pfpdfdian-build-log-pane");
				return el && el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
			});
			const settleDrawer = () => drawer.evaluate(el => Promise.allSettled(el.getAnimations().map(animation => animation.finished)));
			await settleDrawer();
			const beforeHeight = (await drawer.boundingBox()).height;
			const beforeValue = Number(await handle.getAttribute("aria-valuenow"));
			await handle.press("ArrowUp");
			assert.ok(Number(await handle.getAttribute("aria-valuenow")) > beforeValue);
			await settleDrawer();
			assert.ok((await drawer.boundingBox()).height > beforeHeight + 2);
			const resized = Number(await handle.getAttribute("aria-valuenow"));
			const bounds = await handle.boundingBox();
			const x = bounds.x + bounds.width / 2;
			const y = bounds.y + bounds.height / 2;
			await page.mouse.move(x, y);
			await page.mouse.down();
			await page.mouse.move(x, y + 32, { steps: 4 });
			await page.mouse.up();
			assert.ok(Number(await handle.getAttribute("aria-valuenow")) < resized, "Dragging down must shrink the drawer.");
			await pane.evaluate(el => new Promise(resolve => {
				if (el.scrollTop === 0) return resolve();
				el.addEventListener("scroll", () => resolve(), { once: true });
				el.scrollTop = 0;
			}));
			await writeFile(join(directory, "continue"), "");
			await log.getByText(mode + " next page", { exact: false }).last().waitFor();
			assert.ok(await pane.evaluate(el => el.scrollTop < 2), "Reading earlier lines must suspend auto-scroll.");
			await toggle.click();
			assert.equal(await toggle.getAttribute("aria-expanded"), "false");
			await pane.waitFor({ state: "hidden" });
			await toggle.click();
			await pane.waitFor();
			assert.match(await log.innerText(), /success next page/);
		} else {
			await toggle.click();
			await pane.waitFor({ state: "hidden" });
			await writeFile(join(directory, "continue"), "");
		}
		await writeFile(join(directory, "finish"), "");
		await build.waitFor();
		if (mode === "success") {
			await preview.locator(".pfpdfdian-pdf-canvas").first().waitFor();
			await pane.waitFor({ state: "hidden" });
			assert.equal(await toggle.getAttribute("aria-expanded"), "false");
			await toggle.click();
			await log.filter({ hasText: "Stub pfpdf built:" }).waitFor();
			await toggle.click();
		} else {
			await log.filter({ hasText: "fixture rendering failed" }).waitFor();
			await log.locator(".pfpdfdian-build-log-failure", {
				hasText: "[pfpdf MathJax/content validation error (exit code 2)]",
			}).waitFor();
			assert.equal(await toggle.getAttribute("aria-expanded"), "true");
			await toggle.click();
		}
	}
	await page.emulateMedia({ reducedMotion: null });
	return "Read both CLI streams before process exit, resized with keyboard and pointer, preserved scroll position, and checked log visibility after success, failure and cancellation.";
}

export async function checkJapaneseBuild(page, command, browserPath) {
	const preview = await openBuildNote(page, command, browserPath, "日本語の確認.md", true);
	const buildName = "PDF をビルド";
	await preview.getByRole("button", { name: buildName, exact: true }).click();
	const notice = page.locator(".modal").filter({ hasText: "初めて PDF を作成する前に" });
	const disclosure = await notice.locator("p").innerText();
	for (const subject of ["権限", "ファイル", "スクリプト"]) assert.ok(disclosure.includes(subject));
	await notice.getByRole("button", { name: "キャンセル", exact: true }).waitFor();
	await notice.getByRole("button", { name: buildName, exact: true }).click();
	await preview.locator(".pfpdfdian-pdf-canvas").first().waitFor();
	await preview.getByRole("button", { name: "ビルドログを開閉", exact: true }).click();
	const log = preview.locator(".pfpdfdian-build-log");
	await log.filter({ hasText: "Stub pfpdf built:" }).waitFor();
	assert.match(await log.innerText(), /成功/);
}
