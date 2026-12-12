import type { DiagnosticItem } from "../core/types";

export interface CompiledBlock {
	id: string;
	sourceFile: string;
	startLine: number;
	endLine: number;
	html: string;
	hash: string;
	hasScriptOrStyle: boolean;
}

export interface CompiledDocument {
	templateShell?: boolean;
	slides?: boolean;
	shellHash: string;
	headerHtml: string;
	blocks: CompiledBlock[];
	footerHtml: string;
	templateCss: string;
	pageSize: string;
	dir: string;
	lang: string;
	title: string;
	diagnostics: DiagnosticItem[];
	hasScripts: boolean;
}
