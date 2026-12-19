---
name: verify
description: Verify pfpdfdian changes in Obsidian Desktop. Use for real UI checks of Live Preview, script controls, front matter, folder documents, or PDF builds and exports with the local pfpdf CLI.
---

# Verify pfpdfdian in Obsidian Desktop

Read the [feature map](features/README.md) and the affected entries. Run commands from the repository root. Each [desktop run](scripts/desktop.mjs) launches, checks, drives, and closes its own instance.

## Launch

Use Windows x64 or Linux x64 with Obsidian Desktop at or above [minAppVersion](../../../manifest.json). Follow the [development setup](../../../CONTRIBUTING.md#build-the-plugin) for Node.js and pnpm. On a fresh checkout, run `pnpm install --frozen-lockfile` to install the locked dependencies, including pfpdf and Playwright Core.

Stop any watch build you started. Run `pnpm build` once before verification. Keep `dist/` unchanged until all runs finish.

The [desktop runner](../../../scripts/e2e/run.mjs) uses the local Obsidian installation. For a custom installation, set `OBSIDIAN_EXECUTABLE` and `OBSIDIAN_ARCHIVE` to absolute paths. Set `OBSIDIAN_VERSION` to require an exact version. On Linux, supply the version for a separate archive without a version in its name.

If `.test-runtime/obsidian-floor/` already contains the extracted minimum version on Windows, select it in PowerShell.

```powershell
$env:OBSIDIAN_VERSION = (Get-Content -Raw manifest.json | ConvertFrom-Json).minAppVersion
$env:OBSIDIAN_EXECUTABLE = (Resolve-Path '.test-runtime/obsidian-floor/app/Obsidian.exe').Path
$env:OBSIDIAN_ARCHIVE = (Resolve-Path ".test-runtime/obsidian-floor/archive/obsidian-$env:OBSIDIAN_VERSION.asar").Path
```

Each run starts with an empty vault, profile, and browser cache. The runner connects to the loopback port announced by its own Obsidian process. It selects English and waits for `pfpdfdian:run-doctor` to register. Never attach to an existing vault or a fixed debugging port.

## Doctor

```sh
node .agents/skills/verify/scripts/desktop.mjs doctor
```

Every mode runs this read-only inspection before entering settings or creating notes. Use it alone to diagnose startup. Require the expected vault path, running app version, plugin version, seven commands, empty vault, and [clean defaults](../../../scripts/e2e/settings.mjs). The standalone run saves `ready.png` and exits. The plugin's **Run pfpdf --doctor** invokes an external CLI and is a separate operation.

## Drive

```sh
node .agents/skills/verify/scripts/desktop.mjs preview
node .agents/skills/verify/scripts/desktop.mjs pdf
```

- Use `preview` for the editor, scripts, front matter, and chapter scope. It runs the trusted [sample note](../../../tests/e2e/fixtures/Sample.md) in Live.
- Use `pdf` for the first-use notice, build, viewer, and export. It runs the installed pfpdf and Chromium with host permissions on that fixture. Set `PFPDF_BROWSER_PATH` for a nonstandard browser. The runner supplies a loopback proxy. It does not establish system-wide network isolation.
- On headless Linux, prefix a command with `xvfb-run -a --server-args='-screen 0 1600x1200x24'`.

For installation recovery, Japanese labels, or browser selection after restart, use the [full desktop suite](../../../CONTRIBUTING.md#run-obsidian-desktop-tests). It replaces files in `.test-runtime/results/`. Preserve needed results before running `pnpm test:e2e` and serialize full-suite runs. Distinguish stub CLI checks from the real offline build and export.

## Evidence

Use the unique directory printed after `Evidence:` under `.test-runtime/verify/`. Require exit code zero, the mapped checks in `report.json`, no page errors, and matching candidate, installed, and final hashes in `artifact-identity.json`. Confirm `runtime-version.json` matches the target.

Inspect the action and result screenshots and the saved note or PDFs. For new journeys, seed only fixtures through app APIs. Operate the actual controls and read back the side effects. Mock only at an existing external boundary. Check what a cancellation or dry run actually wrote or contacted before claiming an absence of effects.

Report the command, versions, entry points, observed results, and evidence path. Identify skipped paths and failures separately. Inspect `error.log`, `renderer.log`, and any `failure.png` on failure. Redact local paths and document contents before sharing.

## Cleanup

The runner closes its own Obsidian process and proxy in `finally` and removes only the run's `work/` directory. Confirm that directory is gone and the evidence still exists. If interrupted, match the process's `--user-data-dir` to this run's `work/profile` before closing it. Leave other instances, vaults, and evidence alone.
