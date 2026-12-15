import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as cli from "../src/pdf/pfpdfCommand";
import { PfpdfAvailability } from "../src/pfpdfAvailability";

let directory: string;
let command: string;
let installation: PfpdfAvailability;
const changed = vi.fn();

beforeEach(async () => {
	directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pfpdf-availability-")));
	await fs.mkdir(path.join(directory, "dist"));
	const entry = path.join(directory, "dist", "launcher.js");
	await fs.writeFile(entry, "throw new Error('Checks must not execute the launcher');");
	await fs.writeFile(path.join(directory, "package.json"), JSON.stringify({
		name: "@pfnet-research/pfpdf", bin: { pfpdf: "dist/launcher.js" },
	}));
	command = '"' + process.execPath + '" "' + entry + '"';
	changed.mockClear();
	installation = new PfpdfAvailability(() => command, changed);
});

afterEach(async () => {
	installation.dispose();
	vi.restoreAllMocks();
	await fs.rm(directory, { recursive: true, force: true });
});

it("shares in-flight checks and a watched installation across edits and panes", async () => {
	const resolve = vi.spyOn(cli, "resolveInstalledPfpdf");
	const first = installation.check();
	expect(installation.check()).toBe(first);
	expect(await first).toBe(true);
	expect(await installation.forPreview()).toBe(directory);
	expect(await installation.forPreview()).toBe(directory);
	expect(resolve).toHaveBeenCalledOnce();
	expect(await installation.check()).toBe(true);
	expect(resolve).toHaveBeenCalledTimes(2);
	expect(changed).toHaveBeenCalledOnce();
});

it("invalidates a replaced manifest and accepts a repaired installation on recheck", async () => {
	const manifest = path.join(directory, "package.json");
	expect(await installation.check()).toBe(true);
	const backup = path.join(directory, "package.backup");
	await fs.rename(manifest, backup);
	await vi.waitFor(() => expect(installation.reason).toMatch(/could not verify/i));
	expect(await installation.forPreview()).toBeUndefined();
	await fs.rename(backup, manifest);
	expect(await installation.check()).toBe(true);
	expect(installation.directory).toBe(directory);
});

it("discards a successful check that finishes after switching to an invalid command", async () => {
	const old = installation.check();
	command = "npx @pfnet-research/pfpdf";
	expect(await installation.check()).toBe(false);
	expect(await old).toBe(false);
	expect(installation.directory).toBeUndefined();
	expect(installation.reason).toMatch(/installed pfpdf/);
	expect(changed).toHaveBeenCalledOnce();
});

it("stops exposing the old command immediately and ignores completions after unload", async () => {
	expect(await installation.check()).toBe(true);
	command += " --host-fonts";
	expect(installation.directory).toBeUndefined();
	const pending = installation.check();
	installation.dispose();
	changed.mockClear();
	expect(await pending).toBe(false);
	expect(installation.directory).toBeUndefined();
	expect(changed).not.toHaveBeenCalled();
});
