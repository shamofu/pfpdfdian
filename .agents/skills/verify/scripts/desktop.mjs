import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApplication } from "../../../../scripts/e2e/application.mjs";
import { pfpdfCommand } from "../../../../scripts/e2e/pfpdf-fixture.mjs";
import { installedBrowserPath, startOfflineProxy } from "../../../../scripts/e2e/policy-checks.mjs";
import { setPreviewCheckbox } from "../../../../scripts/e2e/preview-checkbox.mjs";
import { createResults } from "../../../../scripts/e2e/results.mjs";
import { prepareProbe } from "../../../../scripts/e2e/run.mjs";
import { checkCleanLoad } from "../../../../scripts/e2e/settings.mjs";
import { waitFor } from "../../../../scripts/e2e/timing.mjs";

const mode = process.argv[2] ?? "preview";
if (process.argv.length > 3 || !["doctor", "preview", "pdf"].includes(mode)) {
	throw new Error("Choose doctor, preview or pdf.");
}
assert.ok(["win32", "linux"].includes(process.platform) && process.arch === "x64", "Use Windows or Linux x64.");
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const manifest = JSON.parse(await readFile(join(root, "dist/manifest.json"), "utf8"));
const base = join(root, ".test-runtime", "verify");
await mkdir(base, { recursive: true });
assert.equal(await realpath(base), base);
const proof = await mkdtemp(join(base, mode + "-"));
console.log("Evidence:", proof);
const work = join(proof, "work");
const cacheRoot = join(work, "cache");
const results = createResults(proof);
const shot = name => application.page.screenshot({ path: join(proof, name + ".png") });
const button = (scope, name) => scope.getByRole("button", { name, exact: true });

let application;
let offlineProxy;
try {
	const environment = await prepareProbe({ runtime: work, cleanInstall: true });
	const temp = join(work, "temp");
	await mkdir(temp);
	Object.assign(process.env, { TMP: temp, TEMP: temp, TMPDIR: temp });
	offlineProxy = await startOfflineProxy();
	application = createApplication({
		environment, cacheRoot, offlineProxy, stdout: process.stdout, stderr: process.stderr, results,
	});
	await application.start();
	const { page, obsidian } = application;
	await page.setViewportSize({ width: 1440, height: 960 });
	await results.recordCheck("doctor", async () => {
		await access(join(root, "node_modules/@pfnet-research/pfpdf/dist/launcher.js"));
		assert.equal(resolve(await page.evaluate(() => app.vault.adapter.getBasePath())), environment.vault);
		const version = obsidian.actual.localeCompare(manifest.minAppVersion, "en", { numeric: true });
		assert.ok(version >= 0, "Obsidian is below " + manifest.minAppVersion);
		return checkCleanLoad(page, manifest, proof);
	});
	if (mode !== "doctor") await drive(page, environment, temp);
	await results.recordCheck("runtime-health-and-artifact-identity", () =>
		results.checkArtifactIdentity(environment, obsidian));
	await results.writeReport(manifest.version, obsidian);
} catch (error) {
	await results.captureFailure(application?.page);
	await writeFile(join(proof, "error.log"), String(error.stack ?? error));
	throw error;
} finally {
	await application?.stop();
	offlineProxy?.close();
	await results.writeRendererLog();
	assert.equal(await realpath(proof), proof);
	if (existsSync(work)) assert.equal(await realpath(work), work);
	await rm(work, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
}
console.log("Verified:", join(proof, "report.json"));

async function drive(page, environment, temp) {
	const command = pfpdfCommand();
	const browser = mode === "pdf" ? installedBrowserPath() : "";
	if (browser) await access(browser);
	const waitForSetting = (description, matches) => waitFor(async () => {
		const raw = await readFile(join(environment.plugin, "data.json"), "utf8").catch(error => {
			if (error.code !== "ENOENT") throw error;
		});
		return raw && matches(JSON.parse(raw));
	}, 10_000, "saved " + description);
	const commandField = p => p.getByPlaceholder("pfpdf", { exact: true });
	const openSettings = async () => {
		await page.evaluate(() => {
			app.setting.open();
			app.setting.openTabById("pfpdfdian");
		});
		return waitFor(async () => {
			for (const p of page.context().pages()) if (await commandField(p).isVisible()) return p;
		}, 15_000, "pfpdf command field");
	};
	await results.recordCheck("settings", async () => {
		const settings = await openSettings();
		const field = commandField(settings);
		await field.fill(command);
		await field.press("Tab");
		if (browser) await settings.getByRole("textbox", { name: "Chromium executable path" }).fill(browser);
		await waitForSetting("CLI and browser paths", data => data.pfpdfCommand === command && data.browserPath === browser);
		await settings.screenshot({ path: join(proof, "settings.png") });
		await page.evaluate(() => app.setting.close());
		return { command, browser };
	});

	const sample = await readFile(join(root, "tests/e2e/fixtures/Sample.md"), "utf8");
	const note = join(environment.vault, "Report", "Sample.md");
	await page.evaluate(async text => {
		const { vault, workspace } = app;
		await vault.createFolder("Report");
		await vault.create("Report/Z.md", "# Second chapter\n\nFinal chapter token\n");
		const file = await vault.create("Report/Sample.md", text);
		await workspace.getLeaf("tab").openFile(file, { state: { mode: "source", source: true } });
	}, sample);
	const preview = page.locator(".pfpdfdian-preview-container");
	const frame = preview.frameLocator("iframe.pfpdf-live-iframe");
	const target = frame.locator("#e2e-script-target");
	const palette = async (name, evidence) => {
		await page.locator('.workspace-ribbon [aria-label="Open command palette"]').click();
		await page.locator(".prompt-input").fill("pfpdfdian: " + name);
		const item = page.locator(".prompt-results .suggestion-item").filter({ hasText: name });
		await item.waitFor();
		await shot(evidence);
		await item.click();
	};
	const rendered = async () => {
		await target.filter({ hasText: "script-executed" }).waitFor();
		await frame.locator("#e2e-sandbox-check", { hasText: "isolated" }).waitFor();
		await frame.locator("#pfpdf-blocks strong", { hasText: "「重要」" }).waitFor();
		await preview.getByRole("button", { name: "Live", exact: true, pressed: true }).waitFor();
		await target.hover();
	};
	await results.recordCheck("live-palette", async () => {
		await palette("Open pfpdf Live Preview", "palette");
		await rendered();
		await shot("live");
		return "Opened Sample.md from the command palette and checked emphasis, script output and frame isolation.";
	});
	if (mode === "pdf") return verifyPdf({ page, preview, palette, temp, note, sample });

	await results.recordCheck("live-ribbon", async () => {
		await page.keyboard.press("Control+w");
		await preview.waitFor({ state: "detached" });
		const icon = page.locator('.workspace-ribbon [aria-label="Open pfpdf Live Preview"]');
		await icon.hover();
		await shot("ribbon");
		await icon.click();
		await rendered();
		await button(frame, "Count").click();
		await button(frame, "Counted").waitFor();
		await shot("counted");
		return "Reopened the closed preview from the ribbon and clicked Count.";
	});
	await results.recordCheck("live-edit", async () => {
		const boot = await target.getAttribute("data-boot-id");
		assert.ok(boot);
		await page.locator(".markdown-source-view .cm-line", { hasText: "な日本語テキストです。" }).click();
		await page.keyboard.press("End");
		await page.keyboard.insertText(" Live edit confirmed.");
		await page.keyboard.press("Control+s");
		await frame.locator("#pfpdf-blocks p", { hasText: "Live edit confirmed." }).waitFor();
		assert.equal(await target.getAttribute("data-boot-id"), boot);
		await waitFor(async () => (await readFile(note, "utf8")).includes("Live edit confirmed."), 10_000, "saved paragraph");
		await button(frame, "Counted").waitFor();
		await shot("edited");
		return "Typed in the editor and found the saved paragraph in Live without a script restart.";
	});
	await results.recordCheck("script-toggle", async () => {
		const persisted = enabled => waitForSetting("script preference", data => data.enableScriptsInLivePreview === enabled);
		await setPreviewCheckbox(preview, "Run scripts", false, proof);
		await shot("uncheck");
		await page.keyboard.press("Escape");
		await target.filter({ hasText: "pending" }).waitFor();
		assert.equal(await target.getAttribute("data-boot-id"), null);
		await button(frame, "Count").click();
		assert.equal(await frame.locator("#e2e-counter").innerText(), "Count");
		await persisted(false);
		await shot("scripts-off");
		await palette("Toggle Live Preview Script Execution", "toggle");
		await rendered();
		await persisted(true);
		await shot("scripts-on");
		const settings = await openSettings();
		const toggle = settings.locator(".setting-item")
			.filter({ hasText: "Enable <script> execution in Live Preview" }).locator(".checkbox-container");
		for (const enabled of [false, true]) {
			await toggle.click();
			await target.filter({ hasText: enabled ? "script-executed" : "pending" }).waitFor();
			await persisted(enabled);
			await settings.screenshot({ path: join(proof, "setting-" + enabled + ".png") });
		}
		await page.evaluate(() => app.setting.close());
		return "Checked the inert button and saved script state through Preview options, the palette and Settings.";
	});
	await results.recordCheck("front-matter", async () => {
		const original = await readFile(note, "utf8");
		await button(preview, "Preview options").click();
		await button(preview, "Edit front matter").click();
		const modal = page.locator(".pfpdf-frontmatter-modal");
		const title = modal.getByPlaceholder("Document Title");
		assert.equal(await title.inputValue(), "E2E typesetting sample");
		await title.fill("Verified report");
		await shot("edit-title");
		await button(modal, "Save").click();
		await modal.waitFor({ state: "hidden" });
		const updated = await readFile(note, "utf8");
		assert.match(updated, /^title: Verified report\r?$/m);
		const body = text => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
		assert.equal(body(updated), body(original));
		await frame.getByRole("heading", { name: "Verified report", exact: true }).waitFor();
		await palette("Edit pfpdf Front Matter", "reopen");
		assert.equal(await title.inputValue(), "Verified report");
		await shot("saved-title");
		await title.fill("Discarded title");
		await button(modal, "Cancel").click();
		await modal.waitFor({ state: "hidden" });
		assert.equal(await readFile(note, "utf8"), updated);
		await copyFile(note, join(proof, "Sample.md"));
		return "Saved the title, reopened it through the palette and confirmed Cancel left the file unchanged.";
	});
	await results.recordCheck("folder-scope", async () => {
		const template = preview.getByRole("combobox", { name: "Template", exact: true });
		await template.selectOption("book");
		await shot("file");
		await button(preview, "Create folder document").click();
		const last = frame.getByText("Final chapter token", { exact: true });
		await last.waitFor();
		await preview.locator(".pfpdfdian-status-target", { hasText: "Folder · Report" }).waitFor();
		assert.match(await frame.locator("#pfpdf-blocks").innerText(), /pfpdfdian E2E sample.*Final chapter token/s);
		assert.equal(await template.inputValue(), "");
		await waitForSetting("folder scope", data => data.folderScopes.Report === "folder");
		await last.hover();
		await shot("folder");
		await button(preview, "Release folder document").click();
		await last.waitFor({ state: "detached" });
		await rendered();
		assert.equal(await template.inputValue(), "book");
		await waitForSetting("file scope", data => data.folderScopes.Report === "file");
		await shot("released");
		return "Combined Sample.md and Z.md in order, then released the folder and recovered the book preset.";
	});
}

async function verifyPdf({ page, preview, palette, temp, note, sample }) {
	const exported = join(dirname(note), "Sample.pdf");
	const builds = join(temp, "pfpdfdian");
	const modal = page.locator(".modal").filter({ hasText: "Before your first PDF" });
	const checkResult = async (action, expected) => {
		const notice = page.locator(".notice", { hasText: expected })
			.or(page.locator(".notice", { hasText: /build failed|build cancelled/i })).first();
		try {
			await notice.waitFor({ timeout: 90_000 });
			assert.match(await notice.innerText(), expected);
		} finally {
			await writeFile(join(proof, action + ".log"), await preview.locator(".pfpdfdian-build-log").textContent());
		}
	};
	await results.recordCheck("cancel-build", async () => {
		await palette("Build PDF with pfpdf (on-demand)", "build-command");
		await button(modal, "Cancel").waitFor();
		await shot("notice");
		await button(modal, "Cancel").click();
		await modal.waitFor({ state: "hidden" });
		assert.ok(!existsSync(builds) && !existsSync(exported));
		return "Cancelled at the first-use notice. Neither output existed.";
	});
	await results.recordCheck("build-pdf", async () => {
		await button(preview, "Build PDF").click();
		await button(modal, "Build PDF").click();
		await checkResult("build", /PDF built successfully\./);
		await preview.locator('.pfpdfdian-pdf-pane [data-page-number="1"] canvas').waitFor();
		const files = await readdir(builds);
		assert.equal(files.length, 1);
		const bytes = await readFile(join(builds, files[0]));
		assert.equal(bytes.toString("ascii", 0, 5), "%PDF-");
		assert.ok(!existsSync(exported));
		await writeFile(join(proof, "build.pdf"), bytes);
		await shot("viewer");
		return { temporary: files[0], bytes: bytes.length };
	});
	await results.recordCheck("export-pdf", async () => {
		await palette("Export PDF to Vault / Output Directory", "export-command");
		await checkResult("export", /Exported PDF:.*Sample\.pdf/);
		const bytes = await readFile(exported);
		assert.equal(bytes.toString("ascii", 0, 5), "%PDF-");
		assert.equal(await readFile(note, "utf8"), sample);
		await writeFile(join(proof, "Sample.pdf"), bytes);
		await shot("exported");
		const pages = await page.evaluate(async () => {
			const data = await app.vault.adapter.readBinary("Report/Sample.pdf");
			const pdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(data) }).promise;
			try {
				const text = [];
				for (const index of [1, pdf.numPages]) {
					const content = await (await pdf.getPage(index)).getTextContent();
					text.push(content.items.map(item => item.str).join(""));
				}
				return { count: pdf.numPages, text };
			} finally {
				await pdf.destroy();
			}
		});
		assert.match(pages.text[0], /E2E typesetting sample/);
		assert.match(pages.text[1], /Before exporting/);
		return { exported: "Report/Sample.pdf", bytes: bytes.length, pages: pages.count };
	});
}
