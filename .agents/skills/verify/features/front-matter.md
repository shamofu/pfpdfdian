# Edit front matter

A writer can change a note's title, reopen the editor, and discard a later draft without changing the saved note.

## Sub-features

- `title-save` persists the title and preserves the Markdown body.
- `title-reopen` shows the saved value through the other entry point.
- `title-cancel` discards a new value.

## How to get to it (user POV)

- Choose **Preview options → Edit front matter** in the preview.
- Choose **pfpdfdian: Edit pfpdf Front Matter** in the command palette.

## Driving it with Playwright

Preconditions: Run `node .agents/skills/verify/scripts/desktop.mjs preview`. Keep `Report/Sample.md` in file scope.

- **Save.** Open the preview action. Replace `E2E typesetting sample` with `Verified report` in **Title**. Check `edit-title.png`. Select **Save** and wait for the dialog to close. Verify the title on disk and on the Live cover. Compare the body with the note immediately before Save.
- **Reopen.** Run the palette command. Compare `reopen.png` and `saved-title.png`. The **Document Title** field shows `Verified report`.
- **Cancel.** Type `Discarded title` and choose **Cancel**. The complete file must match the bytes read after Save. Check the retained `Sample.md` for the saved title.

## Gotchas

- The earlier Live edit added a sentence to the note. Saving the title must preserve that sentence.
- Folder scope targets the first chapter. A file-scope result does not cover that behavior.
