import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { distDirectory, verifyRuntimeFiles } from "./artifact-identity.mjs";
import { checkPfnCoverPaint } from "./cover-paint.mjs";
import { checkBrowserPicker, checkJapaneseBrowserPicker, checkSavedBrowser } from "./browser-picker.mjs";
import { checkBuildLog, checkJapaneseBuild } from "./build-log.mjs";
import { checkFolderDocument } from "./folder-document.mjs";
import { checkFrontMatterPresets } from "./frontmatter-presets.mjs";
import { checkChapterLifecycle } from "./chapter-lifecycle.mjs";
import { checkScriptSync } from "./preview-scripts.mjs";
import { prepareProbe } from "./run.mjs";
import { checkOfflinePdf, checkTemplateNetwork, installedBrowserPath, startOfflineProxy } from "./policy-checks.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const execute = promisify(execFile);
const EXPECTED_COMMANDS = [
	"pfpdfdian:open-preview",
	"pfpdfdian:build-pdf",
	"pfpdfdian:export-pdf",
	"pfpdfdian:edit-frontmatter",
	"pfpdfdian:rerun-scripts",
	"pfpdfdian:toggle-scripts",
	"pfpdfdian:run-doctor",
];

function waitForPluginReady(page, timeout) {
	// Obsidian exposes the instance while loadSettings() is still pending.
	// The plugin registers this command after loading settings and adding its tab.
	return page.waitForFunction(
		() => Boolean(globalThis.app?.commands?.commands?.["pfpdfdian:run-doctor"]),
		undefined,
		{ timeout },
	);
}

async function bounded(promise, timeoutMs, description) {
	let timer;
	try {
		return await Promise.race([
			promise,
			new Promise((_, reject) => {
				timer = setTimeout(
					() => reject(new Error(`Timed out: ${description}`)),
					timeoutMs,
				);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

async function waitFor(getValue, timeoutMs, description) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const value = await getValue();
		if (value) return value;
		await delay(100);
	}
	throw new Error(`Timed out: ${description}`);
}

async function stopApplication(child, browser) {
	if (!child?.pid) return;
	if (browser) {
		await bounded(
			browser
				.newBrowserCDPSession()
				.then((session) => session.send("Browser.close"))
				.catch(() => {}),
			5_000,
			"closing the isolated Obsidian instance",
		).catch(() => {});
	}
	if (child.exitCode === null && child.signalCode === null) {
		await bounded(
			new Promise((done) => child.once("exit", done)),
			3_000,
			"Obsidian exit",
		).catch(() => {});
	}
	if (child.exitCode === null && child.signalCode === null) {
		if (process.platform === "linux") {
			// startApplication gives this Obsidian instance its own process group.
			try {
				process.kill(-child.pid, "SIGKILL");
			} catch (error) {
				if (error.code !== "ESRCH") throw error;
			}
		} else {
			await execute("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
				windowsHide: true,
				timeout: 10_000,
			}).catch(() => {});
		}
	}
	await browser?.close().catch(() => {});
}

function formatRect(rect) {
	if (!rect) return "null";
	return `[left=${rect.left.toFixed(1)}, top=${rect.top.toFixed(1)}, right=${rect.right.toFixed(1)}, bottom=${rect.bottom.toFixed(1)}, ${rect.width.toFixed(1)}x${rect.height.toFixed(1)}]`;
}

async function assertFooterUnobstructed(previewRoot) {
	for (const label of ["Live", "PDF", "Zoom and pages", "Build PDF", "Toggle build log", "Preview options"]) {
		const button = previewRoot.getByRole("button", { name: label, exact: true });
		const reachable = await button.evaluate(el => {
			const rect = el.getBoundingClientRect();
			const hit = el.ownerDocument.elementFromPoint(
				rect.left + rect.width / 2, rect.top + rect.height / 2,
			);
			return rect.height > 0 && rect.width > 0 && el.contains(hit);
		});
		assert.ok(reachable, `Expected ${label} to be reachable above the Obsidian status bar.`);
	}
}

async function selectZoom(previewRoot, percent) {
	await previewRoot.getByRole("button", { name: "Zoom and pages", exact: true }).click();
	const field = previewRoot.getByRole("spinbutton", { name: "Zoom percent" });
	if (percent === "fit-width") {
		await previewRoot.getByRole("button", { name: "Fit width", exact: true }).click();
	} else {
		await field.fill(String(percent));
		await field.press("Enter");
	}
	if (await field.isVisible()) await field.press("Escape");
}

async function checkPageLayout(previewRoot, pages, viewport, screenshot) {
	const count = await pages.count();
	assert.ok(count >= 6, `Expected at least six page sheets, got ${count}`);
	const available = await viewport.evaluate(el => el.clientWidth);
	// A4 portrait at 100% is 210 mm in CSS pixels for both renderers.
	const paperWidth = 210 * 96 / 25.4;
	for (const columns of [2, 3, 1]) {
		// Aim inside the interval rather than at a wrap boundary; an iframe can
		// have a scrollbar independent of the surrounding Obsidian pane.
		const percent = columns === 1 ? "fit-width" :
			Math.max(10, Math.floor(((available - 24) / (columns + 0.35) - 8) * 100 / paperWidth));
		await selectZoom(previewRoot, percent);
		await waitFor(async () => {
			const positions = await pages.evaluateAll(elements => elements.map(el => {
				const rect = el.getBoundingClientRect();
				return { number: Number(el.dataset.pageNumber), x: rect.left, y: rect.top };
			}));
			if (positions.length !== count || positions.some((p, i) => p.number !== i + 1)) return false;
			const row = positions.filter(p => Math.abs(p.y - positions[0].y) < 2);
			return row.length === columns && row.every((p, i) => !i || p.x > row[i - 1].x);
		}, 15_000, `${columns} pages in the first row at ${percent}`);
		if (columns === 3) {
			await previewRoot.getByRole("button", { name: "Zoom and pages", exact: true }).click();
			const input = previewRoot.getByRole("spinbutton", { name: "Page number" });
			await input.fill("5");
			await input.press("Enter");
			if (await input.isVisible()) await input.press("Escape");
			await previewRoot.getByRole("button", { name: "Zoom and pages", exact: true }).click();
			assert.equal(await input.inputValue(), "5", "The requested page stays selected inside its row.");
			await input.press("Escape");
			await screenshot();
		} else if (columns === 1) {
			const target = await pages.nth(4).boundingBox();
			const bounds = await viewport.boundingBox();
			assert.ok(target && bounds && target.y < bounds.y + bounds.height && target.y + target.height > bounds.y,
				"Page 5 should remain in view after returning to fit width.");
		}
	}
}

async function assertDrawerBodyClearOfStatusBar(previewRoot, contextLabel) {
	await previewRoot.locator(".pfpdfdian-drawer-container").evaluate(element =>
		Promise.allSettled(element.getAnimations().map(animation => animation.finished)));
	const result = await previewRoot.evaluate((root) => {
		const doc = root.ownerDocument;
		const toRect = (r) => ({
			top: r.top,
			right: r.right,
			bottom: r.bottom,
			left: r.left,
			width: r.width,
			height: r.height,
		});
		const body = root.querySelector(".pfpdfdian-drawer-body");
		const bodyStyle = body ? doc.defaultView?.getComputedStyle(body) : null;
		const bodyHidden = !body || body.hidden || bodyStyle?.display === "none";
		const containerRect = toRect(root.getBoundingClientRect());
		const bodyRect = body ? toRect(body.getBoundingClientRect()) : null;

		let statusBarRect = null;
		const statusBar = doc.querySelector(".status-bar");
		if (statusBar) {
			const statusStyle = doc.defaultView?.getComputedStyle(statusBar);
			const isVisible =
				!statusStyle ||
				(statusStyle.display !== "none" &&
					statusStyle.visibility !== "hidden" &&
					statusStyle.visibility !== "collapse");
			if (isVisible) {
				const rect = statusBar.getBoundingClientRect();
				if (rect.width > 0 && rect.height > 0) {
					statusBarRect = toRect(rect);
				}
			}
		}

		const horizontalOverlap = statusBarRect
			? Math.min(containerRect.right, statusBarRect.right) -
				Math.max(containerRect.left, statusBarRect.left)
			: 0;

		return {
			hasBody: Boolean(body),
			bodyHidden,
			containerRect,
			bodyRect,
			statusBarRect,
			horizontallyOverlapsStatusBar: horizontalOverlap > 0,
		};
	});

	assert.ok(
		result.hasBody,
		`${contextLabel}: expected .pfpdfdian-drawer-body to exist.`,
	);
	assert.equal(
		result.bodyHidden,
		false,
		`${contextLabel}: expected .pfpdfdian-drawer-body to be visible when drawer is expanded.`,
	);
	assert.ok(
		result.bodyRect && result.bodyRect.width > 0 && result.bodyRect.height > 0,
		`${contextLabel}: expected .pfpdfdian-drawer-body to have non-zero dimensions, got ${formatRect(result.bodyRect)}.`,
	);

	if (result.statusBarRect && result.horizontallyOverlapsStatusBar) {
		assert.ok(
			result.bodyRect.bottom <= result.statusBarRect.top + 1,
			`${contextLabel}: .pfpdfdian-drawer-body bottom (${result.bodyRect.bottom.toFixed(1)}) extends behind visible .status-bar top (${result.statusBarRect.top.toFixed(1)}); body=${formatRect(result.bodyRect)}, statusBar=${formatRect(result.statusBarRect)}, container=${formatRect(result.containerRect)}.`,
		);
	}
}

export async function runCiE2e(printReference, benchmarkBundle) {
	const resultsDir = join(root, ".test-runtime", benchmarkBundle ? "pagination-benchmark-results" : printReference ? "print-geometry-results" : "results");
	if (!["win32", "linux"].includes(process.platform) || process.arch !== "x64") {
		throw new Error("The Obsidian E2E runner requires Windows x64 or Linux x64.");
	}

	await mkdir(resultsDir, { recursive: true });
	for (const name of [
		"report.json",
		"print-geometry.json",
		"artifact-identity.json",
		"runtime-version.json",
		"renderer.log",
		"obsidian-stdout.log",
		"obsidian-stderr.log",
		"ready.png",
		"live-preview.png",
		"pfn-cover.png",
		"pdf-viewer.png",
		"live-pages.png",
		"live-pages-wide-dark.png",
		"pdf-pages.png",
		"failure.png",
		"japanese-browser-picker.json",
		"japanese-browser-picker.png",
	]) {
		await rm(join(resultsDir, name), { force: true });
	}

	const runtime = join(root, ".test-runtime", "runs", randomUUID());
	const cacheRoot = join(runtime, "browser-cache");
	const browserCache = join(cacheRoot, "vivliostyle", "browsers");
	const rendererLog = [];
	const pageErrors = [];
	const checks = {};

	let environment;
	let child;
	let browser;
	let page;
	let stdout;
	let stderr;
	let offlineProxy;
	let obsidian;

	async function recordCheck(name, fn) {
		console.log(`Obsidian E2E: ${name}`);
		const detail = await fn();
		checks[name] = {
			passed: true,
			detail: detail ?? "Passed",
			observedAt: new Date().toISOString(),
		};
	}

	async function startApplication() {
		await rm(join(environment.profile, "DevToolsActivePort"), { force: true });
		let debuggerOutput = "";
		child = spawn(
			environment.executable,
			[
				`--user-data-dir=${environment.profile}`,
				"--remote-debugging-address=127.0.0.1",
				"--remote-debugging-port=0",
				"--disable-backgrounding-occluded-windows",
				"--disable-renderer-backgrounding",
				"--disable-gpu",
				"--window-size=1280,960",
			],
			{
				detached: process.platform === "linux",
				windowsHide: false, stdio: ["ignore", "pipe", "pipe"],
				env: { ...process.env,
					...(process.platform === "linux"
						? { XDG_CACHE_HOME: cacheRoot, http_proxy: offlineProxy.url, https_proxy: offlineProxy.url, no_proxy: "127.0.0.1,localhost" }
						: { LOCALAPPDATA: cacheRoot }),
					HTTP_PROXY: offlineProxy.url,
					HTTPS_PROXY: offlineProxy.url, NO_PROXY: "127.0.0.1,localhost", NOPROXY: "127.0.0.1,localhost" },
			},
		);

		child.stdout.on("data", (data) => stdout.write(data));
		child.stderr.on("data", (data) => {
			stderr.write(data);
			debuggerOutput = `${debuggerOutput}${data}`.slice(-64_000);
		});

		await new Promise((started, reject) => {
			child.once("spawn", started);
			child.once("error", reject);
		});

		const endpoint = await waitFor(
			async () => {
				if (child.exitCode !== null || child.signalCode !== null) {
					throw new Error(
						`Obsidian exited before CDP was ready (exitCode=${child.exitCode}).`,
					);
				}
				const announced = debuggerOutput.match(
					/DevTools listening on (ws:\/\/127\.0\.0\.1:[^\s]+)/,
				);
				if (announced) return announced[1];
				try {
					const [port, wsPath] = (
						await readFile(
							join(environment.profile, "DevToolsActivePort"),
							"utf8",
						)
					)
						.trim()
						.split(/\r?\n/);
					if (/^\d+$/.test(port) && wsPath?.startsWith("/devtools/browser/")) {
						return `ws://127.0.0.1:${port}${wsPath}`;
					}
				} catch (error) {
					if (error.code !== "ENOENT" && error.code !== "EBUSY") throw error;
				}
				return null;
			},
			60_000,
			"Obsidian CDP endpoint",
		);

		browser = await chromium.connectOverCDP(endpoint, { timeout: 30_000 });
		page = await waitFor(
			() =>
				browser
					.contexts()
					.flatMap((context) => context.pages())
					.find((candidate) => candidate.url().startsWith("app://obsidian.md/")),
			60_000,
			"Obsidian Vault window",
		);
		page.setDefaultTimeout(30_000);
		page.on("console", (message) =>
			rendererLog.push(
				`${new Date().toISOString()} ${message.type()} ${message.text()}`,
			),
		);
		page.on("pageerror", (error) => {
			const stack = error.stack || error.message || String(error);
			pageErrors.push(stack);
			rendererLog.push(`${new Date().toISOString()} pageerror ${stack}`);
		});
		// Obsidian's public getLanguage() reads this per-profile setting at startup.
		// The English suite uses English selectors even on a Japanese desktop.
		if (await page.evaluate(() => localStorage.getItem("language") !== "en")) {
			await page.evaluate(() => localStorage.setItem("language", "en"));
			await page.reload({ waitUntil: "commit" });
		}

		// Obsidian's desktop API reads its app version from this IPC channel.
		// The app can be updated independently of its Electron installer.
		await page.waitForFunction(() => Boolean(window.electron?.ipcRenderer));
		const actualVersion = await page.evaluate(() => window.electron.ipcRenderer.sendSync("version"));
		obsidian = { expected: process.env.OBSIDIAN_VERSION ?? null, actual: actualVersion };
		await writeFile(join(resultsDir, "runtime-version.json"), JSON.stringify(obsidian, null, 2));
		assert.match(actualVersion, /^\d+\.\d+\.\d+$/, "The running Obsidian app must report its version.");
		if (obsidian.expected !== null) {
			assert.equal(actualVersion, obsidian.expected, "Unexpected running Obsidian app version.");
		}
		console.log(`Running Obsidian ${actualVersion}.`);

		const trust = page.getByRole("button", {
			name: /^(Trust author and enable plugins|作成者を信頼しプラグインを有効化)$/,
		});
		const pluginReady = waitForPluginReady(page, 90_000);
		await Promise.race([
			trust.waitFor({ state: "visible", timeout: 90_000 }),
			pluginReady,
		]);
		const trustClicked = await trust.isVisible();
		if (trustClicked) {
			await trust.click();
		}
		await pluginReady;
		if (trustClicked) {
			await page
				.waitForFunction(
					() => Boolean(globalThis.app?.setting?.modalEl?.isConnected),
					undefined,
					{ timeout: 15_000 },
				)
				.catch(() => {});
		}
		await page.evaluate(() => globalThis.app?.setting?.close?.());
	}

	try {
		environment = await prepareProbe({ runtime, cleanInstall: true, bundleDirectory: benchmarkBundle });
		offlineProxy = await startOfflineProxy();
		stdout = createWriteStream(join(resultsDir, "obsidian-stdout.log"));
		stderr = createWriteStream(join(resultsDir, "obsidian-stderr.log"));
		await startApplication();
		if (benchmarkBundle) {
			const { benchmarkPagination } = await import("./pagination-benchmark.mjs");
			await benchmarkPagination(page, runtime, resultsDir, environment.installedHashes["main.js"],
				resolve(benchmarkBundle) === resolve(distDirectory));
			assert.deepEqual(pageErrors, [], "Uncaught renderer exceptions");
			return;
		}
		if (printReference) {
			const { verifyPrintGeometry } = await import("./print-geometry.mjs");
			await verifyPrintGeometry(page, resolve(printReference), resultsDir, {
				obsidian,
				browser: browser.version(),
				pluginSha256: environment.installedHashes["main.js"],
			});
			assert.deepEqual(pageErrors, [], "Uncaught renderer exceptions");
			return;
		}

		const distManifest = JSON.parse(
			await readFile(join(distDirectory, "manifest.json"), "utf8"),
		);

		// 1. Clean plugin load & command registration
		await recordCheck("plugin-clean-load", async () => {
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
		});

		await recordCheck("searchable-plugin-settings", async () => {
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
		});

		// 2. Live Preview rendering, iframe sandbox isolation, script execution, and Console drawer
		let initialBootId = "";
		await recordCheck("live-preview-render-and-sandbox", async () => {
			const fixture = await readFile(join(root, "tests", "e2e", "fixtures", "Sample.md"), "utf8");
			await page.evaluate(async (markdown) => {
				const app = globalThis.app;
				const file = await app.vault.create("Sample.md", markdown);
				const leaf = app.workspace.getLeaf("tab");
				await leaf.openFile(file, { state: { mode: "source", source: false } });
				app.workspace.setActiveLeaf(leaf, { focus: true });
				globalThis.__pfpdfE2eMdLeaf = leaf;
				app.commands.executeCommandById("pfpdfdian:open-preview");
			}, fixture);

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

			initialBootId =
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
			return "Verified sandboxed allow-scripts iframe, JA emphasis, literal inline code, script DOM execution, parent isolation, and Console drawer.";
		});

		await recordCheck("front-matter-presets", () => checkFrontMatterPresets(page));

		// 3. Incremental live edit reflection without reloading iframe
		await recordCheck("live-preview-incremental-edit", async () => {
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
		});

		await recordCheck("live-multipage-zoom", async () => {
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
		});

		await recordCheck("editor-tab-accepts-highlighted-suggestion", async () => {
			const original = await page.evaluate(() => globalThis.__pfpdfE2eMdLeaf.view.editor.getValue());
			async function enterSuggestion(key, next) {
				await page.evaluate((content) => {
					const leaf = globalThis.__pfpdfE2eMdLeaf;
					globalThis.app.workspace.setActiveLeaf(leaf, { focus: true });
					const editor = leaf.view.editor;
					editor.setValue(content + "\n\n");
					editor.setCursor({ line: editor.lastLine(), ch: 0 });
					editor.focus();
				}, original);
				await page.keyboard.insertText("<de");
				const selected = page.locator(".pfpdf-suggest-item.is-selected .pfpdf-suggest-label").first();
				await selected.waitFor({ state: "visible" });
				const first = await selected.textContent();
				if (next) {
					await page.keyboard.press("ArrowDown");
					await waitFor(() => selected.textContent().then(value => value !== first), 5_000, "next suggestion");
				}
				const label = await selected.textContent();
				await page.keyboard.press(key);
				await selected.waitFor({ state: "hidden" });
				return page.evaluate(({ original, label }) => {
					const editor = globalThis.__pfpdfE2eMdLeaf.view.editor;
					return { inserted: editor.getValue().slice(original.length + 2), cursor: editor.getCursor(), label };
				}, { original, label });
			}
			try {
				for (const next of [false, true]) {
					const enter = await enterSuggestion("Enter", next);
					assert.ok(enter.inserted.startsWith("<") && enter.inserted.endsWith(">"));
					assert.deepEqual(await enterSuggestion("Tab", next), enter);
				}
				await page.keyboard.press("Escape");
				await page.evaluate(() => {
					const editor = globalThis.__pfpdfE2eMdLeaf.view.editor;
					const end = { line: editor.lastLine(), ch: editor.getLine(editor.lastLine()).length };
					editor.replaceRange("\n", end);
					editor.setCursor({ line: editor.lastLine(), ch: 0 });
				});
				await page.keyboard.press("Tab");
				const line = await page.evaluate(() => {
					const editor = globalThis.__pfpdfE2eMdLeaf.view.editor;
					return editor.getLine(editor.lastLine());
				});
				assert.match(line, /^\s+$/);
			} finally {
				await page.evaluate(content => globalThis.__pfpdfE2eMdLeaf.view.editor.setValue(content), original);
			}
		});

		await recordCheck("disabled-document-scripts", async () => {
			await bounded(checkScriptSync(page), 45_000, "synchronizing script execution across two previews");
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
		});

		await recordCheck("paginated-editor-preview-sync", async () => {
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
		});

		await recordCheck("offline-template-resources", () => checkTemplateNetwork(page, runtime));

		// 4. On-demand PDF build via stub CLI, embedded PDF.js canvas render, Build Log, and PDF Outdated banner
		await recordCheck("pdf-build-and-embedded-viewer", async () => {
			const stubScriptPath = join(root, "scripts", "e2e", "stub-pfpdf.mjs");
			const stubCommand = `"${process.execPath}" "${stubScriptPath}"`;

			const persistedCommand = await page.evaluate(async ({ cmd, browserPath }) => {
				const plugin = globalThis.app.plugins.plugins.pfpdfdian;
				plugin.settings.pfpdfCommand = cmd;
				plugin.settings.browserPath = browserPath;
				await plugin.saveSettings();
				plugin.notifySettingsChanged();
				const saved = await plugin.loadData();
				return saved?.pfpdfCommand ?? null;
			}, { cmd: stubCommand, browserPath: installedBrowserPath() });
			assert.equal(persistedCommand, stubCommand);

			const previewRoot = page.locator(".pfpdfdian-preview-container").first();
			await page.evaluate(() => {
				globalThis.app.commands.executeCommandById("pfpdfdian:export-pdf");
			});
			const rendererNotice = page.locator(".modal").filter({ hasText: "Before your first PDF" });
			await rendererNotice.getByText(/operating-system permissions/i).waitFor();
			await rendererNotice.getByRole("button", { name: "Export PDF" }).waitFor();
			await rendererNotice.getByRole("button", { name: "Cancel" }).click();
			assert.equal(await page.evaluate(() => {
				const plugin = globalThis.app.plugins.plugins.pfpdfdian;
				return plugin.settings.hasSeenPdfRendererNotice || plugin.isPdfBuilding();
			}), false);
			await previewRoot.getByRole("button", { name: "Build PDF", exact: true }).click();
			await rendererNotice.getByRole("button", { name: "Build PDF" }).click();
			await page.waitForFunction(async () =>
				(await globalThis.app.plugins.plugins.pfpdfdian.loadData()).hasSeenPdfRendererNotice === true);

			const pdfPane = previewRoot.locator(".pfpdfdian-pdf-pane");
			await pdfPane.waitFor({ state: "visible" });

			const canvasLocator = pdfPane.locator(
				'.pfpdfdian-pdf-page-wrapper[data-page-number="1"] canvas.pfpdfdian-pdf-canvas',
			);
			await canvasLocator.waitFor({ state: "visible" });

			const canvasInfo = await canvasLocator.evaluate((canvas) => ({
				width: canvas.width,
				height: canvas.height,
			}));
			assert.ok(
				canvasInfo.width > 0 && canvasInfo.height > 0,
				`Expected rendered PDF canvas dimensions > 0, got ${canvasInfo.width}x${canvasInfo.height}.`,
			);

			const fitGeometry = await pdfPane.evaluate((pane) => {
				const viewport = pane.querySelector(".pfpdfdian-pdf-viewport");
				const canvas = pane.querySelector("canvas.pfpdfdian-pdf-canvas");
				if (!viewport || !canvas) return null;
				const vRect = viewport.getBoundingClientRect();
				const cRect = canvas.getBoundingClientRect();
				return {
					viewportClientWidth: viewport.clientWidth,
					viewportLeft: vRect.left,
					canvasCssWidth: cRect.width,
					canvasLeft: cRect.left,
				};
			});
			assert.ok(fitGeometry, "Expected PDF viewport and canvas geometry.");
			assert.ok(
				fitGeometry.canvasCssWidth <= fitGeometry.viewportClientWidth + 1,
				`Initial Fit Width canvas (${fitGeometry.canvasCssWidth}px) exceeded viewport width (${fitGeometry.viewportClientWidth}px).`,
			);
			assert.ok(
				fitGeometry.canvasLeft >= fitGeometry.viewportLeft - 1,
				`Initial Fit Width canvas left edge (${fitGeometry.canvasLeft}) clipped past viewport left (${fitGeometry.viewportLeft}).`,
			);

			// Zoom to 200% (wider than viewport) and confirm align-items: safe center keeps left edge unclipped at scrollLeft=0
			await selectZoom(previewRoot, 200);
			await page.waitForFunction(() => {
				const viewport = document.querySelector(".pfpdfdian-pdf-viewport");
				const canvas = document.querySelector("canvas.pfpdfdian-pdf-canvas");
				if (!viewport || !canvas) return false;
				return canvas.getBoundingClientRect().width > viewport.clientWidth;
			});
			const zoomedGeometry = await pdfPane.evaluate((pane) => {
				const viewport = pane.querySelector(".pfpdfdian-pdf-viewport");
				const canvas = pane.querySelector("canvas.pfpdfdian-pdf-canvas");
				if (!viewport || !canvas) return null;
				viewport.scrollLeft = 0;
				const vRect = viewport.getBoundingClientRect();
				const cRect = canvas.getBoundingClientRect();
				return {
					scrollLeft: viewport.scrollLeft,
					viewportLeft: vRect.left,
					canvasLeft: cRect.left,
					canvasCssWidth: cRect.width,
					viewportClientWidth: viewport.clientWidth,
				};
			});
			assert.ok(zoomedGeometry, "Expected zoomed PDF geometry.");
			assert.ok(
				zoomedGeometry.canvasLeft >= zoomedGeometry.viewportLeft - 1,
				`Zoomed PDF left edge (${zoomedGeometry.canvasLeft}) clipped into unscrollable space left of viewport (${zoomedGeometry.viewportLeft}).`,
			);

			await selectZoom(previewRoot, "fit-width");
			await page.waitForFunction(() => {
				const viewport = document.querySelector(".pfpdfdian-pdf-viewport");
				const canvas = document.querySelector("canvas.pfpdfdian-pdf-canvas");
				if (!viewport || !canvas) return false;
				return canvas.getBoundingClientRect().width <= viewport.clientWidth + 1;
			});

			await checkPageLayout(previewRoot, pdfPane.locator(".pfpdfdian-pdf-page-wrapper"),
				pdfPane.locator(".pfpdfdian-pdf-viewport"),
				() => page.screenshot({ path: join(resultsDir, "pdf-pages.png") }));
			await previewRoot.getByRole("button", { name: "Preview options" }).click();
			await previewRoot.getByRole("button", { name: "Build Log", exact: true }).click();
			await previewRoot
				.locator(".pfpdfdian-build-log", { hasText: "Stub pfpdf built:" })
				.waitFor({ state: "visible" });

			await assertDrawerBodyClearOfStatusBar(
				previewRoot,
				"pdf-viewer expanded Build Log drawer",
			);

			// Edit source after PDF build and verify PDF Outdated banner appears without auto-building
			await page.evaluate(() => {
				const leaf = globalThis.__pfpdfE2eMdLeaf;
				const editor = leaf.view.editor;
				const lastLine = editor.lastLine();
				const lastCh = editor.getLine(lastLine).length;
				editor.replaceRange("\n\nTrigger outdated banner.\n", {
					line: lastLine,
					ch: lastCh,
				});
			});

			await pdfPane
				.locator(".pfpdfdian-pdf-outdated-banner.is-visible")
				.waitFor({ state: "visible" });

			await page.screenshot({ path: join(resultsDir, "pdf-viewer.png") });
			return `Built PDF via stub CLI, rendered ${canvasInfo.width}x${canvasInfo.height} canvas via loadPdfJs(), logged stdout, and showed PDF Outdated banner on edit.`;
		});

		// 4b. PDF build succeeds for empty front matter (---\n---) and blank-string properties without modifying source files
		await recordCheck("pdf-build-empty-frontmatter", async () => {
			const cases = [
				{
					name: "EmptyFrontMatter.md",
					exportPermanent: false,
					content: "---\n---\n\n# Empty Front Matter Body\n",
				},
				{
					name: "BlankStringProps.md",
					exportPermanent: true,
					content: '---\ntitle: ""\ntemplate: ""\npage_size: ""\n---\n\n# Blank String Props\n',
				},
			];

			for (const testCase of cases) {
				const result = await page.evaluate(async ({ name, content, exportPermanent }) => {
					const app = globalThis.app;
					const plugin = app.plugins.plugins.pfpdfdian;
					const existing = app.vault.getAbstractFileByPath(name);
					if (existing) {
						await app.vault.delete(existing);
					}
					const created = await app.vault.create(name, content);
					const { pdfOutputMode, customOutputDir } = plugin.settings;
					let buildResult;
					try {
						plugin.settings.pdfOutputMode = "custom";
						plugin.settings.customOutputDir = "../custom-pdfs";
						buildResult = await plugin.buildPdfOnDemand({ targetFile: created, exportPermanent });
					} finally {
						Object.assign(plugin.settings, { pdfOutputMode, customOutputDir });
					}
					const afterContent = await app.vault.read(created);
					return {
						success: buildResult?.success ?? false,
						exitCode: buildResult?.exitCode ?? null,
						classification: buildResult?.classification ?? null,
						stderr: buildResult?.stderr ?? "",
						output: buildResult?.outputPath,
						afterContent,
					};
				}, testCase);

				assert.equal(
					result.success,
					true,
					`Expected PDF build to succeed for ${testCase.name}, got exitCode=${result.exitCode}, classification=${result.classification}, stderr=${result.stderr}`,
				);
				assert.equal(
					result.afterContent,
					testCase.content,
					`Expected original Vault file ${testCase.name} to remain unmodified after sanitized PDF build.`,
				);
				const outside = join(runtime, "custom-pdfs", testCase.name.replace(/\.md$/, ".pdf"));
				assert.equal(resolve(result.output), outside);
				assert.equal((await readFile(outside)).toString("ascii", 0, 5), "%PDF-");
			}

			return "Build and Export wrote the PDFs to the chosen vault-relative external directory and preserved both original notes.";
		});

		// 4c. Editing assistance is enabled only while preview is open for the file
		await recordCheck("preview-only-editing-assistance", async () => {
			await page.evaluate(() => {
				const leaf = globalThis.__pfpdfE2eMdLeaf;
				globalThis.app.workspace.setActiveLeaf(leaf, { focus: true });
				const editor = leaf.view.editor;
				const line = editor.getValue().split("\n").indexOf("<script>");
				if (line < 0) throw new Error("Expected a script in Sample.md");
				const pos = { line, ch: 0 };
				editor.scrollIntoView({ from: pos, to: pos }, true);
			});

			await page.waitForFunction(() => {
				const leaf = globalThis.__pfpdfE2eMdLeaf;
				const container = leaf?.view?.containerEl;
				return Boolean(
					container?.querySelector(".pfpdf-embedded-script-line"),
				);
			});

			// Detach all preview leaves -> highlights and diagnostics must clear immediately
			await page.evaluate(() => {
				const app = globalThis.app;
				for (const leaf of app.workspace.getLeavesOfType("pfpdfdian-preview")) {
					leaf.detach();
				}
			});

			await page.waitForFunction(() => {
				const leaf = globalThis.__pfpdfE2eMdLeaf;
				const container = leaf?.view?.containerEl;
				if (!container) return false;
				return (
					!container.querySelector(".pfpdf-embedded-script-line") &&
					!container.querySelector(
						".pfpdf-diag-error, .pfpdf-diag-warning, .pfpdf-diag-info",
					)
				);
			});

			// Even a note with pfpdf front matter, broken HTML, and broken <script> gets zero assistance while preview is closed
			const unboundState = await page.evaluate(async () => {
				const app = globalThis.app;
				const plugin = app.plugins.plugins.pfpdfdian;
				const name = "UnboundPfpdfNote.md";
				const existing = app.vault.getAbstractFileByPath(name);
				if (existing) {
					await app.vault.delete(existing);
				}
				const file = await app.vault.create(
					name,
					[
						"---",
						"template: academic",
						"page_size: INVALID_SIZE",
						"---",
						"",
						"<div>hello</div>",
						"<div>unclosed",
						"<script>",
						"const x = ;",
						"</script>",
					].join("\n"),
				);
				const leaf = app.workspace.getLeaf("tab");
				await leaf.openFile(file, { state: { mode: "source", source: true } });
				app.workspace.setActiveLeaf(leaf, { focus: true });
				await new Promise((r) => setTimeout(r, 350));

				const cm = leaf.view.editor.cm;
				const docBefore = cm.state.doc.toString();
				const divIdx = docBefore.indexOf("<div>hello</div>");
				cm.dispatch({
					changes: { from: divIdx + 1, to: divIdx + 4, insert: "section" },
				});
				const docAfterRenameAttempt = cm.state.doc.toString();

				const hasScriptHighlight = Boolean(
					leaf.view.containerEl.querySelector(".pfpdf-embedded-script-line"),
				);
				const hasDiagMark = Boolean(
					leaf.view.containerEl.querySelector(
						".pfpdf-diag-error, .pfpdf-diag-warning, .pfpdf-diag-info",
					),
				);
				const cachedDiags = plugin.getEditorDiagnosticsForFiles([name]).size;
				return {
					hasScriptHighlight,
					hasDiagMark,
					cachedDiags,
					pairedRenameRan: docAfterRenameAttempt.includes("<section>hello</section>"),
				};
			});

			assert.equal(unboundState.hasScriptHighlight, false);
			assert.equal(unboundState.hasDiagMark, false);
			assert.equal(unboundState.cachedDiags, 0);
			assert.equal(unboundState.pairedRenameRan, false);

			return "Verified embedded highlight, diagnostics, and paired tag rename stay disabled without open preview and clear immediately upon closing preview.";
		});

		await recordCheck("pfn-cover-paint", () => checkPfnCoverPaint(page, join(resultsDir, "pfn-cover.png"), selectZoom));
		await recordCheck("persistent-folder-document", () => checkFolderDocument(page, root, installedBrowserPath(), selectZoom));
		await recordCheck("chapter-lifecycle", () => checkChapterLifecycle(page, root));

		let selectedBrowser = installedBrowserPath();
		await recordCheck("installed-browser-picker", async () => {
			const choice = await checkBrowserPicker(page, root, selectedBrowser);
			selectedBrowser = choice.saved;
			return choice.detail;
		});
		await recordCheck("browser-setting-after-restart", async () => {
			const previous = child;
			await stopApplication(previous, browser);
			await waitFor(() => previous.exitCode !== null || previous.signalCode !== null, 10000, "original Obsidian process to exit");
			browser = null;
			await startApplication();
			assert.notEqual(child.pid, previous.pid);
			await checkSavedBrowser(page, selectedBrowser);
			return "The saved executable reappeared in Settings after a full Obsidian process restart in the same isolated profile.";
		});
		await recordCheck("offline-pdf-build-and-export", () => checkOfflinePdf(page, selectedBrowser, browserCache));
		await recordCheck("live-cli-log", () => checkBuildLog(page, root, runtime, selectedBrowser));
		await recordCheck("japanese-plugin-interface", async () => {
			await page.evaluate(() => localStorage.setItem("language", "ja"));
			await page.reload({ waitUntil: "commit" });
			await waitForPluginReady(page, 30_000);
			await checkJapaneseBrowserPicker(page, browserCache, root, resultsDir);
			await checkJapaneseBuild(page, root, selectedBrowser);
			return "Opened Japanese settings and disclosure, selected a cached browser with a wrapped, left-aligned path, and built a PDF with the original CLI output.";
		});

		// 5. Runtime health (zero page errors) & SHA-256 artifact identity verification
		await recordCheck("runtime-health-and-artifact-identity", async () => {
			assert.equal(
				pageErrors.length,
				0,
				`Uncaught pageerror(s) during E2E:\n${pageErrors.join("\n")}`,
			);
			const afterInstalled = await verifyRuntimeFiles(
				environment.candidateHashes,
				environment.plugin,
			);
			await verifyRuntimeFiles(environment.candidateHashes, distDirectory);

			await writeFile(
				join(resultsDir, "artifact-identity.json"),
				JSON.stringify(
					{
						candidate: environment.candidateHashes,
						installed: environment.installedHashes,
						afterE2e: afterInstalled,
						runtime: environment.runtimeIdentity,
						obsidian,
					},
					null,
					2,
				),
			);
			return "Zero pageerror events and SHA-256 matched across dist/, installed plugin, and post-E2E.";
		});

		await writeFile(
			join(resultsDir, "report.json"),
			JSON.stringify(
				{
					schemaVersion: 1,
					plugin: "pfpdfdian",
					version: distManifest.version,
					obsidian,
					platform: process.platform,
					arch: process.arch,
					checks,
					pageErrors,
					completedAt: new Date().toISOString(),
				},
				null,
				2,
			),
		);

		console.log("All minimal pfpdfdian Obsidian E2E checks passed.");
	} catch (error) {
		await page
			?.screenshot({ path: join(resultsDir, "failure.png"), timeout: 5_000 })
			.catch(() => {});
		throw error;
	} finally {
		await stopApplication(child, browser);
		offlineProxy?.close();
		stdout?.end();
		stderr?.end();
		await writeFile(
			join(resultsDir, "renderer.log"),
			`${rendererLog.join("\n")}\n`,
		).catch(() => {});
	}
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
	await runCiE2e(process.argv[2] === "--print-geometry" ? process.argv[3] : undefined,
		process.argv[2] === "--pagination-benchmark" ? resolve(process.argv[3] ?? distDirectory) : undefined).catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}
