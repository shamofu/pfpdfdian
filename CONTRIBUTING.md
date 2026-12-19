# Contributing to pfpdfdian

## Report a problem

Open a [GitHub issue](https://github.com/shamofu/pfpdfdian/issues). Include your operating system, Obsidian Desktop version, plugin version, and the steps that reproduce the problem. Describe what you expected and what happened.

Include the details that apply to your report.

- For **pfpdf is required**, include the error from **Settings → pfpdfdian → Run pfpdf --doctor**. State how you installed the package and whether you use `pfpdf`, a launcher path, or Node.js with a JavaScript entry point.
- For a Live Preview issue, include a minimal note, the selected template, and the file or folder scope. Mention whether scripts and external HTTPS resources are enabled.
- For a build or export issue, include the pfpdf version, the browser you selected, and the relevant lines from **Preview options → Build Log**.

Remove private text, credentials, repository URLs, and personal paths from logs and examples before sharing them.

## Build the plugin

Use Node.js 24 and pnpm 12.23.0 to match the development environment. Run these commands in the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build
```

The distribution in `dist/` contains `main.js`, `manifest.json`, and `styles.css`. For the installation directory, see [Install and open a preview](./README.md#install-and-open-a-preview). Run `pnpm dev` to rebuild after source changes.

The development dependency `@pfnet-research/pfpdf` supplies the CLI and templates for tests. The plugin bundle excludes the CLI. For manual tests, set **pfpdf command** to the absolute path of `node_modules/.bin/pfpdf.cmd` on Windows or `node_modules/.bin/pfpdf` on Linux. You can also use `node` followed by the absolute path of `node_modules/@pfnet-research/pfpdf/dist/launcher.js`.

## Check a change

Run the TypeScript, lint, and Vitest checks.

```sh
pnpm typecheck
pnpm lint
pnpm test
```

Use `pnpm lint:js` to check TypeScript and `package.json`. Use `pnpm lint:css` to check `styles.css`. Lint errors fail the check. Warnings are advisory. For a focused test, run a file such as `pnpm exec vitest run tests/pfpdfAvailability.test.ts`.

Use a temporary package for tests that need control over the CLI. The [desktop fixture](./scripts/e2e/pfpdf-fixture.mjs) creates the package manifest, declared launcher, and preset directories. The [installation checks](./scripts/e2e/pfpdf-required.mjs) remove and restore that fixture. Keep these tests separate from the [offline PDF check](./scripts/e2e/policy-checks.mjs), which runs the installed CLI and browser.

### Check PDF cancellation

Use Java 25 and download [tla2tools.jar from TLA+ Tools 1.7.4](https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar). Set `TLA2TOOLS` to the path to the downloaded JAR. If needed, set `JAVA` to the Java 25 executable.

```sh
pnpm run check:pdf-cancellation
```

The command verifies the JAR checksum, checks the TLA+ model, and runs the PDF cancellation tests in Vitest. Use `pnpm run check:pdf-cancellation --tlc-only` to check just the model. The regular `pnpm test` command runs the Vitest suite without Java.

CI requires a completed model check and a passing cancellation suite with no skipped tests. Both desktop jobs also check their reports for `pfpdf-required` and `pending-pdf-cancellation` before release.

### Run Obsidian Desktop tests

Build the distribution before you start. The desktop runner supports Windows x64 and Linux x64. It uses an isolated profile and test vault under `.test-runtime/`.

| Platform | Default Obsidian location | PDF test browser |
| --- | --- | --- |
| Windows | `%LOCALAPPDATA%\Programs\Obsidian` | Chrome or Edge under Program Files |
| Linux | `/opt/Obsidian/obsidian` | Chrome or Chromium under `/usr/bin` |

For a custom installation, set `OBSIDIAN_EXECUTABLE` and `OBSIDIAN_ARCHIVE` to the executable and matching app archive. Set `OBSIDIAN_VERSION` to check the running version. On Linux, set it for a separate archive whose name omits the version. Use `PFPDF_BROWSER_PATH` for a specific browser executable.

Run `pnpm probe` to open the sample vault for manual testing. Use `pnpm probe:prepare` to prepare the files without opening Obsidian.

Run the automated suite against the distribution.

```sh
pnpm build
pnpm test:e2e
```

On a headless Linux machine with Xvfb, use this command for the second step.

```sh
xvfb-run -a --server-args='-screen 0 1600x1200x24' pnpm test:e2e
```

Read the report, logs, and screenshots in `.test-runtime/results/`. The runner compares SHA-256 hashes of the distribution and the installed files. Wait for the suite to finish before rebuilding. The [CI workflow](./.github/workflows/ci.yml) checks the same distribution on Windows and Ubuntu at the minimum Obsidian version in [manifest.json](./manifest.json).

To compare pagination across short and long folder documents, run `node scripts/e2e/ci.mjs --pagination-benchmark`. The runner measures first display, chapter switches, edits, scrolling, and page jumps. It writes results to `.test-runtime/pagination-benchmark-results/`.

## Submit a change

Open a [pull request](https://github.com/shamofu/pfpdfdian/pulls) with a description of the user-visible behavior and the checks you ran. Link the issue if one exists. Keep documentation in English. For changes to external commands, network access, files outside the vault, or execution defaults, update the [user disclosures](./README.md#scripts-network-and-file-access) and tests together.

Check the [Obsidian developer policies](https://docs.obsidian.md/community-directory/developer-policies) and [plugin submission requirements](https://docs.obsidian.md/community-directory/submission-requirements-for-plugins). Keep the compatibility map in [versions.json](./versions.json) and the desktop test version aligned with `minAppVersion`.

CodeQL checks JavaScript, TypeScript, and GitHub Actions. OSV-Scanner checks dependency changes on pull requests and scans the lockfile on pushes to `main` and weekly. See [code scanning alerts](https://github.com/shamofu/pfpdfdian/security/code-scanning). CI logs production and development results from `pnpm audit` separately. OSV-Scanner and audit findings are advisory.
