import { t } from "../i18n";
import { randomBytes } from "node:crypto";
import type { PreviewZoom } from "../core/previewZoom";
import type { CompiledBlock } from "./compiledDocument";
import { parsePreviewFragment, previewElements } from "./htmlFragment";
import { buildHeadBridgeScript, buildRuntimeBridgeScript } from "./iframeBridgeScript";

export interface PreviewBridgeDocument {
	templateShell?: boolean;
	slides?: boolean;
	lang: string;
	dir: string;
	title: string;
	templateCss: string;
	headerHtml: string;
	blocks: CompiledBlock[];
	footerHtml: string;
}

export interface PreviewSrcdocOptions {
	zoom?: PreviewZoom;
	enableScripts: boolean;
	allowExternalResources: boolean;
	instanceId: string;
}

function buildPreviewCsp(allowExternalResources: boolean, bridgeNonce: string | undefined): string {
	const external = allowExternalResources ? " https:" : "";
	const scripts = bridgeNonce
		? `script-src 'nonce-${bridgeNonce}'; script-src-attr 'none'`
		: `script-src 'unsafe-inline'${external}`;
	return `default-src 'none'; ${scripts}; style-src 'unsafe-inline'${external}; img-src data: blob:${external}; font-src data:${external}; connect-src ${allowExternalResources ? "https:" : "'none'"};`;
}

function escapeHtmlAttr(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

function escapeHtmlText(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

function escapeStyleContent(css: string): string {
	return css.replace(/<\/style/gi, "<\\/style");
}

/**
 * Remove user `<script>` elements cleanly when script execution is disabled.
 * Raw code inside `<code>` / `<pre>` is already HTML-escaped (`&lt;script&gt;`)
 * and therefore unaffected.
 */
export function stripUserScripts(html: string): string {
	if (!/<script\b/i.test(html)) return html;
	const template = parsePreviewFragment(html);
	let changed = false;
	for (const script of previewElements(template.content, "script")) {
		script.replaceWith(script.ownerDocument.createComment(" pfpdf-script-disabled "));
		changed = true;
	}
	return changed ? template.innerHTML : html;
}

const HAS_BLOCK_WRAPPER_RE = /^\s*<[a-zA-Z][^>]*\bdata-pfpdf-block-id=/;

export function renderBlockElementHtml(
	block: CompiledBlock,
	enableScripts = true,
): string {
	const html = enableScripts ? block.html : stripUserScripts(block.html);
	if (HAS_BLOCK_WRAPPER_RE.test(html)) {
		return html;
	}
	return `<div class="pfpdf-block" data-pfpdf-block-id="${escapeHtmlAttr(block.id)}" data-source-file="${escapeHtmlAttr(block.sourceFile)}" data-source-line="${block.startLine}" data-source-line-end="${block.endLine}">${html}</div>`;
}

export function buildPreviewSrcdoc(
	doc: PreviewBridgeDocument,
	options: PreviewSrcdocOptions,
): string {
	const bridgeNonce = options.enableScripts ? undefined : randomBytes(16).toString("base64");
	const csp = buildPreviewCsp(options.allowExternalResources, bridgeNonce);
	const nonceAttribute = bridgeNonce ? ` nonce="${bridgeNonce}"` : "";
	const lang = escapeHtmlAttr(doc.lang || "ja");
	const dir = escapeHtmlAttr(doc.dir || "auto");
	const title = escapeHtmlText(doc.title || t("pfpdf Preview", "pfpdf プレビュー"));

	const headerHtml = options.enableScripts
		? doc.headerHtml
		: stripUserScripts(doc.headerHtml);
	const footerHtml = options.enableScripts
		? doc.footerHtml
		: stripUserScripts(doc.footerHtml);
	const blocksHtml = doc.blocks
		.map((block) => renderBlockElementHtml(block, options.enableScripts))
		.join("\n");
	const liveContent = '<div id="pfpdf-blocks" class="pfpdf-source-file"' + (doc.slides ? ' data-pfpdf-slide="content"' : "") + '>' + blocksHtml +
		'</div><footer id="pfpdf-footer">' + footerHtml + '</footer>';
	const bodyMarkup = doc.templateShell
		? headerHtml.replace("<!--pfpdfdian-live-content-->", () => liveContent)
		: '<header id="pfpdf-header">' + headerHtml + '</header>' + liveContent;

	const headBridge = buildHeadBridgeScript(options.instanceId);
	const runtimeBridge = buildRuntimeBridgeScript(
		options.instanceId,
		options.allowExternalResources,
		options.zoom ?? "fit-width",
	);

	return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(csp)}">
  <title>${title}</title>
  <style data-pfpdf-role="template">
${escapeStyleContent(doc.templateCss)}
  </style>
  <script data-pfpdf-bridge="head"${nonceAttribute}>
${headBridge}
  </script>
</head>
<body>
  <div class="pfpdf-preview-viewport">
    <div id="pfpdf-paper-measure" aria-hidden="true"></div>
    <div id="pfpdf-spread"><div id="pfpdf-page-layer">
    <div id="pfpdf-papers" aria-hidden="true"></div>
    <div id="pfpdf-document-root"${doc.slides ? ' data-pfpdf-slides=""' : ""}>
      <div id="pfpdf-cover-reserve" hidden></div>
      ${bodyMarkup}
      <div id="pfpdf-flow-end" aria-hidden="true"></div>
    </div>
    </div></div>
  </div>
  <script data-pfpdf-bridge="runtime"${nonceAttribute}>
${runtimeBridge}
  </script>
</body>
</html>`;
}
