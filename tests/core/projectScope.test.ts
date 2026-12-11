import { describe, expect, it } from "vitest";
import {
	getParentFolder,
	normalizeVaultPath,
	resolveDocumentTarget,
	resolveProjectScope,
	setFolderScope,
	templateArgument,
} from "../../src/core/projectScope";
import * as path from "node:path";

describe("projectScope", () => {
	it("keys folder documents by their direct directory and file documents by the note", () => {
		const folders = { docs: "folder" } as const;
		expect(resolveDocumentTarget("docs/A.md", "file", folders)).toEqual({ scope: "folder", path: "docs" });
		expect(resolveDocumentTarget("docs/B.md", "file", folders)).toEqual({ scope: "folder", path: "docs" });
		expect(resolveDocumentTarget("docs/nested/A.md", "file", folders)).toEqual({ scope: "file", path: "docs/nested/A.md" });
		expect(resolveDocumentTarget("A.md", "folder", {})).toEqual({ scope: "file", path: "A.md" });
	});

	it("distinguishes templates stored as vault directories from identically named presets", () => {
		const root = path.resolve("vault");
		expect(templateArgument({ kind: "vault", path: "book" }, root)).toBe(path.join(root, "book"));
		expect(templateArgument({ kind: "preset", name: "book" }, root)).toBe("book");
		const external = path.resolve("Shared", "book");
		expect(templateArgument({ kind: "external", path: external }, root)).toBe(external);
	});
	it("normalizes Windows and POSIX Vault paths and extracts parent folders", () => {
		expect(normalizeVaultPath("docs\\report\\01_intro.md")).toBe(
			"docs/report/01_intro.md",
		);
		expect(normalizeVaultPath("/docs//report/01_intro.md")).toBe(
			"docs/report/01_intro.md",
		);
		expect(normalizeVaultPath("./note.md")).toBe("note.md");
		expect(normalizeVaultPath(" ././\\日本語//note.md/// ")).toBe("日本語/note.md");
		expect(normalizeVaultPath("/".repeat(8192))).toBe("");
		expect(normalizeVaultPath("reports/" + "chapter/".repeat(2048))).toBe("reports/" + "chapter/".repeat(2047) + "chapter");

		expect(getParentFolder("docs/report/01_intro.md")).toBe("docs/report");
		expect(getParentFolder("docs\\日本語フォルダ\\01_intro.md")).toBe(
			"docs/日本語フォルダ",
		);
		expect(getParentFolder("root-note.md")).toBe("");
		expect(getParentFolder("/root-note.md")).toBe("");
	});

	it("gives folder overrides precedence over global defaultBuildScope", () => {
		const folderScopes = {
			"papers/2026": "folder" as const,
			"notes/scratch": "file" as const,
		};

		const overriddenFolder = resolveProjectScope(
			"papers/2026/02_methods.md",
			"file",
			folderScopes,
		);
		expect(overriddenFolder).toEqual({
			scope: "folder",
			requestedScope: "folder",
			folderPath: "papers/2026",
			isOverride: true,
			rootFallback: false,
		});

		const overriddenFile = resolveProjectScope(
			"notes\\scratch\\idea.md",
			"folder",
			folderScopes,
		);
		expect(overriddenFile).toEqual({
			scope: "file",
			requestedScope: "file",
			folderPath: "notes/scratch",
			isOverride: true,
			rootFallback: false,
		});

		const fallbackToDefault = resolveProjectScope(
			"other/doc.md",
			"folder",
			folderScopes,
		);
		expect(fallbackToDefault).toEqual({
			scope: "folder",
			requestedScope: "folder",
			folderPath: "other",
			isOverride: false,
			rootFallback: false,
		});
	});

	it("guards Vault root against accidental folder merges by falling back to file scope", () => {
		const fromDefault = resolveProjectScope("README.md", "folder", {});
		expect(fromDefault).toEqual({
			scope: "file",
			requestedScope: "folder",
			folderPath: "",
			isOverride: false,
			rootFallback: true,
		});

		const fromRootOverride = resolveProjectScope("index.md", "file", {
			"": "folder",
		});
		expect(fromRootOverride).toEqual({
			scope: "file",
			requestedScope: "folder",
			folderPath: "",
			isOverride: true,
			rootFallback: true,
		});
	});

	it("updates and removes normalized folder scope entries via setFolderScope", () => {
		const updated = setFolderScope({}, "研究 ノート\\2026年 論文\\", "folder");
		expect(updated).toEqual({ "研究 ノート/2026年 論文": "folder" });

		const cleared = setFolderScope(updated, "研究 ノート/2026年 論文", null);
		expect(cleared).toEqual({});
	});
});
