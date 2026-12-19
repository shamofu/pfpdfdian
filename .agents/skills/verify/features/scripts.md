# Control document scripts

A writer can disable a note's scripts and click handlers, then restore execution without reopening the note.

## Sub-features

- `scripts-off` stops inline code and the button handler.
- `scripts-on` restores execution through the command palette.
- `scripts-settings` applies the saved preference to the open preview.

## How to get to it (user POV)

- Open **Preview options → Run scripts**.
- Choose **pfpdfdian: Toggle Live Preview Script Execution** in the command palette.
- Open **Settings → pfpdfdian → Enable `<script>` execution in Live Preview**.

## Driving it with Playwright

Preconditions: Run `node .agents/skills/verify/scripts/desktop.mjs preview`. The ribbon check must first show a working **Count** button.

- **Disable.** Clear **Run scripts** and click **Count**. Inspect `uncheck.png` and `scripts-off.png`. The label stays **Count** and `#e2e-script-target` reads `pending` without a boot ID.
- **Restore.** Run the toggle command. Compare `toggle.png` with `scripts-on.png`. Require `script-executed` and `isolated`.
- **Settings.** Switch execution off and on in the plugin settings. Compare `setting-false.png` and `setting-true.png`. At each transition check the open frame and the saved `enableScriptsInLivePreview` value in the test plugin's `data.json`.

## Gotchas

- The source contains both status strings. Check the target inside the frame.
- A blocked inline handler can produce a Content Security Policy message in `renderer.log`. Verify **Count** works before disabling scripts and stays inert afterward. Check `pageErrors` separately.
- **Re-run scripts** reloads the current policy. It does not enable disabled scripts.
- Live settings do not restrict the external PDF renderer.
