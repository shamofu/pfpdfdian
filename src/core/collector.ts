import {
	mergeFolderFrontMatter,
	parseFrontMatter,
	type ParsedFrontMatter,
} from "./frontmatter";
import { getParentFolder, normalizeVaultPath } from "./projectScope";
import type { BuildScope, DiagnosticItem } from "./types";

export interface SourceFileInput {
	path: string;
	content: string;
}

export interface CollectedSegment {
	filePath: string;
	/** 1-based inclusive start line in `combinedMarkdown`. */
	combinedStartLine: number;
	/** 1-based inclusive end line in `combinedMarkdown`. */
	combinedEndLine: number;
	/** 1-based line number in `filePath` corresponding to `combinedStartLine`. */
	sourceStartLine: number;
	/** Offset such that `sourceLine = combinedLine + lineOffset`. */
	lineOffset: number;
	hasFrontMatter: boolean;
}

export interface CollectedDocument {
	scope: BuildScope;
	activeFilePath: string;
	primaryFilePath: string;
	baseDir: string;
	sourceFiles: string[];
	frontMatter: ParsedFrontMatter;
	combinedMarkdown: string;
	segments: CollectedSegment[];
	diagnostics: DiagnosticItem[];
}

export interface SourceLineLocation {
	filePath: string;
	/** 1-based line number in `filePath`. */
	line: number;
}

export function comparePfpdfFilenames(a: string, b: string): number {
	return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

function normalizeNewlines(text: string): string {
	return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function collectDocument(
	files: readonly SourceFileInput[],
	activeFilePath: string,
	scope: BuildScope,
): CollectedDocument {
	const normalizedActive = normalizeVaultPath(activeFilePath);
	const baseDir = getParentFolder(normalizedActive);

	const normalizedFiles = files.map((file) => ({
		path: normalizeVaultPath(file.path),
		content: file.content,
	}));

	let selected: { path: string; content: string }[];
	if (scope === "folder") {
		selected = normalizedFiles
			.filter(
				(file) =>
					getParentFolder(file.path) === baseDir && file.path.endsWith(".md"),
			)
			.sort((a, b) => comparePfpdfFilenames(a.path, b.path));
	} else {
		const match = normalizedFiles.find((file) => file.path === normalizedActive);
		selected = match ? [match] : [];
	}

	if (selected.length === 0) {
		return {
			scope,
			activeFilePath: normalizedActive,
			primaryFilePath: normalizedActive,
			baseDir,
			sourceFiles: [],
			frontMatter: parseFrontMatter(""),
			combinedMarkdown: "",
			segments: [],
			diagnostics: [],
		};
	}

	const primaryFilePath = selected[0].path;
	const chapters: ParsedFrontMatter[] = [];
	const combinedLines: string[] = [];
	const segments: CollectedSegment[] = [];
	const diagnostics: DiagnosticItem[] = [];

	for (let i = 0; i < selected.length; i++) {
		const file = selected[i];
		const parsed = parseFrontMatter(file.content);

		chapters.push(parsed);
		if (parsed.parseError) {
			diagnostics.push({
				severity: "error",
				source: "frontmatter",
				...parsed.parseError,
				filePath: file.path,
			});
		}

		if (
			combinedLines.length > 0 &&
			combinedLines[combinedLines.length - 1] !== ""
		) {
			combinedLines.push("");
		}

		const normalizedBody = normalizeNewlines(parsed.body);
		const combinedStartLine = combinedLines.length + 1;
		const bodyLines =
			normalizedBody.length === 0 ? [] : normalizedBody.split("\n");

		for (const line of bodyLines) {
			combinedLines.push(line);
		}

		const combinedEndLine =
			bodyLines.length > 0
				? combinedStartLine + bodyLines.length - 1
				: combinedStartLine - 1;

		segments.push({
			filePath: file.path,
			combinedStartLine,
			combinedEndLine,
			sourceStartLine: parsed.bodyStartLine,
			lineOffset: parsed.bodyStartLine - combinedStartLine,
			hasFrontMatter: parsed.hasFrontMatter,
		});
	}

	return {
		scope,
		activeFilePath: normalizedActive,
		primaryFilePath,
		baseDir,
		sourceFiles: selected.map((file) => file.path),
		frontMatter: scope === "folder" ? mergeFolderFrontMatter(chapters) : chapters[0],
		combinedMarkdown: combinedLines.join("\n"),
		segments,
		diagnostics,
	};
}

export function mapCombinedLineToSource(
	doc: CollectedDocument,
	combinedLine: number,
): SourceLineLocation {
	const nonEmptySegments = doc.segments.filter(
		(segment) => segment.combinedEndLine >= segment.combinedStartLine,
	);
	if (nonEmptySegments.length === 0) {
		return {
			filePath: doc.primaryFilePath,
			line: Math.max(1, combinedLine),
		};
	}

	for (const segment of nonEmptySegments) {
		if (
			combinedLine >= segment.combinedStartLine &&
			combinedLine <= segment.combinedEndLine
		) {
			return {
				filePath: segment.filePath,
				line: Math.max(1, combinedLine + segment.lineOffset),
			};
		}
	}

	// If combinedLine sits on an inter-file blank separator or past EOF,
	// map to the closest preceding non-empty segment (or the first segment if before start).
	let chosen = nonEmptySegments[0];
	for (const segment of nonEmptySegments) {
		if (segment.combinedStartLine <= combinedLine) {
			chosen = segment;
		} else {
			break;
		}
	}

	const clampedCombined = Math.max(
		chosen.combinedStartLine,
		Math.min(combinedLine, chosen.combinedEndLine),
	);
	return {
		filePath: chosen.filePath,
		line: Math.max(1, clampedCombined + chosen.lineOffset),
	};
}
