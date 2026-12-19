# Combine and release chapters

A writer can merge sibling notes into one document and recover the original note's template on release.

## Sub-features

- `folder-create` combines direct Markdown children in filename order.
- `folder-template` keeps the file preset separate from the folder choice.
- `folder-release` restores file scope.

## How to get to it (user POV)

- Open a chapter below the vault root. Use **Template** and **Create folder document** in the preview header.
- In the combined preview, choose **Release folder document** in the same header.

## Driving it with Playwright

Preconditions: Run `node .agents/skills/verify/scripts/desktop.mjs preview`. Require both [seed chapters](README.md#shared-setup).

- **File.** Select `book` in the **Template** combobox for `Report/Sample.md`. Check `file.png`.
- **Combine.** Click **Create folder document**. Check `folder.png` for **Folder · Report** and **Auto**. Require `pfpdfdian E2E sample` before `Final chapter token` in the rendered body. Read `folderScopes.Report` as `folder` in the saved settings.
- **Release.** Click **Release folder document**. Wait for the second chapter to disappear and the sample to render again. Check `released.png`, the restored `book` choice, and the saved scope `file`.

## Gotchas

- The root of the vault always uses file scope. A single chapter cannot prove concatenation.
- The header can update before the frame. Wait for the chapter text before checking order.
- For reopening a saved folder or exporting with the preview closed, use the full suite's `persistent-folder-document` check.
