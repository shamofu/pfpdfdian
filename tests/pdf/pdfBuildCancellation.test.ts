import { ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { type App, FileSystemAdapter, MarkdownView, type PluginManifest, type TFile, type WorkspaceLeaf } from "obsidian";
import { afterEach, expect, it, vi } from "vitest";
import * as watchers from "../../src/core/watchFiles";
import PfpdfdianPlugin from "../../src/main";
import * as staging from "../../src/pdf/buildInputStaging";
import * as cli from "../../src/pdf/pfpdfCommand";
import * as templates from "../../src/preview/templateSource";
import { PfpdfPreviewView } from "../../src/view/PfpdfPreviewView";
import { TFile as MockFile } from "../mocks/obsidian";

vi.mock("obsidian", async importOriginal => ({
	...await importOriginal<typeof import("../mocks/obsidian")>(),
	Component: class {},
	MarkdownView: class {},
	SuggestModal: class {},
	Modal: class {},
	Notice: class {},
	PluginSettingTab: class {},
	Plugin: class { constructor(readonly app: App) {} },
	ItemView: class {
		contentEl = { empty() {}, createDiv: () => ({ createEl: () => this.setup }) };
		setup = { createEl() {}, addEventListener() {} };
	},
	FileSystemAdapter: class { getBasePath() { return process.cwd(); } },
}));

vi.mock("node:child_process", async importOriginal => ({
	...await importOriginal<typeof import("node:child_process")>(),
	spawn: vi.fn(),
}));

afterEach(() => {
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>(done => { resolve = done; });
	return { promise, resolve };
}

function holdNextProcess() {
	const started = deferred();
	const child = new ChildProcess();
	const kill = vi.spyOn(child, "kill").mockReturnValue(true);
	vi.mocked(spawn).mockImplementationOnce(() => {
		started.resolve();
		return child;
	});
	return { started: started.promise, child, kill };
}

const phases = [
	"installation check", "editor save", "source read", "input staging", "template read", "launcher lookup", "output mkdir",
] as const;
type Phase = typeof phases[number];

async function openPreview() {
	const launcher = path.resolve("node_modules/@pfnet-research/pfpdf/dist/launcher.js");
	const installed = await cli.resolveInstalledPfpdf(`"${process.execPath}" "${launcher}"`);
	const resolve = vi.spyOn(cli, "resolveInstalledPfpdf").mockResolvedValue(installed);
	const watch = vi.spyOn(watchers, "watchFiles").mockReturnValue({ complete: true, close() {} });
	const template = vi.spyOn(templates, "readPreviewTemplate").mockResolvedValue({ reason: "No template" });
	const mkdir = vi.spyOn(fs.promises, "mkdir").mockResolvedValue(undefined);
	vi.mocked(spawn).mockImplementation(() => {
		const child = new ChildProcess();
		queueMicrotask(() => child.emit("close", 0, null));
		return child;
	});

	const file = new MockFile("note.md") as unknown as TFile;
	const read = vi.fn(async () => "Text");
	const save = vi.fn(async () => {});
	const editor = Object.assign(Object.create(MarkdownView.prototype), { file, save });
	const app = {
		vault: { adapter: new FileSystemAdapter(), getFileByPath: () => file, read },
		workspace: { getLeavesOfType: (type: string) => type === "markdown" ? [{ view: editor }] : [] },
	} as unknown as App;
	const plugin = new PfpdfdianPlugin(app, {} as PluginManifest);
	plugin.settings.browserPath = process.execPath;
	plugin.settings.hasSeenPdfRendererNotice = true;
	expect(await plugin.pfpdf.check()).toBe(true);
	const view = new PfpdfPreviewView({} as WorkspaceLeaf, plugin);
	const setBuilding = vi.fn();
	Object.assign(view, { controls: { setBuilding, setSettings: vi.fn(), setPageState: vi.fn() } });
	view.bindFile(file);

	function pauseAt(phase: Phase) {
		const entered = deferred();
		const release = deferred();
		async function hold<T>(value: T) {
			entered.resolve();
			await release.promise;
			return value;
		}
		switch (phase) {
			case "installation check": resolve.mockImplementationOnce(() => hold(installed)); break;
			case "editor save": save.mockImplementationOnce(() => hold(undefined)); break;
			case "source read": read.mockImplementationOnce(() => hold("Text")); break;
			case "input staging": {
				const prepare = staging.preparePfpdfBuildInput;
				vi.spyOn(staging, "preparePfpdfBuildInput").mockImplementationOnce(async options => hold(await prepare(options)));
				break;
			}
			case "template read": template.mockImplementationOnce(() => hold({ reason: "No template" })); break;
			case "launcher lookup": resolve.mockResolvedValueOnce(installed).mockImplementationOnce(() => hold(installed)); break;
			case "output mkdir": mkdir.mockImplementationOnce(() => hold(undefined)); break;
		}
		return { paused: entered.promise, resume: release.resolve };
	}

	async function loseInstallation() {
		resolve.mockRejectedValueOnce(new Error("Removed"));
		const [, invalidate] = watch.mock.lastCall!;
		invalidate();
		expect(await plugin.pfpdf.check()).toBe(false);
		view.syncSettingsFromPlugin();
	}

	async function recoverInstallation() {
		const directory = plugin.pfpdf.directory;
		await loseInstallation();
		expect(await plugin.pfpdf.check()).toBe(true);
		expect(plugin.pfpdf.directory).toBe(directory);
	}

	return { view, plugin, file, setBuilding, pauseAt, loseInstallation, recoverInstallation };
}

it("drops a resolved launcher if pfpdf was lost during lookup", async () => {
	const { file, plugin, loseInstallation, pauseAt } = await openPreview();
	const gate = pauseAt("launcher lookup");
	const exporting = plugin.buildPdfOnDemand({ targetFile: file, exportPermanent: true });
	await gate.paused;
	await loseInstallation();
	gate.resume();
	await exporting;
	expect(spawn).not.toHaveBeenCalled();
});

it.each(phases)("drops a direct export invalidated during %s even after same-path recovery", async phase => {
	const { file, plugin, recoverInstallation, pauseAt } = await openPreview();
	const gate = pauseAt(phase);
	const exportPdf = () => plugin.buildPdfOnDemand({ targetFile: file, exportPermanent: true });
	const build = exportPdf();
	await gate.paused;
	await recoverInstallation();
	gate.resume();
	await build;
	expect(spawn).not.toHaveBeenCalled();

	expect((await exportPdf())?.success).toBe(true);
	expect(spawn).toHaveBeenCalledOnce();
});

it("allows a new build after installation recovery while the old read is still pending", async () => {
	const { view, recoverInstallation, pauseAt } = await openPreview();
	Object.assign(view, { isViewOpen: true });
	const gate = pauseAt("source read");
	const build = view.triggerManualPdfBuild();
	await gate.paused;
	await recoverInstallation();
	await view.triggerManualPdfBuild();
	expect(spawn).toHaveBeenCalledOnce();
	gate.resume();
	await build;
	expect(spawn).toHaveBeenCalledOnce();
});

const paneRequests = phases.flatMap(phase => [{ phase, kind: "build" }, { phase, kind: "export" }]);

it.each(paneRequests)("cancels a pending $kind during $phase without starting another", async ({ phase, kind }) => {
	const { view, plugin, setBuilding, pauseAt } = await openPreview();
	const requests = vi.spyOn(plugin, "buildPdfOnDemand");
	const gate = pauseAt(phase);
	const build = view.triggerManualPdfBuild(kind === "export");
	await gate.paused;
	expect(setBuilding).toHaveBeenLastCalledWith(true);
	const cancel = view.triggerManualPdfBuild();
	gate.resume();
	await Promise.all([build, cancel]);
	expect(requests).toHaveBeenCalledOnce();
	expect(spawn).not.toHaveBeenCalled();
	expect(setBuilding).toHaveBeenLastCalledWith(false);

	await view.triggerManualPdfBuild();
	expect(spawn).toHaveBeenCalledOnce();
});

it("cancels the retry independently while the first export is still unwinding", async () => {
	const { view, plugin, setBuilding, pauseAt } = await openPreview();
	const requests = vi.spyOn(plugin, "buildPdfOnDemand");
	const first = pauseAt("source read");
	const exporting = view.triggerManualPdfBuild(true);
	await first.paused;
	await view.triggerManualPdfBuild();
	const second = pauseAt("output mkdir");
	const retry = view.triggerManualPdfBuild(true);
	await second.paused;
	await view.triggerManualPdfBuild();
	second.resume();
	first.resume();
	await Promise.all([exporting, retry]);
	expect(requests).toHaveBeenCalledTimes(2);
	expect(spawn).not.toHaveBeenCalled();
	expect(setBuilding).toHaveBeenLastCalledWith(false);
});

it("keeps one cancellable request when two commands share an installation repair", async () => {
	const { view, plugin, setBuilding, pauseAt } = await openPreview();
	vi.mocked(cli.resolveInstalledPfpdf).mockRejectedValueOnce(new Error("Removed"));
	expect(await plugin.pfpdf.check()).toBe(false);
	const requests = vi.spyOn(plugin, "buildPdfOnDemand");
	const repair = pauseAt("installation check");
	const source = pauseAt("source read");
	const first = view.triggerManualPdfBuild(true);
	await repair.paused;
	const second = view.triggerManualPdfBuild(true);
	repair.resume();
	await source.paused;
	expect(setBuilding).toHaveBeenLastCalledWith(true);
	await view.triggerManualPdfBuild();
	source.resume();
	await Promise.all([first, second]);
	expect({ requests: requests.mock.calls.length, launches: vi.mocked(spawn).mock.calls.length })
		.toEqual({ requests: 1, launches: 0 });
	expect(setBuilding).toHaveBeenLastCalledWith(false);
});

it("still cancels the running child after the toolbar build starts", async () => {
	const { view, plugin, setBuilding } = await openPreview();
	const { child, kill, started } = holdNextProcess();
	const build = view.triggerManualPdfBuild();
	await started;
	expect(plugin.isPdfBuilding()).toBe(true);
	await view.triggerManualPdfBuild();
	expect(kill).toHaveBeenCalledOnce();
	child.emit("close", null, "SIGTERM");
	await build;
	expect(spawn).toHaveBeenCalledOnce();
	expect(setBuilding).toHaveBeenLastCalledWith(false);
});

it("restores Build PDF when a cancelled pane export finishes before diagnostics", async () => {
	const { view, plugin, pauseAt, setBuilding } = await openPreview();
	const gate = pauseAt("source read");
	const build = view.triggerManualPdfBuild(true);
	await gate.paused;
	const { child, kill, started } = holdNextProcess();
	const diagnostics = plugin.runDoctorDiagnostics();
	await started;
	await view.triggerManualPdfBuild();
	gate.resume();
	await build;
	expect(kill).not.toHaveBeenCalled();
	child.emit("close", 0, null);
	expect((await diagnostics).success).toBe(true);
	expect(spawn).toHaveBeenCalledOnce();
	expect(setBuilding).toHaveBeenLastCalledWith(false);
});

it.each(["installation check", "source read"] as const)("keeps the retry cancellable when the old %s completes", async phase => {
	const { view, setBuilding, pauseAt } = await openPreview();
	const first = pauseAt(phase);
	const exporting = view.triggerManualPdfBuild(true);
	await first.paused;
	view.setMode("live");
	expect(setBuilding).toHaveBeenLastCalledWith(true);
	const cancel = view.triggerManualPdfBuild();
	expect(setBuilding).toHaveBeenLastCalledWith(false);
	await cancel;
	const second = pauseAt("source read");
	const retry = view.triggerManualPdfBuild(true);
	first.resume();
	await second.paused;
	await exporting;
	expect(spawn).not.toHaveBeenCalled();
	expect(setBuilding).toHaveBeenLastCalledWith(true);
	second.resume();
	await retry;
	expect(spawn).toHaveBeenCalledOnce();
	expect(vi.mocked(spawn).mock.calls[0][1]).toContain(path.resolve("note.pdf"));
	expect(setBuilding).toHaveBeenLastCalledWith(false);
});
