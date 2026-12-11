export type BuildScope = "file" | "folder";

export type PdfOutputMode = "temp" | "alongside" | "custom";

export type PfpdfTemplatePreset =
	| "default"
	| "academic"
	| "book"
	| "compact"
	| "notebook"
	| "pfn"
	| "technical";

export type PfpdfDirection = "ltr" | "rtl" | "auto";

export type PfpdfPageSizePreset =
	| "A3"
	| "A4"
	| "A5"
	| "JIS-B4"
	| "JIS-B5"
	| "ISO-B4"
	| "ISO-B5"
	| "Letter"
	| "Legal";

export type DiagnosticSeverity = "error" | "warning" | "info";

export type DiagnosticSource =
	| "frontmatter"
	| "html"
	| "script"
	| "style"
	| "citation"
	| "obsidian"
	| "preview"
	| "asset"
	| "pdf"
	| (string & {});

export interface DiagnosticItem {
	severity: DiagnosticSeverity;
	source: DiagnosticSource;
	message: string;
	/** 1-based line number in the target file. */
	line: number;
	/** Optional 1-based column number. */
	column?: number;
	/** 0-based start character offset in the document. */
	from: number;
	/** 0-based end character offset in the document. */
	to: number;
	/** Optional Vault-relative file path. */
	filePath?: string;
}

export type ConsoleLogLevel = "log" | "info" | "warn" | "error";

export interface ConsoleEntry {
	level: ConsoleLogLevel;
	message: string;
	timestamp: number;
}
