---
name: pdf-build-cancellation
description: Check pfpdfdian PDF builds and exports for launches after Cancel or pfpdf loss. Use when changing the preview button, installation checks, async PDF preparation, retries, or process launch.
---

# PDF build cancellation

Once the initiating pane accepts Cancel or the plugin detects a lost installation, that pending request must never launch pfpdf. Cancel must submit no request. A stale launch can overwrite an existing PDF.

## Run the check

From the repository root, use Node.js 24 and pnpm 12.23.0. On a fresh checkout run `pnpm install --frozen-lockfile`. Follow [Check PDF cancellation](../../../CONTRIBUTING.md#check-pdf-cancellation) to set `TLA2TOOLS` to the TLA+ Tools 1.7.4 JAR and choose Java 25. The runner checks the JAR's SHA-256 before executing TLC.

```sh
pnpm run check:pdf-cancellation
```

Read **every TLC result** with pstack `/statechart`. It reruns TLC independently. Use the same [model](../../../formal/PdfBuildCancellation.tla) and [configuration](../../../formal/PdfBuildCancellation.cfg) before editing either file. Choose a fresh output directory outside the checkout. Above 500 states a successful run produces a report without a chart.

Require exit zero, a nonempty exhausted graph, coverage of the configured rules and interruption paths, and a complete [Vitest run](../../../tests/pdf/pdfBuildCancellation.test.ts) with no skipped cases. A missing tool, timeout, partial run or chart without a verdict leaves the check incomplete. CI runs the [checker](../../../scripts/check-pdf-cancellation.mjs) directly and requires the unit, quality and desktop jobs before release.

For toolbar or command changes, also run `pnpm build` then `pnpm test:e2e` using the [desktop setup](../../../CONTRIBUTING.md#run-obsidian-desktop-tests). Inspect `pending-pdf-cancellation` and `pfpdf-required` in `.test-runtime/results/report.json`. The [pending check](../../../scripts/e2e/build-log.mjs) holds a real vault read, presses the button and checks the request list, starts and existing PDF bytes. The [installation check](../../../scripts/e2e/pfpdf-required.mjs) exercises removal and recovery.

## Match the model to the code

| Model action | Implementation boundary |
| --- | --- |
| `Init`, `RequestAgain` | `registerPluginCommands` in `src/pluginCommands.ts` dispatches through `PreviewManager.findDocumentView` in `src/previewManager.ts` or exports directly. A pane owns a fresh pending request until cancellation, completion or launch. |
| `PressCancel` | `PreviewControls.setBuilding` in `src/view/previewControls.ts` displays Cancel. In `src/view/PfpdfPreviewView.ts`, `triggerManualPdfBuild` aborts that pane's request and returns. Its `finally` can only clear its own request. |
| `LoseInstallation`, `RecoverSamePath` | `PfpdfAvailability.invalidate` and `check` in `src/pfpdfAvailability.ts` discard stale lookups and replace the installation object. The callback in `src/main.ts` calls `PdfBuildController.suspend` and `PreviewManager.notifySettingsChanged`. `showSetup` aborts the pane request. Recovery at the same path gets a new identity. |
| `CheckInstallation`, `SaveEditors`, `ReadSources`, `StageInput`, `ReadTemplate` | In `src/pdfBuildController.ts`, follow `buildPdfOnDemand` through `check`, `flushUnsavedMarkdownFiles`, `readBuildSources`, `preparePfpdfBuildInput` and `readBuildTemplate`. Check the signal and the retained installation across waits. Staged input still needs cleanup. |
| `ResolveLauncher`, `PrepareOutputAndStart` | In `src/pdf/pfpdfRunner.ts`, `PfpdfRunner.build` captures the launch generation before resolving the CLI and creating the output directory. `cancel` advances it even without a child. The final signal check, generation check in `run`, `spawn` and `onStart` have no intervening await. |

TLC explores one stable pane or a direct export with no pane. It allows one original request, one explicit retry while old work may still be pending, one Cancel per pane request, and one loss and same-path recovery. The first-use notice is already accepted. Other work succeeds. Build and export share launch guards. The tests distinguish their routing and arguments.

The model starts at submission and ends each request at launch or rejection. It excludes multiple panes, delayed OS notifications, diagnostics, child termination and PDF contents. Tests also cover concurrent repair commands, diagnostics and a running child. A passing model alone cannot establish that TypeScript follows it.

## Investigate a failure

1. Read the shortest failing sequence in the report. `NoStartAfterLoss` and `NoStartAfterCancel` track what happened to each request independently of the guards. `CancelIsNotBuild` catches an extra submission even if it never starts. `OwnsPendingRequest` protects a retry from an older completion. `OnlyInterruptedRequestsDrop` rejects silently dropping a valid request.
2. Reproduce that order with the test's `pauseAt` gate. For example, pause an export at the source read, press Cancel, resume the read and await all work. Expect one export request, no additional build and zero calls to `spawn`. For loss, restore the same directory before resuming and verify only a fresh request starts.
3. If the implementation fails, keep a regression test and report the sequence and observed counts. When TLC passes, compare the guards at the failing wait. A missing code guard is an implementation bug. A missing interleaving needs a model change. If a TLC trace is impossible in the code, identify the exact guard or synchronous section and correct the model. Preserve the invariant unless the intended contract changes.

## Check for drift

The source baseline is commit `694648b56835a3b2fef3e65099eae1196fac30b0a5824c5f0ba22469d1bf4178`. That commit alone reproduces the toolbar defect. The checked implementation includes these replacement Git blobs, in command order.

```sh
git hash-object src/view/PfpdfPreviewView.ts src/pdfBuildController.ts src/pdf/pfpdfRunner.ts
```

```text
7eee8c61f43fa92e564e4c3221ee38a8340de48c0dad5620084330d2a1fdda0c
1acc23332ac7c5d6a22412b3f68b5f0c6ef4d2586bd160c8f149586064a654f8
4d6a74d870939c5a8c445845f01679e0bb50091488dde9e5dd04267641d68760
```

Compare the other mapped files against the baseline with `git diff 694648b -- src/pfpdfAvailability.ts src/main.ts src/previewManager.ts src/pluginCommands.ts src/view/previewControls.ts`. On drift, inspect each changed await, ownership transfer and launch guard. Update the model and matching test together. In an isolated copy, break each affected guard in code and model separately, confirm the corresponding failures, restore both and rerun. Replace this record with a single sync commit only after checking the exact committed sources against the model and tests.
