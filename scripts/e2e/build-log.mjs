import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";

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

export async function checkBuildLog(page, root, runtime, browserPath) {
	const command = `"${process.execPath}" "${join(root, "tests/e2e/fixtures/streaming-pfpdf.mjs")}"`;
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

export async function checkJapaneseBuild(page, root, browserPath) {
	const command = `"${process.execPath}" "${join(root, "scripts/e2e/stub-pfpdf.mjs")}"`;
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
