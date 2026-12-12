import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { bounded, waitFor } from "./timing.mjs";

const execute = promisify(execFile);

export function waitForPluginReady(page, timeout) {
	// Obsidian exposes the instance while loadSettings() is still pending.
	// The plugin registers this command after loading settings and adding its tab.
	return page.waitForFunction(
		() => Boolean(globalThis.app?.commands?.commands?.["pfpdfdian:run-doctor"]),
		undefined,
		{ timeout },
	);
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

export function createApplication({ environment, cacheRoot, offlineProxy, stdout, stderr, results }) {
	let child;
	let browser;
	let page;
	let obsidian;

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
		results.observeRenderer(page);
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
		await results.writeRuntimeVersion(obsidian);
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

	async function restartApplication() {
		const previous = child;
		await stopApplication(previous, browser);
		await waitFor(() => previous.exitCode !== null || previous.signalCode !== null, 10000, "original Obsidian process to exit");
		browser = null;
		await startApplication();
		assert.notEqual(child.pid, previous.pid);
	}

	return {
		start: startApplication,
		stop: () => stopApplication(child, browser),
		restart: restartApplication,
		get browser() { return browser; },
		get page() { return page; },
		get obsidian() { return obsidian; },
	};
}
