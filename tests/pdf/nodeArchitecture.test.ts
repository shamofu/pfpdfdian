import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readNodeArchitecture } from "../../src/pdf/nodeArchitecture";

function pe(machine: number, magic: number): Buffer {
	const offset = 0x100;
	const data = Buffer.alloc(offset + 0x100);
	data.write("MZ");
	data.writeUInt32LE(offset, 0x3c);
	data.write("PE\0\0", offset);
	data.writeUInt16LE(machine, offset + 4);
	data.writeUInt16LE(0xe0, offset + 20);
	data.writeUInt16LE(2, offset + 22);
	data.writeUInt16LE(magic, offset + 24);
	return data;
}

function elf(machine: number, bits: number): Buffer {
	const data = Buffer.alloc(64);
	data.writeUInt32BE(0x7f454c46);
	data[4] = bits === 32 ? 1 : 2;
	data[5] = data[6] = 1;
	data.writeUInt16LE(3, 16);
	data.writeUInt16LE(machine, 18);
	return data;
}

function macho(magic: number, cpu: number): Buffer {
	const data = Buffer.alloc(64);
	data.writeUInt32LE(magic);
	data.writeUInt32LE(cpu, 4);
	data.writeUInt32LE(2, 12);
	return data;
}

describe("readNodeArchitecture", () => {
	let directory: string;
	beforeAll(async () => { directory = await mkdtemp(join(tmpdir(), "pfpdfdian-node-header-")); });
	afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

	it.each([
		["PE x86", pe(0x014c, 0x10b), "ia32"],
		["PE x64", pe(0x8664, 0x20b), "x64"],
		["PE ARM64", pe(0xaa64, 0x20b), "arm64"],
		["ELF x86", elf(3, 32), "ia32"],
		["ELF x64", elf(62, 64), "x64"],
		["ELF ARM64", elf(183, 64), "arm64"],
		["Mach-O x86", macho(0xfeedface, 7), "ia32"],
		["Mach-O x64", macho(0xfeedfacf, 0x01000007), "x64"],
		["Mach-O ARM64", macho(0xfeedfacf, 0x0100000c), "arm64"],
		["Hybrid PE ARM64X", pe(0xa64e, 0x20b), undefined],
		["Inconsistent PE class", pe(0x014c, 0x20b), undefined],
		["Truncated PE", pe(0x8664, 0x20b).subarray(0, 65), undefined],
		["Inconsistent ELF class", elf(62, 32), undefined],
		["Unsupported ELF CPU", elf(243, 64), undefined],
		["Universal Mach-O", macho(0xbebafeca, 2), undefined],
		["Universal 64-bit Mach-O", macho(0xbfbafeca, 2), undefined],
		["Inconsistent Mach-O class", macho(0xfeedface, 0x01000007), undefined],
		["Script", Buffer.from("#!/usr/bin/env sh\n"), undefined],
	] as const)("%s", async (name, data, expected) => {
		const path = join(directory, name);
		await writeFile(path, data);
		expect(await readNodeArchitecture(path)).toBe(expected);
	});

	it("treats missing paths and directories as unknown", async () => {
		expect(await readNodeArchitecture(directory)).toBeUndefined();
		expect(await readNodeArchitecture(join(directory, "missing"))).toBeUndefined();
	});

	it.skipIf(process.platform === "darwin" || !["x64", "arm64", "ia32"].includes(process.arch))(
		"recognizes the installed Node executable", async () => {
			expect(await readNodeArchitecture(process.execPath)).toBe(process.arch);
		});
});
