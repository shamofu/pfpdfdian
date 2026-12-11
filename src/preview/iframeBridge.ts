import { t } from "../i18n";
import { randomBytes } from "node:crypto";
import type { ConsoleLogLevel } from "../core/types";
import type { PreviewPageState, PreviewZoom } from "../core/previewZoom";
import { livePaginationScript } from "./livePagination";
import { templateMeasurementScript } from "./templateMeasurement";

export interface PreviewBridgeBlock {
	id: string;
	sourceFile: string;
	startLine: number;
	endLine: number;
	html: string;
	hash: string;
	hasScriptOrStyle: boolean;
}

export interface PreviewBridgeDocument {
	templateShell?: boolean;
	slides?: boolean;
	lang: string;
	dir: string;
	title: string;
	templateCss: string;
	headerHtml: string;
	blocks: PreviewBridgeBlock[];
	footerHtml: string;
}

export interface BridgeBlockPatchOp {
	type: "replace" | "insert" | "remove";
	index: number;
	block?: PreviewBridgeBlock;
}

export type HostToIframeMessage =
	| { type: "pfpdf:zoom"; instanceId: string; mode: PreviewZoom }
	| { type: "pfpdf:jump-page"; instanceId: string; page: number }
	| {
			type: "pfpdf:patch";
			instanceId: string;
			ops: BridgeBlockPatchOp[];
	  }
	| {
			type: "pfpdf:scroll-to-line";
			instanceId: string;
			filePath?: string;
			line: number;
	  }
	| {
			type: "pfpdf:restore-scroll";
			instanceId: string;
			scrollTop?: number;
			scrollRatio?: number;
			sourceFile?: string;
			sourceLine?: number;
	  }
	| {
			type: "pfpdf:query-scroll";
			instanceId: string;
	  };

export type IframeToHostMessage =
	| ({ type: "pfpdf:page-state"; instanceId: string } & PreviewPageState)
	| {
			type: "pfpdf:ready";
			instanceId: string;
	  }
	| {
			type: "pfpdf:console";
			instanceId: string;
			level: ConsoleLogLevel;
			message: string;
			timestamp: number;
	  }
	| {
			type: "pfpdf:error";
			instanceId: string;
			message: string;
			stack?: string;
			line?: number;
			column?: number;
			timestamp: number;
	  }
	| {
			type: "pfpdf:inverse-sync";
			instanceId: string;
			filePath: string;
			line: number;
	  }
	| {
			type: "pfpdf:scroll-state";
			instanceId: string;
			scrollTop: number;
			scrollRatio: number;
			sourceFile?: string;
			sourceLine?: number;
	  }
	| {
			type: "pfpdf:patch-applied";
			instanceId: string;
			opCount: number;
	  };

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

function safeJsonForInlineScript(value: unknown): string {
	return JSON.stringify(value)
		.replace(/</g, "\\u003c")
		.replace(/>/g, "\\u003e")
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
}

/**
 * Remove user `<script>` elements cleanly when script execution is disabled.
 * Raw code inside `<code>` / `<pre>` is already HTML-escaped (`&lt;script&gt;`)
 * and therefore unaffected.
 */
export function stripUserScripts(html: string): string {
	return html
		.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "<!-- pfpdf-script-disabled -->")
		.replace(/<script\b[^>]*\/?>/gi, "<!-- pfpdf-script-disabled -->");
}

const HAS_BLOCK_WRAPPER_RE = /^\s*<[a-zA-Z][^>]*\bdata-pfpdf-block-id=/;

export function renderBlockElementHtml(
	block: PreviewBridgeBlock,
	enableScripts = true,
): string {
	const html = enableScripts ? block.html : stripUserScripts(block.html);
	if (HAS_BLOCK_WRAPPER_RE.test(html)) {
		return html;
	}
	return `<div class="pfpdf-block" data-pfpdf-block-id="${escapeHtmlAttr(block.id)}" data-source-file="${escapeHtmlAttr(block.sourceFile)}" data-source-line="${block.startLine}" data-source-line-end="${block.endLine}">${html}</div>`;
}

function buildHeadBridgeScript(instanceId: string): string {
	const idLiteral = safeJsonForInlineScript(instanceId);
	return `(function(){
  var INSTANCE_ID = ${idLiteral};
  function postToHost(payload) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(payload, "*");
      }
    } catch (_) {}
  }
  function formatArg(arg) {
    if (typeof arg === "string") return arg;
    if (arg instanceof Error) return arg.stack || arg.message || String(arg);
    if (arg === undefined) return "undefined";
    if (arg === null) return "null";
    try { return JSON.stringify(arg); } catch (_) { return String(arg); }
  }
  var levels = ["log", "info", "warn", "error"];
  for (var i = 0; i < levels.length; i++) {
    (function(level){
      var orig = console[level];
      console[level] = function() {
        var parts = [];
        for (var j = 0; j < arguments.length; j++) {
          parts.push(formatArg(arguments[j]));
        }
        postToHost({
          type: "pfpdf:console",
          instanceId: INSTANCE_ID,
          level: level,
          message: parts.join(" "),
          timestamp: Date.now()
        });
        if (typeof orig === "function") {
          try { orig.apply(console, arguments); } catch (_) {}
        }
      };
    })(levels[i]);
  }
  window.addEventListener("error", function(ev) {
    var err = ev && ev.error;
    postToHost({
      type: "pfpdf:error",
      instanceId: INSTANCE_ID,
      message: (ev && ev.message) || (err && err.message) || ${safeJsonForInlineScript(t("Script error", "スクリプトエラー"))},
      stack: err && err.stack ? String(err.stack) : undefined,
      line: typeof (ev && ev.lineno) === "number" ? ev.lineno : undefined,
      column: typeof (ev && ev.colno) === "number" ? ev.colno : undefined,
      timestamp: Date.now()
    });
  });
  window.addEventListener("unhandledrejection", function(ev) {
    var reason = ev && ev.reason;
    postToHost({
      type: "pfpdf:error",
      instanceId: INSTANCE_ID,
      message: reason instanceof Error ? reason.message : formatArg(reason),
      stack: reason instanceof Error && reason.stack ? String(reason.stack) : undefined,
      timestamp: Date.now()
    });
  });
  window.__pfpdfBridgePost = postToHost;
})();`;
}

function buildRuntimeBridgeScript(
	instanceId: string,
	waitForWindowLoad: boolean,
	enableScripts: boolean,
	zoom: PreviewZoom,
): string {
	const idLiteral = safeJsonForInlineScript(instanceId);
	const waitLiteral = waitForWindowLoad ? "true" : "false";
	const scriptsLiteral = enableScripts ? "true" : "false";
	return `(function(){
  var INSTANCE_ID = ${idLiteral};
  var WAIT_FOR_LOAD = ${waitLiteral};
  var ENABLE_SCRIPTS = ${scriptsLiteral};
  var HAS_WRAPPER_RE = /^\\s*<[a-zA-Z][^>]*\\bdata-pfpdf-block-id=/;

  function postToHost(payload) {
    if (typeof window.__pfpdfBridgePost === "function") {
      window.__pfpdfBridgePost(payload);
      return;
    }
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(payload, "*");
      }
    } catch (_) {}
  }

  function sanitizeScripts(html) {
    if (ENABLE_SCRIPTS) return html;
    return html
      .replace(/<script\\b[^>]*>[\\s\\S]*?<\\/script\\s*>/gi, "<!-- pfpdf-script-disabled -->")
      .replace(/<script\\b[^>]*\\/?>/gi, "<!-- pfpdf-script-disabled -->");
  }

  function createBlockNode(block) {
    var html = sanitizeScripts(block.html || "");
    if (HAS_WRAPPER_RE.test(html)) {
      var tpl = document.createElement("template");
      tpl.innerHTML = html.trim();
      var first = tpl.content.firstElementChild;
      if (first) return first;
    }
    var div = document.createElement("div");
    div.className = "pfpdf-block";
    div.setAttribute("data-pfpdf-block-id", String(block.id));
    div.setAttribute("data-source-file", String(block.sourceFile || ""));
    div.setAttribute("data-source-line", String(block.startLine));
    div.setAttribute("data-source-line-end", String(block.endLine));
    div.innerHTML = html;
    return div;
  }

  function applyPatchOps(ops) {
    var container = document.getElementById("pfpdf-blocks");
    if (!container || !Array.isArray(ops)) return 0;
    var applied = 0;
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i];
      if (!op) continue;
      if (op.type === "replace" && op.block) {
        var existing = container.children[op.index];
        if (!existing && op.block.id) {
          existing = container.querySelector('[data-pfpdf-block-id="' + String(op.block.id).replace(/"/g, '\\"') + '"]');
        }
        var nextNode = createBlockNode(op.block);
        if (existing) {
          if (existing.tagName === nextNode.tagName) {
            existing.className = nextNode.className;
            existing.setAttribute("data-pfpdf-block-id", nextNode.getAttribute("data-pfpdf-block-id") || String(op.block.id));
            existing.setAttribute("data-source-file", nextNode.getAttribute("data-source-file") || String(op.block.sourceFile || ""));
            existing.setAttribute("data-source-line", nextNode.getAttribute("data-source-line") || String(op.block.startLine));
            existing.setAttribute("data-source-line-end", nextNode.getAttribute("data-source-line-end") || String(op.block.endLine));
            existing.innerHTML = nextNode.innerHTML;
          } else {
            existing.replaceWith(nextNode);
          }
          applied++;
        }
      } else if (op.type === "insert" && op.block) {
        var insertNode = createBlockNode(op.block);
        var refNode = container.children[op.index] || null;
        container.insertBefore(insertNode, refNode);
        applied++;
      } else if (op.type === "remove") {
        var target = container.children[op.index];
        if (target && target.parentNode === container) {
          container.removeChild(target);
          applied++;
        }
      }
    }
    return applied;
  }

  var activeHighlightEl = null;
  var highlightTimer = null;

${livePaginationScript}
${templateMeasurementScript}
  var pageLayout = createPageLayout(${safeJsonForInlineScript(zoom)}, ${safeJsonForInlineScript(t("Template content bounds are unavailable. Showing Fit width.", "テンプレートの本文の幅を取得できないため、用紙の幅に合わせて表示します。"))});

  function findBlockForLine(filePath, line) {
    var blocks = document.querySelectorAll("#pfpdf-blocks [data-source-line]");
    var best = null;
    var bestDistance = Infinity;
    for (var i = 0; i < blocks.length; i++) {
      var el = blocks[i];
      var elFile = el.getAttribute("data-source-file") || "";
      if (filePath && elFile && elFile !== filePath) continue;
      var start = parseInt(el.getAttribute("data-source-line") || "0", 10);
      var end = parseInt(el.getAttribute("data-source-line-end") || String(start), 10);
      if (line >= start && line <= end) {
        return el;
      }
      var dist = line < start ? start - line : line - end;
      if (dist < bestDistance) {
        bestDistance = dist;
        best = el;
      }
    }
    return best;
  }

  function scrollToLine(filePath, line, highlight) {
    var el = findBlockForLine(filePath, line);
    if (!el) return;
    var fragment = el.getClientRects()[0];
    if (fragment) pageLayout.selectAt(fragment.left + 1, fragment.top + 1);
    if (typeof el.scrollIntoView === "function") {
      try {
        el.scrollIntoView({ behavior: highlight ? "smooth" : "auto", block: "center" });
      } catch (_) {
        el.scrollIntoView();
      }
    }
    if (highlight) {
      if (activeHighlightEl) activeHighlightEl.classList.remove("pfpdf-sync-active");
      el.classList.add("pfpdf-sync-active");
      activeHighlightEl = el;
      if (highlightTimer) clearTimeout(highlightTimer);
      highlightTimer = setTimeout(function() {
        if (activeHighlightEl) {
          activeHighlightEl.classList.remove("pfpdf-sync-active");
          activeHighlightEl = null;
        }
      }, 1200);
    }
  }

  function captureScrollState() {
    var scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
    var maxScroll = Math.max(1, (document.documentElement.scrollHeight || 0) - (window.innerHeight || 0));
    var scrollRatio = Math.max(0, Math.min(1, scrollTop / maxScroll));
    var blocks = document.querySelectorAll("#pfpdf-blocks [data-source-line]");
    var topBlock = null;
    var paper = pageLayout.currentRect();
    for (var i = 0; i < blocks.length; i++) {
      var visible = Array.from(blocks[i].getClientRects()).some(function(rect) {
        return rect.bottom > 0 && rect.top < window.innerHeight && (!paper ||
          (rect.bottom > paper.top && rect.top < paper.bottom && rect.right > paper.left && rect.left < paper.right));
      });
      if (visible) {
        topBlock = blocks[i];
        break;
      }
    }
    return {
      type: "pfpdf:scroll-state",
      instanceId: INSTANCE_ID,
      scrollTop: scrollTop,
      scrollRatio: scrollRatio,
      sourceFile: topBlock ? (topBlock.getAttribute("data-source-file") || undefined) : undefined,
      sourceLine: topBlock ? parseInt(topBlock.getAttribute("data-source-line") || "1", 10) : undefined
    };
  }

  function restoreScroll(msg) {
    if (typeof msg.sourceLine === "number" && msg.sourceLine > 0) {
      var el = findBlockForLine(msg.sourceFile, msg.sourceLine);
      if (el && typeof el.scrollIntoView === "function") {
        try {
          el.scrollIntoView({ behavior: "auto", block: "start" });
          return;
        } catch (_) {}
      }
    }
    if (typeof msg.scrollTop === "number" && isFinite(msg.scrollTop)) {
      window.scrollTo(0, msg.scrollTop);
      return;
    }
    if (typeof msg.scrollRatio === "number" && isFinite(msg.scrollRatio)) {
      var maxScroll = Math.max(0, (document.documentElement.scrollHeight || 0) - (window.innerHeight || 0));
      window.scrollTo(0, Math.round(msg.scrollRatio * maxScroll));
    }
  }

  function emitInverseSyncFromTarget(target) {
    if (!target || typeof target.closest !== "function") return;
    var block = target.closest("[data-source-line]");
    if (!block) return;
    var filePath = block.getAttribute("data-source-file") || "";
    var line = parseInt(block.getAttribute("data-source-line") || "1", 10);
    if (!isNaN(line) && line > 0) {
      postToHost({
        type: "pfpdf:inverse-sync",
        instanceId: INSTANCE_ID,
        filePath: filePath,
        line: line
      });
    }
  }

  document.addEventListener("dblclick", function(ev) {
    pageLayout.selectAt(ev.clientX, ev.clientY);
    emitInverseSyncFromTarget(ev.target);
  });

  document.addEventListener("click", function(ev) {
    if (ev.ctrlKey || ev.metaKey) {
      pageLayout.selectAt(ev.clientX, ev.clientY);
      ev.preventDefault();
      emitInverseSyncFromTarget(ev.target);
    }
  });

  var scrollReportTimer = null;
  window.addEventListener("scroll", function() {
    if (scrollReportTimer) clearTimeout(scrollReportTimer);
    scrollReportTimer = setTimeout(function() {
      pageLayout.onScroll();
      postToHost(captureScrollState());
    }, 120);
  }, { passive: true });

  window.addEventListener("message", function(ev) {
    var msg = ev && ev.data;
    if (!msg || typeof msg !== "object" || msg.instanceId !== INSTANCE_ID) return;
    if (msg.type === "pfpdf:patch") {
      var count = applyPatchOps(msg.ops);
      pageLayout.refresh();
      postToHost({
        type: "pfpdf:patch-applied",
        instanceId: INSTANCE_ID,
        opCount: count
      });
    } else if (msg.type === "pfpdf:zoom") {
      pageLayout.setZoom(msg.mode);
    } else if (msg.type === "pfpdf:jump-page") {
      pageLayout.jump(msg.page);
    } else if (msg.type === "pfpdf:scroll-to-line") {
      scrollToLine(msg.filePath, msg.line, true);
    } else if (msg.type === "pfpdf:restore-scroll") {
      restoreScroll(msg);
    } else if (msg.type === "pfpdf:query-scroll") {
      postToHost(captureScrollState());
    }
  });

  var readySent = false;
  function sendReady() {
    if (readySent) return;
    readySent = true;
    postToHost({ type: "pfpdf:ready", instanceId: INSTANCE_ID });
  }

  if (WAIT_FOR_LOAD) {
    if (document.readyState === "complete") {
      sendReady();
    } else {
      window.addEventListener("load", sendReady, { once: true });
    }
  } else {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", sendReady, { once: true });
    } else {
      sendReady();
    }
  }
})();`;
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
		options.enableScripts,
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
