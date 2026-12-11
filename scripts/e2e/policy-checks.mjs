import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { join } from "node:path";

// Vivliostyle sends even its local viewer and asset-server traffic through its
// HTTP proxy. Forward loopback HTTP only; HTTPS tunnels and remote hosts stay offline.
export async function startOfflineProxy() {
	const server = createServer((incoming, response) => {
		const target = URL.parse(incoming.url);
		if (target?.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(target.hostname) ||
			Number(target.port) === server.address().port) {
			response.writeHead(403).end();
			return;
		}
		const forwarded = request(target, { method: incoming.method, headers: incoming.headers }, upstream => {
			response.writeHead(upstream.statusCode, upstream.headers);
			upstream.pipe(response);
		});
		forwarded.on("error", () => response.writeHead(502).end());
		incoming.pipe(forwarded);
	});
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	return {
		url: "http://127.0.0.1:" + server.address().port,
		close() {
			server.close();
			server.closeAllConnections();
		},
	};
}

export function installedBrowserPath() {
	if (process.env.PFPDF_BROWSER_PATH) return process.env.PFPDF_BROWSER_PATH;
	if (process.platform === "linux") {
		const installed = ["/usr/bin/google-chrome-stable", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(existsSync);
		if (installed) return installed;
	}
	for (const programFiles of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter(Boolean)) {
		for (const executable of ["Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"]) {
			const candidate = join(programFiles, executable);
			if (existsSync(candidate)) return candidate;
		}
	}
	throw new Error("Set PFPDF_BROWSER_PATH to an installed Chrome or Chromium executable for desktop E2E.");
}

export async function checkTemplateNetwork(page, runtime) {
	const directory = join(runtime, "network-template");
	const imageUrl = "https://preview-assets.invalid/template.svg";
	await mkdir(directory);
	await writeFile(join(directory, "template.html"),
		'<!doctype html><html><head></head><body><img id="network-test-image" src="' + imageUrl +
		'"><main data-pfpdf-slot="content"></main></body></html>');
	await writeFile(join(directory, "style.css"), "");
	await writeFile(join(directory, "vivliostyle.css"), "");

	const requests = [];
	const context = page.context();
	const serveImage = async route => {
		requests.push(route.request().frame().url());
		await route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>' });
	};
	const image = page.frameLocator("iframe.pfpdf-live-iframe").locator("#network-test-image");
	await context.route(imageUrl, serveImage);
	try {
		await page.evaluate(path => {
			const plugin = globalThis.app.plugins.plugins.pfpdfdian;
			plugin.settings.customTemplatePath = path;
			plugin.notifySettingsChanged();
		}, directory);
		await image.waitFor({ state: "attached" });
		await image.evaluate(async el => {
			await el.decode().catch(() => {});
		});
		assert.deepEqual(requests, [], "Offline preview must issue no image requests from template parsing or the iframe.");
		await Promise.all([
			context.waitForEvent("requestfinished", { predicate: request => request.url() === imageUrl, timeout: 10_000 }),
			page.evaluate(() => {
				const plugin = globalThis.app.plugins.plugins.pfpdfdian;
				plugin.settings.allowExternalResourcesInLivePreview = true;
				plugin.notifySettingsChanged();
			}),
		]);
		assert.ok(requests.length > 0, "Enabling HTTPS should reach the intercepted test image.");
	} finally {
		await page.evaluate(() => {
			const plugin = globalThis.app.plugins.plugins.pfpdfdian;
			plugin.settings.allowExternalResourcesInLivePreview = false;
			plugin.settings.customTemplatePath = "";
			plugin.notifySettingsChanged();
		});
		await context.unroute(imageUrl, serveImage);
	}
	return "Observed zero offline requests across the host and preview frame. Enabling HTTPS loaded the intercepted template image.";
}

export async function checkOfflinePdf(page, browserPath, browserCache) {
	const cachedBrowsers = async () => existsSync(browserCache) ? readdir(browserCache) : [];
	assert.deepEqual(await cachedBrowsers(), []);
	const doctor = await page.evaluate(() => globalThis.app.plugins.plugins.pfpdfdian.runDoctorDiagnostics());
	assert.equal(doctor.success, true, doctor.stderr || doctor.stdout || doctor.classification);
	assert.equal(JSON.parse(doctor.stdout).command, "doctor");
	const results = await page.evaluate(async () => {
		const app = globalThis.app;
		const plugin = app.plugins.plugins.pfpdfdian;
		const leaf = app.workspace.getLeaf("tab");
		await leaf.openFile(app.vault.getAbstractFileByPath("Offline PDF.md"), { state: { mode: "source" } });
		const build = plugin.buildPdfOnDemand;
		const results = [];
		plugin.buildPdfOnDemand = async function(options) {
			const result = await build.call(this, options);
			results.push(result && { success: result.success, args: result.args, output: result.outputPath, error: result.stderr || result.classification });
			return result;
		};
		try {
			for (const command of ["pfpdfdian:build-pdf", "pfpdfdian:export-pdf"]) {
				app.workspace.setActiveLeaf(leaf, { focus: true });
				await app.commands.commands[command].callback();
			}
		} finally {
			plugin.buildPdfOnDemand = build;
		}
		return results;
	});
	assert.equal(results.length, 2, "Expected one build and one export using the restarted plugin");
	for (const result of results) {
		assert.ok(result?.success, result?.error);
		assert.equal(result.args.filter(arg => arg === "--browser-path").length, 1);
		assert.equal(result.args[result.args.indexOf("--browser-path") + 1], browserPath);
		const pdf = await readFile(result.output);
		assert.equal(pdf.toString("ascii", 0, 5), "%PDF-");
	}
	assert.notEqual(results[0].output, results[1].output);
	assert.deepEqual(await cachedBrowsers(), [], "Build and export must leave the managed browser cache empty.");
	return "The installed CLI launcher ran diagnostics, Build, and Export with the persisted browser through the offline proxy. The two PDFs were distinct and the managed browser cache stayed empty.";
}
