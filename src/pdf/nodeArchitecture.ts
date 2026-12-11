import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";

type NodeArchitecture = "ia32" | "x64" | "arm64";

async function readHeader(file: FileHandle): Promise<NodeArchitecture | undefined> {
	const header = Buffer.alloc(64);
	if (!(await file.stat()).isFile() || (await file.read(header, 0, header.length, 0)).bytesRead < header.length) return;

	if (header.readUInt16BE(0) === 0x4d5a) { // MZ
		// The DOS header points to the PE signature, COFF header and optional header.
		const offset = header.readUInt32LE(0x3c);
		if (offset < header.length || (await file.read(header, 0, 26, offset)).bytesRead !== 26) return;
		if (header.readUInt32LE(0) !== 0x4550 || header.readUInt16LE(20) < 2) return;
		const flags = header.readUInt16LE(22);
		if (!(flags & 0x0002) || (flags & 0x2000)) return; // Executable image, excluding DLLs.
		const machine = header.readUInt16LE(4);
		const magic = header.readUInt16LE(24);
		if (magic === 0x10b && machine === 0x014c) return "ia32";
		if (magic === 0x20b && machine === 0x8664) return "x64";
		if (magic === 0x20b && machine === 0xaa64) return "arm64";
		return;
	}

	if (header.readUInt32BE(0) === 0x7f454c46) { // ELF
		if (header[5] !== 1 || header[6] !== 1) return; // Little-endian ELF version 1.
		const type = header.readUInt16LE(16);
		if (type !== 2 && type !== 3) return; // Executable or position-independent executable.
		const machine = header.readUInt16LE(18);
		if (header[4] === 1 && machine === 3) return "ia32";
		if (header[4] === 2 && machine === 62) return "x64";
		if (header[4] === 2 && machine === 183) return "arm64";
		return;
	}

	// A universal Mach-O has several slices. The header alone cannot say which will run.
	const magic = header.readUInt32LE(0);
	if (header.readUInt32LE(12) !== 2) return; // MH_EXECUTE
	const cpu = header.readUInt32LE(4);
	if (magic === 0xfeedface && cpu === 7) return "ia32";
	if (magic === 0xfeedfacf && cpu === 0x01000007) return "x64";
	if (magic === 0xfeedfacf && cpu === 0x0100000c) return "arm64";
	return;
}

/** Identify the selected Node runtime without starting it or reading its executable body. */
export async function readNodeArchitecture(executable: string): Promise<NodeArchitecture | undefined> {
	try {
		const file = await open(executable, constants.O_RDONLY | constants.O_NONBLOCK);
		try {
			return await readHeader(file);
		} finally {
			await file.close();
		}
	} catch {
		return undefined;
	}
}
