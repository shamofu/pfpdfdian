# pfpdfdian

Preview a Markdown document as you edit it in Obsidian Desktop, then build a typeset PDF with [pfpdf](https://github.com/pfnet-research/pfpdf). The preview supports Japanese typography, embedded HTML, CSS and JavaScript, math, Mermaid diagrams, and BibTeX citations. PDF compilation runs when you request a build or export.

## Install

Use Obsidian Desktop 1.15.0 or later with a local vault. [Build the plugin from source](#build-and-test-from-source) to generate `main.js`, `manifest.json`, and `styles.css` in `dist/`. Copy these three files into your vault's `.obsidian/plugins/pfpdfdian/` directory. You can also use the three files from a matching release. Reload Obsidian and enable **pfpdfdian** under **Settings → Community plugins**.

## Preview your first note

Open a Markdown note and run **pfpdfdian: Open pfpdf Live Preview** from the command palette. Edit the note to see changes in the **Live** pane. Double-click or Ctrl/Cmd-click the preview to jump to the corresponding source line. Live Preview works as soon as you enable the plugin.

## Build your first PDF

PDF builds and exports require the pfpdf CLI and a locally installed Chromium-compatible browser. Live Preview can also read the CLI's installed template presets for more accurate page measurements. On a computer running Node.js 22.12.0 or later, run this command in a terminal to install the CLI from the npm registry.

```sh
npm install --global @pfnet-research/pfpdf@0.8.0
```

1. Open **Settings → pfpdfdian**. Leave **pfpdf command** set to `pfpdf` if Obsidian can find it on your `PATH`. Otherwise enter the absolute path to the installed CLI, quoting paths that contain spaces. If your old command uses a package runner such as `npx`, replace it with the installed command.
2. Next to **Chromium executable path**, choose **Find installed browsers…**. Select **pfpdf default** if it appears first, or select an installed Chrome, Edge, or Chromium by its name and absolute path. Selecting a browser saves it for future builds and exports. Cancel keeps your previous choice. If **pfpdf command** or **Extra CLI arguments** already supplies `--browser-path`, the setting identifies the source. Edit the path there, or remove that flag before using the picker.
3. Select **Build PDF** in the preview. At your first build or export, review the file, network, and script access described in the dialog and confirm to continue. The **PDF** pane shows the result and marks it as outdated after you edit the source.

To save a permanent copy, run **Export PDF to Vault / Output Directory** from the command palette.

The picker recognizes Chrome for Testing 157.0.8103.78 with pfpdf 0.8.0, Vivliostyle CLI 11.5.0, and its `@puppeteer/browsers` 3.2.2 cache layout. If that build is missing, you can choose a system browser. Other dependency versions, unrecognized launchers, and an undetermined Node.js architecture also leave system browsers and manual entry available.

To enter a path manually, open `chrome://version` in Chrome or Chromium, or `edge://version` in Edge. Copy **Executable Path** and paste it into **Chromium executable path** without quotes, even if it contains spaces. **Run pfpdf --doctor Diagnostics** can then check that the selected browser works.

### Combine chapters into one document

Open a chapter and select **Create folder document** in the preview header. For example, if `Reports/A.md` and `Reports/B.md` are chapters, both open the same **Folder · Reports** preview. The document includes the `.md` files directly inside that folder, in filename order. Adding, renaming, or deleting a chapter updates the document. Notes at the vault root always use **File** scope.

Switching chapters keeps the preview pane, template, Live input values, zoom, and most recent built PDF. With **Sync scrolling** enabled, Live follows the editor's position in the new chapter. Turn it off to keep your reading position. Double-click or Ctrl/Cmd-click text in Live to open the corresponding chapter and source line.

Select **Release folder document** to return the chapters to individual previews. Each note recovers its own template choice. Folder and note choices are stored in the vault's plugin settings and survive restarting Obsidian.

Builds use a temporary PDF by default. Exports save alongside the source by default. You can close the preview and export the entire folder document from any chapter. The **PDF** pane keeps the dimensions of every page and uses Obsidian's PDF.js renderer to draw the visible pages and those nearby. You can jump directly to any page.

**Build PDF** opens the build log below the preview when the CLI starts. The log shows output as it arrives, closes when the build succeeds, and opens on failure. Use **Toggle build log** on the preview toolbar to read it again, including after a cancellation. Drag the divider or focus it and press the Up or Down arrow to resize the log. Scroll up to read earlier output and scroll to the end to follow new output. Build PDF uses `--log-level info` by default. Set `--log-level` in **pfpdf command** or **Extra CLI arguments** to choose another level.

### Templates and page layout

Use **Template** in the preview header to select a preset or **Choose local folder…**. A choice made from any chapter applies to the entire folder document, including future PDF builds and exports. Select **Auto** to clear the document's choice. The configured vault-wide template, if present, applies in Auto. With the default build settings, Auto reads `template` from the manuscript and falls back to `default`. In a folder document, the first chapter in filename order to supply a given front matter property sets that property for the document.

For example, this front matter selects the academic layout and A4 paper.

```yaml
---
title: Research notes
template: academic
page_size: A4
toc: true
---
```

The presets are `default`, `academic`, `book`, `compact`, `notebook`, `pfn`, and `technical`. Live Preview reads the installed preset or your selected local template's HTML and CSS to measure its margins. It supports covers, tables of contents, confidentiality markings, citations such as `\cite{key}` from a `.bib` file, and emphasis next to Japanese punctuation. For example, `これは**「重要」**です` emphasizes the quoted word.

For a local pfpdf template, choose its directory in the vault or enter an absolute directory path. Vault template paths are stored relative to the vault. Template HTML resolves bundled images relative to the template, a note's `logo:` resolves relative to that note, and stylesheet image URLs resolve relative to the stylesheet containing them. If Live cannot load a template, it keeps your selection and shows the reason above the simplified preview. To use a Git template, set the pfpdf `git::` source in the plugin's template setting. Fetching occurs when you explicitly build or export a PDF.

Both panes open at **Fit width**. Under **Zoom and pages**, choose **Fit content width** to fill the pane with the text column, enter a zoom between 10% and 200%, or jump to a page. Zoom preserves line wrapping and page breaks. Zoom out to see several pages in one row. When Live cannot measure a template, the zoom menu explains why it uses the paper width. If the host cannot split a paragraph across pages, or the template varies its text width between pages, Live paginates by block. An oversized block extends its page. The Live and PDF engines can place page breaks differently. Check the built PDF for final pagination.

### Editing and diagnostics

While a note belongs to the open preview, the editor offers HTML tag and attribute completion, paired-tag renaming, automatic closing tags, and highlighting for embedded JavaScript and CSS. It checks HTML nesting and JavaScript syntax without executing the code for diagnostics. YAML property and BibTeX key suggestions follow the selected file or folder scope.

Use **Edit pfpdf Front Matter** to edit document properties such as `title`, `template`, `page_size`, `dir`, `toc`, `confidential`, and `bibliography`, including when Obsidian's Properties view is active. Open **Preview options → Problems** for diagnostics or **Console** for preview script output. Ordinary text edits update individual blocks. Script, style, or front matter changes reload the preview with a fresh JavaScript context.

## Scripts, network, and file access

- **Live Preview scripts.** Inline scripts, HTML event handlers, and vault-relative script files run by default in a sandboxed iframe isolated from Obsidian, Electron, and Node.js. The plugin inlines vault-relative images, scripts, and stylesheets for local rendering. Use **Toggle Live Preview Script Execution** to turn document scripts on or off. Pagination and source synchronization work with document scripts off.
- **Live Preview network access.** External resources are off by default. Enabling **Allow external HTTPS resources in Live Preview** permits images, stylesheets, and fonts to load from HTTPS addresses selected by the document. With document scripts enabled, external scripts can also load from HTTPS addresses and scripts can send HTTPS requests to destinations they choose. Enable this for documents and scripts you trust.
- **PDF builds and exports.** Both operations run the installed pfpdf CLI and your selected browser as your operating-system user. The renderer can read files accessible to that user, execute document scripts, and contact HTTP or HTTPS hosts referenced by the document, template, or scripts. If you select a Git template or logo, pfpdf contacts the Git host you specify to fetch the template files or logo image. The Live Preview settings apply only to its iframe. Build trusted documents and templates. [pfpdf security model](https://github.com/pfnet-research/pfpdf/blob/main/SECURITY.md)
- **Browser discovery.** Choosing **Find installed browsers…** reads the configured CLI launcher, installed package metadata, and the executable header of the Node.js runtime used by the CLI to identify its architecture. It checks for the matching browser in Vivliostyle's cache and checks common system install locations. The search reads local files without launching the CLI or a browser, contacting the network, or downloading a browser.
- **Files outside the vault.** Live Preview reads the installed pfpdf launcher and template files, or the local template directory you select. For an external template, it reads and watches local HTML, stylesheets, and image assets within that template's directory. Builds use the operating system's temporary directory for preview PDFs by default and for working copies of source files when needed. **Enable host fonts** lets the renderer use fonts installed on the computer. In **Custom output directory** mode, both **Build PDF** and **Export PDF** write to the configured directory. Relative paths start at the vault root. An absolute path or a relative path such as `../exports` can put the PDF outside the vault.
- **CLI diagnostics.** When you run **Run pfpdf --doctor Diagnostics**, the CLI checks its local environment. It checks the selected browser or, if you have not selected one, searches its managed browser cache. When it finds a browser, it launches it and writes a temporary sample Markdown file and PDF in the operating system's temporary directory to verify rendering.

| Platform | Vivliostyle browser cache | System browser locations checked |
| --- | --- | --- |
| Windows | `%LOCALAPPDATA%\vivliostyle\browsers` | Program Files, Program Files (x86), and the user's Local AppData |
| macOS | `~/Library/Caches/vivliostyle/browsers` | `/Applications` and `~/Applications` |
| Linux | `$XDG_CACHE_HOME/vivliostyle/browsers` or `~/.cache/vivliostyle/browsers` (Vivliostyle containers use `/opt/puppeteer`) | Known Chrome, Edge, and Chromium paths under `/usr/bin`, `/opt`, and `/snap/bin` |

## Settings and commands

Under **Settings → pfpdfdian**, the following settings control editing, preview, and export.

The plugin follows Obsidian's language setting. It displays Japanese when Obsidian uses Japanese and English for other languages. CLI output appears in its original language.

| Settings | Effect |
| --- | --- |
| `pfpdfCommand`, `extraArgs` | Select the installed CLI (default `pfpdf`) and pass additional build arguments. |
| `browserPath` | Select an installed browser with **Find installed browsers…** or enter its absolute executable path. The field starts empty. Builds and exports check the saved path each time. |
| `defaultBuildScope` | Choose one note (`file`, default) or the current folder (`folder`). |
| `pdfOutputMode`, `customOutputDir` | Write to temporary storage (`temp`, default), beside the source (`alongside`), or in a chosen directory (`custom`). |
| `customTemplatePath`, `enableHostFonts` | Select a template and optionally use system fonts. Host fonts are off by default. |
| `enableScriptsInLivePreview`, `allowExternalResourcesInLivePreview` | Enable document scripts (on by default) and external HTTPS access (off by default). |
| `enableSyncScroll`, `liveDebounceMs`, `scriptDebounceMs` | Synchronize source and preview by default. Text updates wait 50 ms and full script reloads wait 250 ms by default. |
| `enableHtmlAutoClose`, `enableHtmlAutoRename`, `enableHtmlDiagnostics` | Switch automatic closing tags, paired-tag renaming, and syntax diagnostics on or off. All three default to on. |

Search for `pfpdfdian` in the command palette to find the preview, PDF build, export, front matter, script execution, and CLI diagnostic commands. Each command can be assigned an Obsidian hotkey.

## Build and test from source

Use Node.js 24 and pnpm 12.23.0 for development. From the repository root, install the locked dependencies and build the distribution.

```sh
pnpm install --frozen-lockfile
pnpm build
```

For local development, `pnpm dev` rebuilds on changes, `pnpm typecheck` checks TypeScript, and `pnpm test` runs the unit and integration tests.

Run `pnpm lint` to check the plugin source, `package.json`, and `styles.css` against Obsidian's community scanner lint rules. You can also run ESLint with `pnpm lint:js` or Stylelint with `pnpm lint:css`. Errors fail the check. Warnings are advisory.

On Windows x64 and Ubuntu x64, `pnpm probe` opens a disposable test vault. After `pnpm build`, run `pnpm test:e2e` to test the distribution in Obsidian Desktop. Both commands use an isolated profile under `.test-runtime/`. The automated suite writes its report, logs and screenshots to `.test-runtime/results/`.

CI downloads the minimum supported Obsidian version from its official GitHub release, verifies the installer and app archive against their pinned SHA-256 hashes, and tests the same plugin distribution on both operating systems.

- On **Windows**, the default Obsidian installation is under `%LOCALAPPDATA%\Programs\Obsidian`. The PDF tests look for Chrome or Edge under Program Files.
- On **Ubuntu**, install the Obsidian amd64 Debian package and Google Chrome. The default Obsidian executable is `/opt/Obsidian/obsidian`. On a headless machine with Xvfb installed, run `xvfb-run -a --server-args='-screen 0 1600x1200x24' pnpm test:e2e`.

For a custom installation, set `OBSIDIAN_EXECUTABLE` to the executable and `OBSIDIAN_ARCHIVE` to its matching app archive. Set `OBSIDIAN_VERSION` to check the running version. Ubuntu also needs this value for a separate archive whose filename omits the version. To select a specific installed browser for the PDF tests, set `PFPDF_BROWSER_PATH`.

To measure a short and a long folder document on the same desktop, run `node scripts/e2e/ci.mjs --pagination-benchmark` after building. Measurements include chapter switching, first display, editing, scrolling, and page jumps. The runner checks that clean chapter switches collect no source files, trigger no Live layout passes, and paint no PDF canvases. Results are written to `.test-runtime/pagination-benchmark-results/`.

For bug reports and fixes, see [Contributing](./CONTRIBUTING.md).

## License

The distributed `main.js` includes license notices for bundled dependencies and the HTML resource parsing code adapted from pfpdf. See the [third-party notices](./THIRD-PARTY-NOTICES.txt) and [pfpdfdian's MIT License](./LICENSE).
