import { vi } from "vitest";

export class EditorSuggest<T> {
	public scope = { register: vi.fn() };
	public suggestions = { useSelectedItem: vi.fn() };
	public app: unknown;
	public limit = 100;
	public context: unknown = null;

	constructor(app: unknown) {
		this.app = app;
	}

	public close(): void {
		// no-op stub for unit tests
	}

	public onTrigger(_cursor: unknown, _editor: unknown, _file: unknown): unknown {
		return null;
	}

	public getSuggestions(_context: unknown): Promise<T[]> | T[] {
		return [];
	}

	public renderSuggestion(_value: T, _el: HTMLElement): void {
		// no-op
	}

	public selectSuggestion(_value: T, _evt: MouseEvent | KeyboardEvent): void {
		// no-op
	}
}

export class TFile {
	public path: string;
	public name: string;
	public extension: string;
	public stat = { mtime: 1 };

	constructor(filePath = "") {
		this.path = filePath;
		const parts = filePath.split("/");
		this.name = parts[parts.length - 1] ?? filePath;
		const dot = this.name.lastIndexOf(".");
		this.extension = dot === -1 ? "" : this.name.slice(dot + 1);
	}
}
