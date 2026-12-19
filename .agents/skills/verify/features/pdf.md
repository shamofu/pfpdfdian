# Build and export a PDF

A writer can decline the first build, preview a temporary PDF, and save a permanent copy beside the note.

## Sub-features

- `cancel-build` declines the first-use notice without producing a PDF.
- `build-pdf` shows the temporary build in the PDF pane.
- `export-pdf` writes a readable PDF without changing the source.

## How to get to it (user POV)

- Choose **pfpdfdian: Build PDF with pfpdf (on-demand)** from the command palette.
- Select **Build PDF** in the preview toolbar.
- Choose **pfpdfdian: Export PDF to Vault / Output Directory** from the command palette.

## Driving it with Playwright

Preconditions: Run `node .agents/skills/verify/scripts/desktop.mjs pdf`. Use a local Chromium browser and the trusted sample in a fresh vault. Keep the default temporary output mode.

- **Cancel.** Run the build command and select **Cancel** in **Before your first PDF**. Check `build-command.png` and `notice.png`. Neither the temporary build directory nor `Report/Sample.pdf` should exist.
- **Build.** Click **Build PDF** in the toolbar and confirm the notice. Check `build.log`, `viewer.png`, and `build.pdf`. Require a visible first page and one temporary PDF. The vault copy must still be absent.
- **Export.** Run the export command. Compare `export-command.png`, `exported.png`, and `export.log`. Reopen the bytes of `Report/Sample.pdf` with PDF.js. Require `E2E typesetting sample` on the first page and `Before exporting` on the last. Check the retained `Sample.pdf` and unchanged Markdown.

## Gotchas

- The first command covers cancellation. The toolbar covers successful confirmation. Both paths matter.
- A successful notice alone cannot prove the output path or content. The two retained files are copies made before cleanup.
- A cancelled or failed renderer must fail the run. Keep its log. The full suite's stub viewer check cannot establish a real CLI build.
