import type { TFile } from "obsidian";
import type { CollectedDocument, SourceFileInput } from "../core/collector";
import { getParentFolder, normalizeVaultPath, type DocumentTarget } from "../core/projectScope";

export class PreviewDocumentSession {
	target: DocumentTarget | null = null;
	file: TFile | null = null;
	primaryFilePath: string | null = null;
	files = new Set<string>();
	inputs = new Map<string, string>();
	watchedLocalAssets = new Set<string>();
	watchedBibFiles = new Set<string>();
	latestSourceHash = "";
	effectiveTemplate = "";
	private generation = 0;

	shows(target: DocumentTarget): boolean {
		return this.target?.path === target.path && this.target.scope === target.scope;
	}

	contains(filePath: string): boolean {
		if (!this.target) return false;
		const norm = normalizeVaultPath(filePath);
		return this.target.scope === "file" ? norm === this.target.path
			: norm.endsWith(".md") && getParentFolder(norm) === this.target.path;
	}

	bind(file: TFile, target: DocumentTarget): boolean {
		this.file = file;
		if (this.shows(target)) return false;
		this.target = target;
		this.effectiveTemplate = "";
		this.latestSourceHash = "";
		this.files = new Set([normalizeVaultPath(file.path)]);
		this.inputs.clear();
		this.primaryFilePath = target.scope === "file" ? target.path : null;
		this.watchedLocalAssets.clear();
		this.watchedBibFiles.clear();
		return true;
	}

	beginRefresh(): number {
		return ++this.generation;
	}

	isCurrent(generation: number): boolean {
		return generation === this.generation;
	}

	updateSources(inputs: SourceFileInput[], collected: CollectedDocument): boolean {
		this.inputs = new Map(inputs.map(input => [input.path, input.content]));
		const previous = Array.from(this.files).join("|");
		this.files = new Set(collected.sourceFiles);
		this.primaryFilePath = collected.primaryFilePath;
		return previous !== Array.from(this.files).join("|");
	}

	clear(keepFolder = false): void {
		++this.generation;
		// A build for the deleted manuscript may finish after this folder has new chapters.
		this.target = keepFolder && this.target ? { ...this.target } : null;
		this.file = null;
		this.primaryFilePath = null;
		this.files.clear();
		this.inputs.clear();
		this.latestSourceHash = "";
		this.watchedLocalAssets.clear();
		this.watchedBibFiles.clear();
	}
}
