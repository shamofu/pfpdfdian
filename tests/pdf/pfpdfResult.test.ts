import { EventEmitter } from "node:events";
import { realpathSync } from "node:fs";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PfpdfRunner } from "../../src/pdf/pfpdfRunner";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn }));

describe("pfpdf failure results", () => {
	const script = path.resolve("node_modules/@pfnet-research/pfpdf/dist/launcher.js");
	const command = '"' + process.execPath + '" "' + script + '"';
	const request = { command, browserPath: process.execPath, inputPath: "note.md", outputPath: "note.pdf" };
	const notStarted = {
		success: false, exitCode: null, signal: null, cancelled: false, stdout: "", stderr: "", durationMs: 0,
	};

	afterEach(() => {
		spawn.mockReset();
		vi.restoreAllMocks();
	});

	async function startDoctor() {
		const runner = new PfpdfRunner();
		const child = Object.assign(new EventEmitter(), {
			stdout: new PassThrough(), stderr: new PassThrough(),
			exitCode: null, signalCode: null, kill: vi.fn(),
		});
		spawn.mockReturnValueOnce(child);
		const result = runner.runDoctor(command, process.cwd());
		await vi.waitFor(() => expect(runner.isRunning()).toBe(true));
		return { runner, child, result };
	}

	it("returns the output path only for builds when the command is invalid", async () => {
		const runner = new PfpdfRunner();
		const invalid = "node";
		const build = await runner.build({ ...request, command: invalid });
		const doctor = await runner.runDoctor(invalid, process.cwd());
		expect(doctor).toStrictEqual({
			...notStarted, command: invalid, args: [], classification: expect.any(String), error: doctor.classification,
		});
		expect(build).toStrictEqual({
			...doctor, outputPath: request.outputPath, classification: "Invalid pfpdf build configuration: " + doctor.error,
		});
		expect(spawn).not.toHaveBeenCalled();
	});

	it("retains prepared CLI arguments if the output directory is a file", async () => {
		const outputPath = path.join(script, "note.pdf");
		const result = await new PfpdfRunner().build({ ...request, outputPath });
		expect(result).toStrictEqual({
			...notStarted, command, outputPath,
			args: ["--input", request.inputPath, "--output", outputPath, "--browser-path", process.execPath],
			classification: "Failed to prepare output directory: " + result.error, error: expect.any(String),
		});
		expect(spawn).not.toHaveBeenCalled();
	});

	it("reports a synchronous launch failure with the resolved command, script and elapsed time", async () => {
		const clock = vi.spyOn(Date, "now").mockReturnValue(20);
		spawn.mockImplementationOnce(() => {
			clock.mockReturnValue(27);
			throw new Error("launch failed");
		});
		const runner = new PfpdfRunner();
		expect(await runner.runDoctor(command, process.cwd())).toStrictEqual({
			...notStarted, command: process.execPath, args: [realpathSync.native(script), "--doctor"], durationMs: 7,
			classification: "Failed to spawn pfpdf: launch failed", error: "launch failed",
		});
		expect(runner.isRunning()).toBe(false);
	});

	it("rejects a second request without disturbing the running process", async () => {
		const { runner, child, result } = await startDoctor();
		const blocked = await runner.build(request);
		expect(blocked).toStrictEqual({
			...notStarted, command: process.execPath, outputPath: request.outputPath,
			args: ["--input", request.inputPath, "--output", request.outputPath, "--browser-path", process.execPath],
			classification: "A pfpdf process is already running", error: "A pfpdf process is already running",
		});
		expect(spawn).toHaveBeenCalledOnce();
		expect(runner.isRunning()).toBe(true);
		child.emit("close", 0, null);
		expect(await result).toMatchObject({ success: true, exitCode: 0, error: undefined });
	});

	it("discards in-flight checks when the installation is invalidated before spawn", async () => {
		const runner = new PfpdfRunner();
		const build = runner.build(request);
		const doctor = runner.runDoctor(command, process.cwd());
		runner.cancel();
		for (const result of await Promise.all([build, doctor])) {
			expect(result).toMatchObject({ cancelled: true, success: false, exitCode: null });
		}
		expect(spawn).not.toHaveBeenCalled();
	});

	it.each([
		{
			code: "ENOENT",
			classification: "pfpdf CLI failure: command not found (" + process.execPath + ")",
			error: "Command not found: " + process.execPath,
		},
		{ code: "EIO", classification: "Failed to execute pfpdf: read failed", error: "read failed" },
	])("keeps both streams and the first error on $code followed by close", async ({ code, classification, error }) => {
		const { runner, child, result } = await startDoctor();
		child.stdout.write("progress");
		child.stderr.write("detail");
		child.emit("error", Object.assign(new Error("read failed"), { code }));
		child.emit("close", 0, null);
		expect(await result).toStrictEqual({
			...notStarted, command: process.execPath, args: [realpathSync.native(script), "--doctor"], durationMs: expect.any(Number),
			stdout: "progress", stderr: "detail", classification, error,
		});
		expect(runner.isRunning()).toBe(false);
	});

	it("keeps the termination signal and output when cancelled", async () => {
		const { runner, child, result } = await startDoctor();
		child.stdout.write("ready");
		expect(runner.cancel()).toBe(true);
		child.emit("close", null, "SIGTERM");
		expect(await result).toMatchObject({
			success: false, cancelled: true, exitCode: null, signal: "SIGTERM", stdout: "ready",
			classification: "Cancelled", error: "pfpdf build cancelled by user",
		});
		expect(runner.isRunning()).toBe(false);
	});
});
