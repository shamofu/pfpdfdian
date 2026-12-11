import type { BuildScope, PdfOutputMode } from "./types";
import * as path from "node:path";
import { PFPDF_TEMPLATE_PRESETS } from "./frontmatter";
import { normalizeVaultPath, type DocumentTarget, type SavedTemplate } from "./projectScope";

type DocumentTemplates = Record<BuildScope, Record<string, SavedTemplate>>;

export interface PfpdfdianSettings {
	allowExternalResourcesInLivePreview: boolean;
	defaultBuildScope: BuildScope;
	pdfOutputMode: PdfOutputMode;
	pfpdfCommand: string;
	browserPath: string;
	hasSeenPdfRendererNotice: boolean;
	extraArgs: string;
	customOutputDir: string;
	customTemplatePath: string;
	enableHostFonts: boolean;
	liveDebounceMs: number;
	scriptDebounceMs: number;
	enableScriptsInLivePreview: boolean;
	enableHtmlAutoClose: boolean;
	enableHtmlAutoRename: boolean;
	enableHtmlDiagnostics: boolean;
	enableSyncScroll: boolean;
	folderScopes: Record<string, BuildScope>;
	documentTemplates: DocumentTemplates;
}

const EMPTY_FOLDER_SCOPES: Readonly<Record<string, BuildScope>> = Object.freeze({});

export const DEFAULT_SETTINGS: Readonly<PfpdfdianSettings> = Object.freeze({
	allowExternalResourcesInLivePreview: false,
	defaultBuildScope: "file",
	pdfOutputMode: "temp",
	pfpdfCommand: "pfpdf",
	browserPath: "",
	hasSeenPdfRendererNotice: false,
	extraArgs: "",
	customOutputDir: "",
	customTemplatePath: "",
	enableHostFonts: false,
	liveDebounceMs: 50,
	scriptDebounceMs: 250,
	enableScriptsInLivePreview: true,
	enableHtmlAutoClose: true,
	enableHtmlAutoRename: true,
	enableHtmlDiagnostics: true,
	enableSyncScroll: true,
	folderScopes: EMPTY_FOLDER_SCOPES,
	documentTemplates: Object.freeze({ file: Object.freeze({}), folder: Object.freeze({}) }),
});

function isBuildScope(value: unknown): value is BuildScope {
	return value === "file" || value === "folder";
}

function isPdfOutputMode(value: unknown): value is PdfOutputMode {
	return value === "temp" || value === "alongside" || value === "custom";
}

function sanitizeNonNegativeNumber(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: fallback;
}

function sanitizeBoolean(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function sanitizeString(value: unknown, fallback: string): string {
	return typeof value === "string" ? value : fallback;
}

function sanitizeFolderScopes(
	raw: unknown,
): Record<string, BuildScope> {
	const result = new Map<string, BuildScope>();
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		for (const [folderPath, scope] of Object.entries(raw as Record<string, unknown>)) {
			if (isBuildScope(scope)) {
				result.set(normalizeVaultPath(folderPath), scope);
			}
		}
	}
	return Object.fromEntries(result);
}

function readSavedTemplate(raw: unknown): SavedTemplate | undefined {
	if (!raw || typeof raw !== "object" || !("kind" in raw)) return;
	if (raw.kind === "preset" && "name" in raw) {
		const preset = PFPDF_TEMPLATE_PRESETS.find(name => name === raw.name);
		return preset && { kind: "preset", name: preset };
	}
	if (!("path" in raw) || typeof raw.path !== "string" || raw.path.includes("\0")) return;
	if (raw.kind === "external" && (path.posix.isAbsolute(raw.path) || path.win32.isAbsolute(raw.path))) {
		return { kind: "external", path: raw.path };
	}
	if (raw.kind === "vault") {
		const relative = raw.path.trim().replace(/\\/g, "/");
		const normalized = normalizeVaultPath(relative);
		if (!path.win32.parse(relative).root && !path.win32.parse(normalized).root && !relative.split("/").includes("..")) {
			return { kind: "vault", path: normalized };
		}
	}
	return undefined;
}

function readTemplateMap(raw: unknown): Record<string, SavedTemplate> {
	const entries = new Map<string, SavedTemplate>();
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		for (const [key, value] of Object.entries(raw)) {
			const owner = normalizeVaultPath(key);
			const template = readSavedTemplate(value);
			if (owner && template) entries.set(owner, template);
		}
	}
	return Object.fromEntries(entries);
}

export function getDocumentTemplate(settings: PfpdfdianSettings, target: DocumentTarget): SavedTemplate | null {
	const entries = settings.documentTemplates[target.scope];
	return Object.hasOwn(entries, target.path) ? entries[target.path] : null;
}

export function setDocumentTemplate(settings: PfpdfdianSettings, target: DocumentTarget, template: SavedTemplate | null): void {
	const entries = settings.documentTemplates[target.scope];
	if (template) settings.documentTemplates[target.scope] = { ...entries, [target.path]: template };
	else delete entries[target.path];
}

/** Rekey documents under a moved or deleted vault path, keeping other documents' missing template choices. */
export function remapDocumentSettings(settings: PfpdfdianSettings, oldPath: string, newPath: string | null): boolean {
	const from = normalizeVaultPath(oldPath);
	const to = newPath === null ? null : normalizeVaultPath(newPath);
	if (!from || from === to) return false;
	let changed = false;
	function remap(key: string): string | null {
		if (key !== from && !key.startsWith(from + "/")) return key;
		return to === null ? null : to + key.slice(from.length);
	}
	function remapKeys<T>(entries: Record<string, T>): Record<string, T> {
		const next = new Map(Object.entries(entries));
		const moved = new Map<string, T>();
		for (const [key, value] of Object.entries(entries)) {
			const dest = remap(key);
			if (dest === key) continue;
			changed = true;
			next.delete(key);
			if (dest !== null) moved.set(dest, value);
		}
		return moved.size || next.size !== Object.keys(entries).length
			? Object.fromEntries([...next, ...moved]) : entries;
	}
	settings.folderScopes = remapKeys(settings.folderScopes);
	for (const scope of ["file", "folder"] as const) {
		const entries = remapKeys(settings.documentTemplates[scope]);
		settings.documentTemplates[scope] = entries;
		if (to === null) continue;
		for (const [owner, template] of Object.entries(entries)) {
			if (template.kind !== "vault") continue;
			const dest = remap(template.path);
			if (dest === null || dest === template.path) continue;
			entries[owner] = { kind: "vault", path: dest };
			changed = true;
		}
	}
	return changed;
}

export function mergeSettings(
	raw: Partial<PfpdfdianSettings> | null | undefined,
): PfpdfdianSettings {
	const input = raw && typeof raw === "object" ? raw : {};

	return {
		allowExternalResourcesInLivePreview: sanitizeBoolean(
			input.allowExternalResourcesInLivePreview,
			DEFAULT_SETTINGS.allowExternalResourcesInLivePreview,
		),
		defaultBuildScope: isBuildScope(input.defaultBuildScope)
			? input.defaultBuildScope
			: DEFAULT_SETTINGS.defaultBuildScope,
		pdfOutputMode: isPdfOutputMode(input.pdfOutputMode)
			? input.pdfOutputMode
			: DEFAULT_SETTINGS.pdfOutputMode,
		pfpdfCommand: sanitizeString(input.pfpdfCommand, DEFAULT_SETTINGS.pfpdfCommand),
		browserPath: sanitizeString(input.browserPath, DEFAULT_SETTINGS.browserPath),
		hasSeenPdfRendererNotice: input.hasSeenPdfRendererNotice === true,
		extraArgs: sanitizeString(input.extraArgs, DEFAULT_SETTINGS.extraArgs),
		customOutputDir: sanitizeString(
			input.customOutputDir,
			DEFAULT_SETTINGS.customOutputDir,
		),
		customTemplatePath: sanitizeString(
			input.customTemplatePath,
			DEFAULT_SETTINGS.customTemplatePath,
		),
		enableHostFonts: sanitizeBoolean(
			input.enableHostFonts,
			DEFAULT_SETTINGS.enableHostFonts,
		),
		liveDebounceMs: sanitizeNonNegativeNumber(
			input.liveDebounceMs,
			DEFAULT_SETTINGS.liveDebounceMs,
		),
		scriptDebounceMs: sanitizeNonNegativeNumber(
			input.scriptDebounceMs,
			DEFAULT_SETTINGS.scriptDebounceMs,
		),
		enableScriptsInLivePreview: sanitizeBoolean(
			input.enableScriptsInLivePreview,
			DEFAULT_SETTINGS.enableScriptsInLivePreview,
		),
		enableHtmlAutoClose: sanitizeBoolean(
			input.enableHtmlAutoClose,
			DEFAULT_SETTINGS.enableHtmlAutoClose,
		),
		enableHtmlAutoRename: sanitizeBoolean(
			input.enableHtmlAutoRename,
			DEFAULT_SETTINGS.enableHtmlAutoRename,
		),
		enableHtmlDiagnostics: sanitizeBoolean(
			input.enableHtmlDiagnostics,
			DEFAULT_SETTINGS.enableHtmlDiagnostics,
		),
		enableSyncScroll: sanitizeBoolean(
			input.enableSyncScroll,
			DEFAULT_SETTINGS.enableSyncScroll,
		),
		folderScopes: sanitizeFolderScopes(input.folderScopes),
		documentTemplates: {
			file: readTemplateMap(input.documentTemplates?.file),
			folder: readTemplateMap(input.documentTemplates?.folder),
		},
	};
}
