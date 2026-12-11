import * as path from "node:path";
import type { BuildScope, PfpdfTemplatePreset } from "./types";

export interface DocumentTarget {
	scope: BuildScope;
	path: string;
}

export type SavedTemplate =
	| { kind: "preset"; name: PfpdfTemplatePreset }
	| { kind: "vault"; path: string }
	| { kind: "external"; path: string };

export function templateArgument(template: SavedTemplate, vaultRoot: string): string {
	switch (template.kind) {
		case "preset": return template.name;
		case "vault": return path.resolve(vaultRoot, template.path);
		case "external": return template.path;
	}
}

export interface ProjectScopeResolution {
	/** Effective resolved scope after applying the Vault-root safety guard. */
	scope: BuildScope;
	/** Scope before applying the Vault-root safety guard. */
	requestedScope: BuildScope;
	/** Normalized POSIX parent folder path (`""` for Vault root). */
	folderPath: string;
	/** True when an explicit entry in `folderScopes` matched `folderPath`. */
	isOverride: boolean;
	/** True when `"folder"` was requested at Vault root (`""`) and safely fell back to `"file"`. */
	rootFallback: boolean;
}

/**
 * Normalizes a Vault-relative path to POSIX forward slashes with no leading
 * `./` or `/`, no duplicate `/`, and no trailing `/`.
 */
export function normalizeVaultPath(filePath: string): string {
	const pathText = filePath.replace(/\\/g, "/").trim();
	let start = 0;
	while (pathText.startsWith("./", start)) start += 2;
	const normalized = pathText.slice(start).replace(/\/+/g, "/");
	return normalized.slice(normalized.startsWith("/") ? 1 : 0, normalized.endsWith("/") ? -1 : undefined);
}

/**
 * Returns the normalized parent folder path of a Vault file, or `""` if the
 * file resides directly at the Vault root.
 */
export function getParentFolder(filePath: string): string {
	const normalized = normalizeVaultPath(filePath);
	const lastSlash = normalized.lastIndexOf("/");
	if (lastSlash === -1) {
		return "";
	}
	return normalized.slice(0, lastSlash);
}

export function resolveProjectScope(
	filePath: string,
	defaultScope: BuildScope,
	folderScopes: Record<string, BuildScope>,
): ProjectScopeResolution {
	const folderPath = getParentFolder(filePath);

	let override: BuildScope | undefined;
	if (Object.prototype.hasOwnProperty.call(folderScopes, folderPath)) {
		override = folderScopes[folderPath];
	} else {
		for (const [key, value] of Object.entries(folderScopes)) {
			if (normalizeVaultPath(key) === folderPath) {
				override = value;
				break;
			}
		}
	}

	const isOverride = override !== undefined;
	const requestedScope: BuildScope = override ?? defaultScope;

	if (folderPath === "" && requestedScope === "folder") {
		return {
			scope: "file",
			requestedScope,
			folderPath,
			isOverride,
			rootFallback: true,
		};
	}

	return {
		scope: requestedScope,
		requestedScope,
		folderPath,
		isOverride,
		rootFallback: false,
	};
}

export function setFolderScope(
	folderScopes: Record<string, BuildScope>,
	folderPath: string,
	scope: BuildScope | null,
): Record<string, BuildScope> {
	const normalizedKey = normalizeVaultPath(folderPath);
	const next = new Map<string, BuildScope>();
	for (const [key, value] of Object.entries(folderScopes)) {
		const norm = normalizeVaultPath(key);
		if (norm !== normalizedKey) {
			next.set(norm, value);
		}
	}
	if (scope !== null) {
		next.set(normalizedKey, scope);
	}
	return Object.fromEntries(next);
}

export function resolveDocumentTarget(
	filePath: string, defaultScope: BuildScope, folderScopes: Record<string, BuildScope>,
): DocumentTarget {
	const { scope, folderPath } = resolveProjectScope(filePath, defaultScope, folderScopes);
	return { scope, path: scope === "folder" ? folderPath : normalizeVaultPath(filePath) };
}
