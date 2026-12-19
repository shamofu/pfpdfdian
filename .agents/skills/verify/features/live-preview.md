# Open and edit a Live Preview

A writer can open a paginated note beside the editor and see a paragraph change while its scripts keep running.

## Sub-features

- `live-palette` opens the active note from the command palette.
- `live-ribbon` opens a fresh pane from the ribbon.
- `live-edit` updates a paragraph in place and saves it to the note.

## How to get to it (user POV)

- Open a Markdown note. Choose **pfpdfdian: Open pfpdf Live Preview** in the command palette.
- With the note active, select **Open pfpdf Live Preview** in the left ribbon.
- Type in the source pane while **Live** is selected.

## Driving it with Playwright

Preconditions: Use the [sample vault](README.md#shared-setup) with scripts enabled. Run `node .agents/skills/verify/scripts/desktop.mjs preview`.

- **Palette.** Compare `palette.png` with `live.png`. Require the selected **Live** button, bold `「重要」`, `script-executed`, and `isolated` inside `iframe.pfpdf-live-iframe`.
- **Ribbon.** Close the preview with Ctrl+W. Wait for the pane to disappear before clicking the ribbon icon. Compare `ribbon.png` with `counted.png`. Clicking **Count** must produce **Counted**.
- **Edit.** With **Counted** visible, append `Live edit confirmed.` to the Japanese paragraph and press Ctrl+S. Check `edited.png` and the saved `Sample.md`. The button must still say **Counted** and the script target must retain its nonempty `data-boot-id`.

## Gotchas

- The cover can fill the viewport. Scroll to the script target before judging the rendered body.
- An already open pane can hide a broken launch path. Check both entries independently.
- A front matter change can restart scripts. Compare the boot ID only across the plain text edit.
