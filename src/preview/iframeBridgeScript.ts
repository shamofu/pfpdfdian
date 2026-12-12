import { t } from "../i18n";
import type { PreviewZoom } from "../core/previewZoom";
import { livePaginationScript } from "./livePagination";
import { templateMeasurementScript } from "./templateMeasurement";

function safeJsonForInlineScript(value: unknown): string {
	return JSON.stringify(value)
		.replace(/</g, "\\u003c")
		.replace(/>/g, "\\u003e")
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
}

export function buildHeadBridgeScript(instanceId: string): string {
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

export function buildRuntimeBridgeScript(
	instanceId: string,
	waitForWindowLoad: boolean,
	zoom: PreviewZoom,
): string {
	const idLiteral = safeJsonForInlineScript(instanceId);
	const waitLiteral = waitForWindowLoad ? "true" : "false";
	return `(function(){
  var INSTANCE_ID = ${idLiteral};
  var WAIT_FOR_LOAD = ${waitLiteral};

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

  function setBlockMetadata(node, block) {
    node.setAttribute("data-pfpdf-block-id", String(block.id));
    node.setAttribute("data-source-file", String(block.sourceFile || ""));
    node.setAttribute("data-source-line", String(block.startLine));
    node.setAttribute("data-source-line-end", String(block.endLine));
  }

  function createBlockNode(block) {
    var tpl = document.createElement("template");
    tpl.innerHTML = block.html || "";
    var first = tpl.content.firstElementChild;
    if (first && first.hasAttribute("data-pfpdf-block-id")) return first;
    var div = document.createElement("div");
    div.className = "pfpdf-block";
    setBlockMetadata(div, block);
    div.appendChild(tpl.content);
    return div;
  }

  var blockSelector = "#pfpdf-blocks > [data-pfpdf-block-id]";

  function applyPatchOps(ops) {
    var container = document.getElementById("pfpdf-blocks");
    if (!container || !Array.isArray(ops)) return 0;
    var blocks = Array.from(document.querySelectorAll(blockSelector));
    var applied = 0;
    var needsLayout = false;
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i];
      if (!op) continue;
      if (op.type === "metadata") {
        var matched = blocks[op.index];
        if (matched) {
          setBlockMetadata(matched, op);
          applied++;
        }
        continue;
      }
      needsLayout = true;
      if (op.type === "replace" && op.block) {
        var existing = blocks[op.index];
        var nextNode = createBlockNode(op.block);
        if (existing) {
          if (existing.tagName === nextNode.tagName) {
            existing.className = nextNode.className;
            if (highlightTimer && cursor.el === existing) existing.classList.add("pfpdf-sync-active");
            setBlockMetadata(existing, op.block);
            existing.replaceChildren(...nextNode.childNodes);
          } else {
            existing.replaceWith(nextNode);
            blocks[op.index] = nextNode;
          }
          applied++;
        }
      } else if (op.type === "insert" && op.block) {
        var insertNode = createBlockNode(op.block);
        var refNode = blocks[op.index] || null;
        container.insertBefore(insertNode, refNode);
        blocks.splice(op.index, 0, insertNode);
        applied++;
      } else if (op.type === "remove") {
        var target = blocks[op.index];
        if (target && target.parentNode === container) {
          container.removeChild(target);
          blocks.splice(op.index, 1);
          applied++;
        }
      }
    }
    if (needsLayout) pageLayout.refresh();
    return applied;
  }

  var cursor = null;
  var highlightTimer = null;

${livePaginationScript}
${templateMeasurementScript}
  var pageLayout = createPageLayout(${safeJsonForInlineScript(zoom)}, ${safeJsonForInlineScript(t("Template content bounds are unavailable. Showing Fit width.", "テンプレートの本文の幅を取得できないため、用紙の幅に合わせて表示します。"))});

  function findBlockForLine(filePath, line) {
    var blocks = document.querySelectorAll(blockSelector);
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

  function clearCursor() {
    if (highlightTimer) {
      clearTimeout(highlightTimer);
      cursor.el.classList.remove("pfpdf-sync-active");
      highlightTimer = null;
    }
    cursor = null;
  }

  function scrollToLine(filePath, line, afterPatch) {
    var el = findBlockForLine(filePath, line);
    if (afterPatch && cursor.el === el) return;
    clearCursor();
    cursor = { filePath, line, el };
    if (!el) return;
    var fragment = el.getClientRects()[0];
    if (fragment) pageLayout.selectAt(fragment.left + 1, fragment.top + 1);
    if (typeof el.scrollIntoView === "function") {
      try {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch (_) {
        el.scrollIntoView();
      }
    }
    el.classList.add("pfpdf-sync-active");
    highlightTimer = setTimeout(function() {
      el.classList.remove("pfpdf-sync-active");
      highlightTimer = null;
    }, 1200);
  }

  function captureScrollState() {
    var scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
    var maxScroll = Math.max(1, (document.documentElement.scrollHeight || 0) - (window.innerHeight || 0));
    var scrollRatio = Math.max(0, Math.min(1, scrollTop / maxScroll));
    var blocks = document.querySelectorAll(blockSelector);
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
    var block = target.closest(blockSelector);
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
      if (msg.syncCursor === false) clearCursor();
      else if (count && cursor) scrollToLine(cursor.filePath, cursor.line, true);
      postToHost({
        type: "pfpdf:patch-applied",
        instanceId: INSTANCE_ID,
        opCount: count
      });
    } else if (msg.type === "pfpdf:zoom") {
      pageLayout.setZoom(msg.mode);
    } else if (msg.type === "pfpdf:jump-page") {
      clearCursor();
      pageLayout.jump(msg.page);
    } else if (msg.type === "pfpdf:scroll-to-line") {
      scrollToLine(msg.filePath, msg.line, false);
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
