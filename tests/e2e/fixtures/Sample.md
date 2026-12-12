---
title: "E2E typesetting sample"
template: default
---

# pfpdfdian E2E sample

これは**「重要」**な日本語テキストです。

`**「コード」** $x$ \cite{literal}`

<div id="e2e-script-target">pending</div>
<div id="e2e-sandbox-check">pending</div>

<button id="e2e-counter" type="button" onclick="this.textContent = 'Counted'">Count</button>

<script>
const target = document.getElementById("e2e-script-target");
if (target) {
  target.dataset.bootId = String(Date.now()) + "-" + Math.random().toString(36).slice(2);
  target.textContent = "script-executed";
}
const sandboxEl = document.getElementById("e2e-sandbox-check");
let parentBlocked = false;
try {
  void window.parent.app;
} catch {
  parentBlocked = true;
}
if (sandboxEl) {
  sandboxEl.textContent = typeof window.app === "undefined" && parentBlocked ? "isolated" : "leaked";
}
console.log("pfpdfdian-e2e-console-ok");
</script>

___

## Body text

Place the source and preview side by side to check heading spacing and paragraph flow.

| Element | Check |
| --- | --- |
| Heading | Space above and below |
| Body text | Line and letter spacing |

___

## Figures

Place each figure near the paragraph that first refers to it.

___

## Tables

| Paper | Width | Height |
| --- | ---: | ---: |
| A4 | 210 mm | 297 mm |
| A5 | 148 mm | 210 mm |

___

## Footnotes and references

Check each citation against the bibliography.

___

## Before exporting

Zoom out to check the page order, then build the PDF.
