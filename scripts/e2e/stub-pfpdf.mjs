import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const BLANK_PFPDF_KEY_RE =
	/^[ \t]*(title|author|series|subtitle|date|page_size|confidential|lang|dir|bibliography|template|toc|cover|logo|slides|section_covers|slide_font_size)[ \t]*:[ \t]*(?:""|''|null|~)?[ \t]*$/i;

function validateStubFrontMatter(filePath, rawContent) {
	const text = rawContent.startsWith("\uFEFF") ? rawContent.slice(1) : rawContent;
	const lines = text.split(/\r?\n/);
	if (lines[0] !== "---") {
		return null;
	}
	let closeIdx = -1;
	for (let i = 1; i < lines.length; i += 1) {
		if (lines[i] === "---" || lines[i] === "...") {
			closeIdx = i;
			break;
		}
	}
	if (closeIdx < 0) {
		return `${filePath}: front matter is not closed with --- or ...`;
	}
	const yamlLines = lines.slice(1, closeIdx);
	const meaningfulLines = yamlLines.filter(
		(line) => line.trim().length > 0 && !line.trim().startsWith("#"),
	);
	if (meaningfulLines.length === 0) {
		return `${filePath}: front matter must be a mapping`;
	}
	for (const line of meaningfulLines) {
		const blankMatch = BLANK_PFPDF_KEY_RE.exec(line);
		if (blankMatch) {
			return `${filePath}: front matter ${blankMatch[1]}: empty or null value is not allowed`;
		}
	}
	return null;
}

function escapePdfLiteralString(value) {
	return value
		.replace(/[^\x20-\x7e]/g, "?")
		.replace(/\\/g, "\\\\")
		.replace(/\(/g, "\\(")
		.replace(/\)/g, "\\)");
}

export function buildMinimalPdfBuffer(label = "pfpdfdian E2E stub PDF", pageCount = 1) {
	const safeLabel = escapePdfLiteralString(label);
	const kids = Array.from({ length: pageCount }, (_, i) => `${4 + i * 2} 0 R`);
	const objects = [
		"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
		`2 0 obj\n<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pageCount} >>\nendobj\n`,
		"3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
	];
	for (let i = 0; i < pageCount; i++) {
		const pageId = 4 + i * 2;
		const stream = `BT\n/F1 18 Tf\n72 720 Td\n(${safeLabel} - ${i + 1}) Tj\nET`;
		objects.push(
			`${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageId + 1} 0 R >>\nendobj\n`,
			`${pageId + 1} 0 obj\n<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream\nendobj\n`,
		);
	}

	const parts = ["%PDF-1.4\n"];
	let offset = Buffer.byteLength(parts[0], "latin1");
	const offsets = [];

	for (const obj of objects) {
		offsets.push(offset);
		parts.push(obj);
		offset += Buffer.byteLength(obj, "latin1");
	}

	const xrefOffset = offset;
	parts.push(`xref\n0 ${objects.length + 1}\n`);
	parts.push("0000000000 65535 f \n");
	for (const objOffset of offsets) {
		parts.push(`${String(objOffset).padStart(10, "0")} 00000 n \n`);
	}
	parts.push(
		`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
	);

	return Buffer.from(parts.join(""), "latin1");
}

function parseStubArgs(argv) {
	let doctor = false;
	let inputPath = "";
	let outputPath = "";

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--doctor") {
			doctor = true;
		} else if (arg === "--input" && i + 1 < argv.length) {
			inputPath = argv[++i];
		} else if (arg === "--output" && i + 1 < argv.length) {
			outputPath = argv[++i];
		}
	}

	return { doctor, inputPath, outputPath };
}

export function runStubCli(argv) {
	const { doctor, inputPath, outputPath } = parseStubArgs(argv);

	if (doctor) {
		process.stdout.write("pfpdf stub doctor ok\n");
		return 0;
	}

	if (!inputPath || !outputPath) {
		process.stderr.write("stub-pfpdf requires --input <path> and --output <path>\n");
		return 1;
	}

	let stats;
	try {
		stats = statSync(inputPath);
	} catch (error) {
		process.stderr.write(
			`stub-pfpdf input not found: ${inputPath} (${error instanceof Error ? error.message : String(error)})\n`,
		);
		return 1;
	}

	let pageCount = 1;
	if (stats.isFile()) {
		// Verify flushed source file is readable and has valid pfpdf front matter
		const content = readFileSync(inputPath, "utf8");
		pageCount += Array.from(content.matchAll(/^_{3,}[ \t]*\r?$/gm)).length;
		const fmError = validateStubFrontMatter(inputPath, content);
		if (fmError) {
			process.stderr.write(`pfpdf: error: ${fmError}\n`);
			return 2;
		}
	} else if (stats.isDirectory()) {
		for (const entry of readdirSync(inputPath, { withFileTypes: true })) {
			if (!entry.isFile() || !entry.name.endsWith(".md")) {
				continue;
			}
			const full = join(inputPath, entry.name);
			const content = readFileSync(full, "utf8");
			const fmError = validateStubFrontMatter(full, content);
			if (fmError) {
				process.stderr.write(`pfpdf: error: ${fmError}\n`);
				return 2;
			}
		}
	}

	mkdirSync(dirname(outputPath), { recursive: true });
	writeFileSync(outputPath, buildMinimalPdfBuffer("pfpdfdian E2E stub PDF", pageCount));
	process.stdout.write(`Stub pfpdf built: ${outputPath} from ${inputPath}\n`);
	return 0;
}

async function streamBuildLog(args) {
	const mode = args[args.indexOf("--fixture-mode") + 1];
	const directory = args[args.indexOf("--fixture-directory") + 1];

	async function waitForFile(name) {
		const file = join(directory, name);
		const deadline = Date.now() + 45_000;
		while (!existsSync(file)) {
			if (Date.now() >= deadline) throw new Error("Timed out waiting for " + name);
			await delay(25);
		}
	}

	process.stdout.write(Array.from({ length: 100 }, (_, i) => `${mode} output ${i + 1}\n`).join(""));
	process.stderr.write("組版の途中経過\n");
	await waitForFile("continue");
	process.stdout.write(mode + " next page\n");
	await waitForFile("finish");
	if (mode === "failure") {
		process.stderr.write("fixture rendering failed\n");
		return 2;
	}
	return runStubCli(args);
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
	const args = process.argv.slice(2);
	process.exitCode = args.includes("--fixture-mode") ? await streamBuildLog(args) : runStubCli(args);
}
