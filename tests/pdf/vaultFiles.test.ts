import * as fs from "node:fs";
import * as path from "node:path";
import { TFile } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { readBuildSources, readPdfBytes } from "../../src/pdf/vaultFiles";
import { makeTempDir } from "./tempDirectory";

function testVault(...paths: string[]) {
	const files = paths.map(name => Object.assign(new TFile(), { path: name }));
	return {
		getFileByPath: vi.fn((name: string) => files.find(file => file.path === name) ?? null),
		read: vi.fn(async (file: TFile) => "saved " + file.path),
		readBinary: vi.fn(async (_file: TFile) => Uint8Array.of(1).buffer),
		adapter: {
			read: vi.fn(async (name: string) => "unindexed " + name),
			readBinary: vi.fn(async (_name: string) => Uint8Array.of(2).buffer),
		},
	};
}

describe("PDF build sources", () => {
	it("reads a saved note once and uses the adapter only for unindexed paths", async () => {
		const vault = testVault("本文.md");
		const root = makeTempDir();
		for (const [name, prefix] of [["本文.md", "saved"], [".draft.md", "unindexed"]]) {
			expect(await readBuildSources(vault, { scope: "file", path: name }, path.join(root, name)))
				.toEqual([{ path: name, content: prefix + " " + name }]);
		}
		expect(vault.read).toHaveBeenCalledTimes(1);
		expect(vault.adapter.read).toHaveBeenCalledExactlyOnceWith(".draft.md");
	});

	it("matches pfpdf's immediate lowercase .md files in UTF-8 byte order, including hidden chapters", async () => {
		const folder = makeTempDir();
		for (const name of ["章.md", "a.md", "Z.md", ".hidden.md", "other.MD", "image.png"]) {
			fs.writeFileSync(path.join(folder, name), "disk");
		}
		fs.mkdirSync(path.join(folder, "nested.md"));
		fs.writeFileSync(path.join(folder, "nested.md", "skip.md"), "disk");
		const vault = testVault("本/章.md", "本/Z.md", "本/a.md");
		const sources = await readBuildSources(vault, { scope: "folder", path: "本" }, folder);
		expect(sources).toEqual([
			{ path: "本/.hidden.md", content: "unindexed 本/.hidden.md" },
			{ path: "本/Z.md", content: "saved 本/Z.md" },
			{ path: "本/a.md", content: "saved 本/a.md" },
			{ path: "本/章.md", content: "saved 本/章.md" },
		]);
		expect(vault.read).toHaveBeenCalledTimes(3);
		expect(vault.adapter.read).toHaveBeenCalledExactlyOnceWith("本/.hidden.md");
	});

	it.skipIf(process.platform === "win32")("includes file symlinks but skips directory and dangling symlinks", async () => {
		const folder = makeTempDir();
		fs.writeFileSync(path.join(folder, "source.txt"), "disk");
		fs.symlinkSync("source.txt", path.join(folder, "link.md"));
		fs.symlinkSync("missing", path.join(folder, "missing.md"));
		fs.symlinkSync(".", path.join(folder, "dir.md"));
		expect(await readBuildSources(testVault(), { scope: "folder", path: "Book" }, folder))
			.toEqual([{ path: "Book/link.md", content: "unindexed Book/link.md" }]);
	});

	it("leaves single-file and directory read failures to the CLI but never stages an incomplete folder", async () => {
		const vault = testVault("Book/A.md");
		const folder = makeTempDir();
		const file = path.join(folder, "A.md");
		fs.writeFileSync(file, "disk");
		vault.read.mockRejectedValue(new Error("read failed"));
		expect(await readBuildSources(vault, { scope: "file", path: "Book/A.md" }, file)).toEqual([]);
		expect(await readBuildSources(vault, { scope: "folder", path: "Absent" }, path.join(folder, "Absent"))).toEqual([]);
		await expect(readBuildSources(vault, { scope: "folder", path: "Book" }, folder)).rejects.toThrow("read failed");
		expect(vault.adapter.read).not.toHaveBeenCalled();
	});
});

describe("generated PDF reads", () => {
	it("reads a new output immediately, then uses the registered file on a rebuild", async () => {
		const root = makeTempDir();
		const output = path.join(root, "本", "第 1 章.pdf");
		const vault = testVault("本/第 1 章.pdf");
		vault.getFileByPath.mockReturnValueOnce(null);
		expect(await readPdfBytes(vault, root, output)).toEqual(Uint8Array.of(2));
		expect(await readPdfBytes(vault, root, output)).toEqual(Uint8Array.of(1));
		expect(vault.adapter.readBinary).toHaveBeenCalledExactlyOnceWith("本/第 1 章.pdf");
		expect(vault.readBinary).toHaveBeenCalledTimes(1);
	});

	it.each([true, false])("propagates vault errors without reading the file directly (indexed %s)", async indexed => {
		const root = makeTempDir();
		const output = path.join(root, "note.pdf");
		fs.writeFileSync(output, "disk");
		const vault = testVault(...(indexed ? ["note.pdf"] : []));
		vault.readBinary.mockRejectedValue(new Error("vault failed"));
		vault.adapter.readBinary.mockRejectedValue(new Error("adapter failed"));
		await expect(readPdfBytes(vault, root, output)).rejects.toThrow(indexed ? "vault failed" : "adapter failed");
		expect(vault.adapter.readBinary).toHaveBeenCalledTimes(indexed ? 0 : 1);
	});

	it("reads external PDFs without confusing sibling folders with the vault", async () => {
		const dir = makeTempDir();
		const root = path.join(dir, "Vault");
		const external = path.join(dir, "Vault-exports");
		fs.mkdirSync(external);
		const vault = testVault();
		for (const pdf of [path.join(dir, "temp.pdf"), path.join(external, "book.pdf")]) {
			fs.writeFileSync(pdf, Uint8Array.of(3, 4));
			const bytes = await readPdfBytes(vault, root, pdf);
			expect(bytes).toEqual(Uint8Array.of(3, 4));
			expect(bytes.buffer.byteLength).toBe(2);
		}
		expect(vault.getFileByPath).not.toHaveBeenCalled();
	});

	it.runIf(process.platform === "win32")("keeps an output on a different drive outside the vault", async () => {
		const output = path.join(makeTempDir(), "note.pdf");
		fs.writeFileSync(output, "PDF");
		const vault = testVault();
		const root = output.toUpperCase().startsWith("Z:") ? "Y:/Vault" : "Z:/Vault";
		expect(await readPdfBytes(vault, root, output)).toEqual(new TextEncoder().encode("PDF"));
		expect(vault.getFileByPath).not.toHaveBeenCalled();
	});
});
