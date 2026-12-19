# pfpdfdian verification map

Choose the entries affected by the change. One run of each required mode covers all its rows. Follow [Launch and Doctor](../SKILL.md#launch) before interpreting a result.

| User journey | Mode | Required checks in `report.json` |
| --- | --- | --- |
| [Open and edit a Live Preview](live-preview.md) | `preview` | `live-palette`, `live-ribbon`, `live-edit` |
| [Control document scripts](scripts.md) | `preview` | `live-ribbon`, `script-toggle` |
| [Edit front matter](front-matter.md) | `preview` | `front-matter` |
| [Combine and release chapters](folder-document.md) | `preview` | `folder-scope` |
| [Build and export a PDF](pdf.md) | `pdf` | `cancel-build`, `build-pdf`, `export-pdf` |

## Shared setup

Both modes check `doctor` and `settings`, enter the local pfpdf command through **Settings → pfpdfdian**, and verify the saved value. They create `Report/Sample.md` from the [fixture](../../../../tests/e2e/fixtures/Sample.md) and a second chapter, `Report/Z.md`. The active note is `Sample.md`.

The [driver](../scripts/desktop.mjs) opens the command palette from the ribbon and filters on `pfpdfdian:` plus the English command name. The keyboard shortcut can go to the Live iframe after a click inside it.

## Proof

Use the screenshots and file checks in each entry, plus `runtime-health-and-artifact-identity`. A palette action does not establish that a ribbon button works. Report a missing fixture or unreachable control against that path. Keep a failed run's evidence when repeating it.

Keep each feature file indexed once. Use stable sub-feature IDs, user entry points, driver actions with observable results, and gotchas.
