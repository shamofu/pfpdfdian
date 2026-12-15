import { createHash } from "node:crypto";
import { t } from "../i18n";
import { createHtmlElement } from "../core/dom";
import type { CollectedDocument } from "../core/collector";
import { parseMarkdownBlocks } from "./markdownBlocks";
import { parsePreviewFragment, previewElements } from "./htmlFragment";
import { fnv1aHash } from "../core/hash";
import { getParentFolder, normalizeVaultPath } from "../core/projectScope";
import type { DiagnosticItem } from "../core/types";
import type { CompiledBlock, CompiledDocument } from "./compiledDocument";

export interface AssetReader {
	readText(vaultPath: string): Promise<string | null>;
	readBinary(vaultPath: string): Promise<Uint8Array | ArrayBuffer | null>;
}

export interface BinaryDataUriCacheEntry {
	size: number;
	fingerprint: string;
	dataUri: string;
}

export interface AssetInlineOptions {
	/** Normalized Vault directory of the document (`""` for Vault root). */
	baseDir: string;
	reader: AssetReader;
	allowExternalResources: boolean;
	/** Per-asset binary size limit in bytes (default: 10 MiB). */
	maxBinaryBytes?: number;
	/** Optional cross-render cache for inlined binary data URIs keyed by Vault path. */
	binaryCache?: Map<string, BinaryDataUriCacheEntry>;
}

export interface InlinedPreviewDocument extends CompiledDocument {
	effectiveShellHash: string;
	binaryAssetHash: string;
	watchedLocalAssets: string[];
	blockedExternalResources: string[];
}

export const DEFAULT_MAX_BINARY_BYTES = 10 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".svg": "image/svg+xml",
	".bmp": "image/bmp",
	".ico": "image/x-icon",
	".avif": "image/avif",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".otf": "font/otf",
};

export function getMimeType(vaultPath: string): string {
	const dot = vaultPath.lastIndexOf(".");
	if (dot === -1) {
		return "application/octet-stream";
	}
	const ext = vaultPath.slice(dot).toLowerCase();
	return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

function bytesToBase64(bytes: Uint8Array): string {
	if (typeof Buffer !== "undefined") {
		return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
			"base64",
		);
	}
	let binary = "";
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.length; i += chunkSize) {
		const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
		binary += String.fromCharCode(...chunk);
	}
	return btoa(binary);
}

function isExternalUrl(url: string): boolean {
	return /^(?:https?:)?\/\//i.test(url.trim());
}

function isSpecialOrInlinedUrl(url: string): boolean {
	const trimmed = url.trim();
	if (trimmed.length === 0) {
		return true;
	}
	return /^(?:data:|blob:|#|mailto:|tel:|javascript:|about:|app:|capacitor:)/i.test(
		trimmed,
	);
}

function safeDecodeUriPath(rawPath: string): string {
	const withoutFragment = rawPath.split("#")[0] ?? rawPath;
	const withoutQuery = withoutFragment.split("?")[0] ?? withoutFragment;
	try {
		return decodeURIComponent(withoutQuery);
	} catch {
		return withoutQuery;
	}
}

/**
 * Resolves a local relative path against a Vault base directory.
 * Returns `null` if the path attempts to escape above Vault root.
 */
export function resolveVaultRelativePath(
	baseDir: string,
	rawRef: string,
): string | null {
	const decoded = safeDecodeUriPath(rawRef.trim()).replace(/\\/g, "/");
	if (!decoded) {
		return null;
	}

	const normBase = normalizeVaultPath(baseDir);
	const isVaultRootRelative = decoded.startsWith("/");
	const combined = isVaultRootRelative
		? decoded.replace(/^\/+/, "")
		: normBase
			? `${normBase}/${decoded}`
			: decoded;

	const segments = combined.split("/");
	const resolved: string[] = [];
	for (const seg of segments) {
		if (!seg || seg === ".") {
			continue;
		}
		if (seg === "..") {
			if (resolved.length === 0) {
				return null;
			}
			resolved.pop();
		} else {
			resolved.push(seg);
		}
	}

	return resolved.length > 0 ? resolved.join("/") : null;
}

export function escapeHtmlAttr(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}


function escapeInlineScript(code: string): string {
	return code.replace(/<\/script/gi, "<\\/script");
}

function escapeInlineStyle(css: string): string {
	return css.replace(/<\/style/gi, "<\\/style");
}

interface ParsedAttr {
	name: string;
	value: string;
	raw: string;
	start: number;
	end: number;
}

export function parseTagAttributes(attrText: string): ParsedAttr[] {
	const attrs: ParsedAttr[] = [];
	const attrRe =
		/([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
	let match: RegExpExecArray | null;
	while ((match = attrRe.exec(attrText)) !== null) {
		const value = match[2] ?? match[3] ?? match[4] ?? "";
		attrs.push({
			name: match[1].toLowerCase(),
			value,
			raw: match[0],
			start: match.index,
			end: match.index + match[0].length,
		});
	}
	return attrs;
}


interface InlineRunContext {
	options: AssetInlineOptions;
	maxBinaryBytes: number;
	watchedLocalAssets: Set<string>;
	blockedExternalResources: Set<string>;
	shellHashEntries: Map<string, string>;
	binaryFingerprints: Map<string, string>;
	diagnostics: DiagnosticItem[];
	passBinaryMemo: Map<string, string | null>;
}

async function inlineBinaryAsset(
	ctx: InlineRunContext,
	vaultPath: string,
	location: { filePath?: string; line: number },
): Promise<string | null> {
	if (ctx.passBinaryMemo.has(vaultPath)) {
		return ctx.passBinaryMemo.get(vaultPath) ?? null;
	}

	ctx.watchedLocalAssets.add(vaultPath);
	const raw = await ctx.options.reader.readBinary(vaultPath);
	if (raw === null) {
		ctx.binaryFingerprints.set(vaultPath, "missing");
		ctx.options.binaryCache?.delete(vaultPath);
		ctx.passBinaryMemo.set(vaultPath, null);
		return null;
	}

	const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
	const fingerprint = createHash("sha256").update(bytes).digest("hex");
	ctx.binaryFingerprints.set(vaultPath, fingerprint);
	if (bytes.byteLength > ctx.maxBinaryBytes) {
		ctx.options.binaryCache?.delete(vaultPath);
		const limitMb = Math.round((ctx.maxBinaryBytes / (1024 * 1024)) * 10) / 10;
		ctx.diagnostics.push({
			severity: "warning",
			source: "asset",
			message: t("Skipped inlining \"{path}\" because it exceeds the {size}MB asset cap.", "「{path}」は上限の {size} MB を超えているため、埋め込みを省略しました。", { path: vaultPath, size: limitMb }),
			line: location.line,
			from: 0,
			to: 0,
			filePath: location.filePath,
		});
		ctx.passBinaryMemo.set(vaultPath, null);
		return null;
	}

	const cached = ctx.options.binaryCache?.get(vaultPath);
	if (
		cached &&
		cached.size === bytes.byteLength &&
		cached.fingerprint === fingerprint
	) {
		ctx.passBinaryMemo.set(vaultPath, cached.dataUri);
		return cached.dataUri;
	}

	const mime = getMimeType(vaultPath);
	const dataUri = `data:${mime};base64,${bytesToBase64(bytes)}`;
	ctx.options.binaryCache?.set(vaultPath, {
		size: bytes.byteLength,
		fingerprint,
		dataUri,
	});
	ctx.passBinaryMemo.set(vaultPath, dataUri);
	return dataUri;
}

function* assetReferences(fragment: DocumentFragment) {
	for (const element of previewElements(fragment, "link[href], script[src], img[src]")) {
		if (element.namespaceURI !== "http://www.w3.org/1999/xhtml") continue;
		const tag = element.localName;
		const url = element.getAttribute(tag === "link" ? "href" : "src")?.trim();
		if (url && !isSpecialOrInlinedUrl(url)) yield { element, tag, url };
	}
}

export function collectDocumentAssets(doc: CollectedDocument): Set<string> {
	const assets = new Set<string>();
	const add = (url: string) => {
		if (isExternalUrl(url) || isSpecialOrInlinedUrl(url) || /^git::/i.test(url)) return;
		const resolved = resolveVaultRelativePath(doc.baseDir, url);
		if (resolved) assets.add(resolved);
	};
	const logo = doc.frontMatter.fields.logo;
	if (typeof logo === "string") add(logo);
	const { rawBlocks } = parseMarkdownBlocks(doc, doc.combinedMarkdown);
	for (const { innerHtml } of rawBlocks) {
		if (!/<(?:link|script|img)\b/i.test(innerHtml)) continue;
		for (const { url } of assetReferences(parsePreviewFragment(innerHtml).content)) add(url);
	}
	return assets;
}

async function transformHtmlAssets(
	html: string,
	baseDir: string,
	ctx: InlineRunContext,
	location: { filePath?: string; line: number },
): Promise<string> {
	if (!/<(?:link|script|img)\b/i.test(html)) return html;
	const template = parsePreviewFragment(html);
	let changed = false;
	const warn = (message: string) => ctx.diagnostics.push({
		severity: "warning", source: "asset", message, line: location.line,
		from: 0, to: 0, filePath: location.filePath,
	});

	for (const { element, tag, url } of assetReferences(template.content)) {
		const doc = element.ownerDocument;

		if (isExternalUrl(url)) {
			if (ctx.options.allowExternalResources) continue;
			ctx.blockedExternalResources.add(url);
			if (tag === "img") {
				warn(t("External image blocked by offline Live Preview CSP: \"{url}\". Enable \"Allow external HTTPS resources in Live Preview\" in pfpdfdian settings to load it.", "ライブプレビューのオフライン設定で外部画像「{url}」の読み込みをブロックしました。読み込むには pfpdfdian の設定で「ライブプレビューで外部への HTTPS 通信を許可」を有効にしてください。", { url }));
				continue;
			}
			warn(tag === "link"
				? t("External stylesheet/resource blocked by offline Live Preview CSP: \"{url}\". Enable \"Allow external HTTPS resources in Live Preview\" in pfpdfdian settings to load it.", "ライブプレビューのオフライン設定で外部スタイルシートまたはリソース「{url}」の読み込みをブロックしました。読み込むには pfpdfdian の設定で「ライブプレビューで外部への HTTPS 通信を許可」を有効にしてください。", { url })
				: t("External script blocked by offline Live Preview CSP: \"{url}\". Enable \"Allow external HTTPS resources in Live Preview\" in pfpdfdian settings to load it.", "ライブプレビューのオフライン設定で外部スクリプト「{url}」の読み込みをブロックしました。読み込むには pfpdfdian の設定で「ライブプレビューで外部への HTTPS 通信を許可」を有効にしてください。", { url }));
			element.replaceWith(doc.createComment(" pfpdf-blocked-external-" + tag + " "));
			changed = true;
			continue;
		}

		const resolved = resolveVaultRelativePath(baseDir, url);
		if (tag === "img") {
			if (resolved) {
				const dataUri = await inlineBinaryAsset(ctx, resolved, location);
				if (dataUri) {
					element.setAttribute("src", dataUri);
					changed = true;
				}
			}
			continue;
		}
		const isStyle = tag === "link";
		if (isStyle && !element.getAttribute("rel")?.toLowerCase().split(/\s+/).includes("stylesheet") &&
			!/\.css(?:[?#].*)?$/i.test(url)) continue;

		const kind = isStyle ? "style" : "script";
		changed = true;
		if (!resolved) {
			warn(isStyle
				? t("Local stylesheet path escapes Vault root and was skipped: \"{path}\".", "「{path}」は保管庫の外を指しているため、スタイルシートの読み込みを省略しました。", { path: url })
				: t("Local script path escapes Vault root and was skipped: \"{path}\".", "「{path}」は保管庫の外を指しているため、スクリプトの読み込みを省略しました。", { path: url }));
			element.replaceWith(doc.createComment(" pfpdf-invalid-local-" + kind + " "));
			continue;
		}

		ctx.watchedLocalAssets.add(resolved);
		const content = await ctx.options.reader.readText(resolved);
		if (content === null) {
			warn(isStyle
				? t("Local stylesheet not found in Vault: \"{path}\" (resolved to \"{resolved}\").", "保管庫にスタイルシート「{path}」が見つかりません。検索先は「{resolved}」です。", { path: url, resolved })
				: t("Local script not found in Vault: \"{path}\" (resolved to \"{resolved}\").", "保管庫にスクリプト「{path}」が見つかりません。検索先は「{resolved}」です。", { path: url, resolved }));
			element.replaceWith(doc.createComment(" pfpdf-missing-local-" + kind + " "));
			continue;
		}

		ctx.shellHashEntries.set(kind + ":" + resolved, fnv1aHash(content));
		if (isStyle) {
			const style = createHtmlElement(doc, "style");
			style.setAttribute("data-pfpdf-inlined-href", resolved);
			style.textContent = "\n" + escapeInlineStyle(content) + "\n";
			element.replaceWith(style);
		} else {
			element.removeAttribute("src");
			element.setAttribute("data-pfpdf-inlined-src", resolved);
			element.textContent = "\n" + escapeInlineScript(content) + "\n";
		}
	}
	return changed ? template.innerHTML : html;
}

function extractInnerBlockHtml(html: string): string {
	const match =
		/^\s*<div\s+class="pfpdf-block"\s+data-pfpdf-block-id=[^>]*>([\s\S]*)<\/div>\s*$/i.exec(
			html,
		);
	return match ? match[1] : html;
}

export async function inlinePreviewAssets(
	compiled: CompiledDocument,
	options: AssetInlineOptions,
): Promise<InlinedPreviewDocument> {
	const baseDir = normalizeVaultPath(options.baseDir);
	const ctx: InlineRunContext = {
		options,
		maxBinaryBytes: options.maxBinaryBytes ?? DEFAULT_MAX_BINARY_BYTES,
		watchedLocalAssets: new Set<string>(),
		blockedExternalResources: new Set<string>(),
		shellHashEntries: new Map<string, string>(),
		binaryFingerprints: new Map<string, string>(),
		diagnostics: [...compiled.diagnostics],
		passBinaryMemo: new Map<string, string | null>(),
	};

	const primaryFile = compiled.blocks[0]?.sourceFile;

	// Inline images (e.g., front matter logo) or assets in header & footer
	const headerHtml = await transformHtmlAssets(
		compiled.headerHtml,
		baseDir,
		ctx,
		{ filePath: primaryFile, line: 1 },
	);
	const footerHtml = await transformHtmlAssets(
		compiled.footerHtml,
		baseDir,
		ctx,
		{ filePath: primaryFile, line: 1 },
	);

	// Inline assets in each compiled block
	const blocks: CompiledBlock[] = [];
	let hasScripts = compiled.hasScripts;

	for (const block of compiled.blocks) {
		const blockDir = block.sourceFile
			? getParentFolder(block.sourceFile)
			: baseDir;
		const nextHtml = await transformHtmlAssets(block.html, blockDir, ctx, {
			filePath: block.sourceFile,
			line: block.startLine,
		});
		const changed = nextHtml !== block.html;
		const hasScriptOrStyle =
			block.hasScriptOrStyle || /<(?:script|style)\b/i.test(nextHtml);
		if (/<script\b/i.test(nextHtml)) {
			hasScripts = true;
		}
		blocks.push(
			changed
				? {
						...block,
						html: nextHtml,
						hash: fnv1aHash(extractInnerBlockHtml(nextHtml)),
						hasScriptOrStyle,
					}
				: block,
		);
	}

	const sortedAssetHashes = Array.from(ctx.shellHashEntries.entries())
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([k, v]) => `${k}=${v}`);

	const effectiveShellHash = fnv1aHash(
		[
			`base:${compiled.shellHash}`,
			`header:${fnv1aHash(headerHtml)}`,
			`footer:${fnv1aHash(footerHtml)}`,
			`ext:${options.allowExternalResources ? "1" : "0"}`,
			...sortedAssetHashes,
		].join("\u0000"),
	);

	return {
		...compiled,
		headerHtml,
		footerHtml,
		blocks,
		diagnostics: ctx.diagnostics,
		hasScripts,
		effectiveShellHash,
		binaryAssetHash: fnv1aHash(JSON.stringify(Array.from(ctx.binaryFingerprints.keys()).sort()
			.map(path => [path, ctx.binaryFingerprints.get(path)]))),
		watchedLocalAssets: Array.from(ctx.watchedLocalAssets),
		blockedExternalResources: Array.from(ctx.blockedExternalResources),
	};
}
