import { describe, expect, it } from "vitest";
import {
	DEFAULT_SETTINGS,
	getDocumentTemplate,
	mergeSettings,
	remapDocumentSettings,
	setDocumentTemplate,
	type PfpdfdianSettings,
} from "../src/core/settings";

describe("PfpdfdianSettings defaults and merging", () => {
	it("exposes expected secure and on-demand defaults", () => {
		expect(DEFAULT_SETTINGS.allowExternalResourcesInLivePreview).toBe(false);
		expect(DEFAULT_SETTINGS.defaultBuildScope).toBe("file");
		expect(DEFAULT_SETTINGS.pdfOutputMode).toBe("temp");
		expect(DEFAULT_SETTINGS.pfpdfCommand).toBe("pfpdf");
		expect(DEFAULT_SETTINGS.browserPath).toBe("");
		expect(DEFAULT_SETTINGS.hasSeenPdfRendererNotice).toBe(false);
		expect(DEFAULT_SETTINGS.extraArgs).toBe("");
		expect(DEFAULT_SETTINGS.customOutputDir).toBe("");
		expect(DEFAULT_SETTINGS.customTemplatePath).toBe("");
		expect(DEFAULT_SETTINGS.enableHostFonts).toBe(false);
		expect(DEFAULT_SETTINGS.liveDebounceMs).toBe(50);
		expect(DEFAULT_SETTINGS.scriptDebounceMs).toBe(250);
		expect(DEFAULT_SETTINGS.enableScriptsInLivePreview).toBe(true);
		expect(DEFAULT_SETTINGS.enableHtmlAutoClose).toBe(true);
		expect(DEFAULT_SETTINGS.enableHtmlAutoRename).toBe(true);
		expect(DEFAULT_SETTINGS.enableHtmlDiagnostics).toBe(true);
		expect(DEFAULT_SETTINGS.enableSyncScroll).toBe(true);
		expect(DEFAULT_SETTINGS.folderScopes).toEqual({});
		expect(DEFAULT_SETTINGS.documentTemplates).toEqual({ file: {}, folder: {} });
	});

	it("returns isolated default copies when raw data is null or undefined", () => {
		const fromNull = mergeSettings(null);
		const fromUndefined = mergeSettings(undefined);

		expect(fromNull).toEqual(DEFAULT_SETTINGS);
		expect(fromUndefined).toEqual(DEFAULT_SETTINGS);

		fromNull.folderScopes["reports"] = "folder";
		expect(DEFAULT_SETTINGS.folderScopes).toEqual({});
		expect(fromUndefined.folderScopes).toEqual({});
	});

	it("merges partial overrides and clones folderScopes", () => {
		const inputScopes: Record<string, "file" | "folder"> = {
			"docs/paper": "folder",
			notes: "file",
		};
		const merged = mergeSettings({
			hasSeenPdfRendererNotice: true,
			allowExternalResourcesInLivePreview: true,
			defaultBuildScope: "folder",
			pdfOutputMode: "alongside",
			pfpdfCommand: "npx @pfnet-research/pfpdf@latest",
			browserPath: "/opt/chromium",
			extraArgs: "--verbose",
			customOutputDir: "exports",
			customTemplatePath: "templates/custom",
			enableHostFonts: true,
			liveDebounceMs: 80,
			scriptDebounceMs: 400,
			enableScriptsInLivePreview: false,
			enableHtmlAutoClose: false,
			enableHtmlAutoRename: false,
			enableHtmlDiagnostics: false,
			enableSyncScroll: false,
			folderScopes: inputScopes,
		});

		expect(merged).toEqual<PfpdfdianSettings>({
			documentTemplates: { file: {}, folder: {} },
			hasSeenPdfRendererNotice: true,
			allowExternalResourcesInLivePreview: true,
			defaultBuildScope: "folder",
			pdfOutputMode: "alongside",
			pfpdfCommand: "npx @pfnet-research/pfpdf@latest",
			browserPath: "/opt/chromium",
			extraArgs: "--verbose",
			customOutputDir: "exports",
			customTemplatePath: "templates/custom",
			enableHostFonts: true,
			liveDebounceMs: 80,
			scriptDebounceMs: 400,
			enableScriptsInLivePreview: false,
			enableHtmlAutoClose: false,
			enableHtmlAutoRename: false,
			enableHtmlDiagnostics: false,
			enableSyncScroll: false,
			folderScopes: {
				"docs/paper": "folder",
				notes: "file",
			},
		});

		inputScopes["docs/paper"] = "file";
		expect(merged.folderScopes["docs/paper"]).toBe("folder");
	});

	it("round-trips independent file and folder selections and clears only the selected owner", () => {
		const file = { scope: "file", path: "chapters/intro.md" } as const;
		const folder = { scope: "folder", path: "chapters" } as const;
		const settings = mergeSettings(null);
		setDocumentTemplate(settings, file, { kind: "preset", name: "pfn" });
		setDocumentTemplate(settings, folder, { kind: "vault", path: "themes/book" });
		const reopened = mergeSettings(JSON.parse(JSON.stringify(settings)));
		expect(getDocumentTemplate(reopened, folder)).toEqual({ kind: "vault", path: "themes/book" });
		expect(getDocumentTemplate(reopened, file)).toEqual({ kind: "preset", name: "pfn" });
		setDocumentTemplate(reopened, folder, null);
		expect(getDocumentTemplate(reopened, folder)).toBeNull();
		expect(getDocumentTemplate(reopened, file)).toEqual({ kind: "preset", name: "pfn" });
		expect(getDocumentTemplate(settings, folder)).toEqual({ kind: "vault", path: "themes/book" });
	});

	it("moves owners, scope rules and vault template references, retaining missing template names after deletion", () => {
		const settings = mergeSettings({
			folderScopes: { "draft/chapters": "folder", draft2: "folder" },
			documentTemplates: {
				file: {
					"draft/intro.md": { kind: "vault", path: "draft/templates/book" },
					"draft2/note.md": { kind: "vault", path: "draft/templates/book" },
					"elsewhere.md": { kind: "external", path: "/outside/book" },
				},
				folder: { "draft/chapters": { kind: "preset", name: "compact" } },
			},
		});
		expect(remapDocumentSettings(settings, "draft", "final")).toBe(true);
		expect(settings.folderScopes).toEqual({ "final/chapters": "folder", draft2: "folder" });
		expect(settings.documentTemplates.file["final/intro.md"]).toEqual({ kind: "vault", path: "final/templates/book" });
		expect(settings.documentTemplates.folder["final/chapters"]).toEqual({ kind: "preset", name: "compact" });
		expect(remapDocumentSettings(settings, "final", null)).toBe(true);
		expect(settings.folderScopes).toEqual({ draft2: "folder" });
		expect(settings.documentTemplates.folder).toEqual({});
		expect(settings.documentTemplates.file).toEqual({
			"draft2/note.md": { kind: "vault", path: "final/templates/book" },
			"elsewhere.md": { kind: "external", path: "/outside/book" },
		});
		expect(remapDocumentSettings(settings, "unrelated.md", null)).toBe(false);
	});

	it("only restores known presets, vault-relative paths and absolute external paths", () => {
		const persisted = JSON.parse(JSON.stringify({ documentTemplates: { file: {
			"a.md": { kind: "preset", name: "invented" },
			"b.md": { kind: "vault", path: "../outside" },
			"c.md": { kind: "external", path: "relative/path" },
			"d.md": { kind: "vault", path: "templates\\book" },
		} } }));
		expect(mergeSettings(persisted).documentTemplates).toEqual({ file: { "d.md": { kind: "vault", path: "templates/book" } }, folder: {} });
	});

	it("ignores undefined fields and sanitizes invalid persisted values", () => {
		const corrupted = {
			pfpdfCommand: undefined,
			defaultBuildScope: "invalid" as unknown as "file",
			pdfOutputMode: "bogus" as unknown as "temp",
			liveDebounceMs: -10,
			scriptDebounceMs: Number.NaN,
			folderScopes: {
				validFolder: "folder",
				validFile: "file",
				badEntry: "workspace",
			} as unknown as Record<string, "file" | "folder">,
		};

		const merged = mergeSettings(corrupted);
		expect(merged.pfpdfCommand).toBe("pfpdf");
		expect(merged.browserPath).toBe("");
		expect(merged.defaultBuildScope).toBe("file");
		expect(merged.pdfOutputMode).toBe("temp");
		expect(merged.liveDebounceMs).toBe(50);
		expect(merged.scriptDebounceMs).toBe(250);
		expect(merged.folderScopes).toEqual({
			validFolder: "folder",
			validFile: "file",
		});
	});
});
