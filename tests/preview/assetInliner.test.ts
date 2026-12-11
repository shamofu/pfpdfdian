import { describe, expect, it } from "vitest";
import { collectDocument } from "../../src/core/collector";
import {
	inlinePreviewAssets,
	type AssetReader,
} from "../../src/preview/assetInliner";
import { compileDocumentToPreview } from "../../src/preview/markdownCompiler";

function createMemoryReader(files: {
	text?: Record<string, string>;
	binary?: Record<string, Uint8Array>;
}): AssetReader {
	return {
		async readText(vaultPath: string): Promise<string | null> {
			return files.text?.[vaultPath] ?? null;
		},
		async readBinary(vaultPath: string): Promise<Uint8Array | null> {
			return files.binary?.[vaultPath] ?? null;
		},
	};
}

describe("inlinePreviewAssets", () => {
	it("inlines Vault-relative images and frontmatter logo as base64 data URIs and enforces 10MB cap", async () => {
		const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const hugeBytes = new Uint8Array(10 * 1024 * 1024 + 16);

		const md = [
			"---",
			"title: Assets",
			"logo: ./brand.png",
			"toc: false",
			"---",
			'![diagram](./images/fig.png)',
			"",
			'<img src="./images/huge.png" alt="too big">',
		].join("\n");

		const collected = collectDocument(
			[{ path: "reports/doc.md", content: md }],
			"reports/doc.md",
			"file",
		);
		const compiled = await compileDocumentToPreview(collected, {});
		const reader = createMemoryReader({
			binary: {
				"reports/brand.png": pngBytes,
				"reports/images/fig.png": pngBytes,
				"reports/images/huge.png": hugeBytes,
			},
		});

		const inlined = await inlinePreviewAssets(compiled, {
			baseDir: "reports",
			reader,
			allowExternalResources: false,
		});

		const expectedB64 = Buffer.from(pngBytes).toString("base64");
		expect(inlined.headerHtml).toContain(`data:image/png;base64,${expectedB64}`);
		expect(inlined.blocks[0].html).toContain(`data:image/png;base64,${expectedB64}`);
		expect(inlined.blocks[1].html).not.toContain("data:image/png;base64,");
		expect(
			inlined.diagnostics.some(
				(d) => d.source === "asset" && d.message.includes("10MB"),
			),
		).toBe(true);
	});

	it("inlines local relative <script src> and <link rel='stylesheet'>, returns watchedLocalAssets, and folds hashes into effectiveShellHash", async () => {
		const md = [
			"---",
			"title: Programmable",
			"toc: false",
			"---",
			'<link rel="stylesheet" href="./extra.css">',
			'<script src="./chart.js"></script>',
		].join("\n");

		const collected = collectDocument(
			[{ path: "docs/main.md", content: md }],
			"docs/main.md",
			"file",
		);
		const compiled = await compileDocumentToPreview(collected, {});

		const runWithAssets = (chartCode: string, extraCss: string) =>
			inlinePreviewAssets(compiled, {
				baseDir: "docs",
				reader: createMemoryReader({
					text: {
						"docs/chart.js": chartCode,
						"docs/extra.css": extraCss,
					},
				}),
				allowExternalResources: false,
			});

		const first = await runWithAssets(
			'console.log("chart v1");',
			".chart { color: navy; }",
		);
		const allHtml = first.blocks.map((b) => b.html).join("\n");
		expect(allHtml).toContain('<style data-pfpdf-inlined-href="docs/extra.css">');
		expect(allHtml).toContain(".chart { color: navy; }");
		expect(allHtml).toContain('<script data-pfpdf-inlined-src="docs/chart.js">');
		expect(allHtml).toContain('console.log("chart v1");');
		expect(first.watchedLocalAssets).toContain("docs/chart.js");
		expect(first.watchedLocalAssets).toContain("docs/extra.css");
		expect(first.blockedExternalResources).toEqual([]);

		const second = await runWithAssets(
			'console.log("chart v2");',
			".chart { color: navy; }",
		);
		expect(second.effectiveShellHash).not.toBe(first.effectiveShellHash);
	});

	it("blocks and reports external https: script/link when allowExternalResources is false, and preserves them when true (Review Focus #3)", async () => {
		const md = [
			'<link rel="stylesheet" href="https://cdn.example.com/theme.css">',
			'<script src="https://cdn.example.com/chart.min.js"></script>',
			"",
			"Normal text.",
		].join("\n");

		const collected = collectDocument(
			[{ path: "doc.md", content: md }],
			"doc.md",
			"file",
		);
		const compiled = await compileDocumentToPreview(collected, {});
		const emptyReader = createMemoryReader({});

		const offline = await inlinePreviewAssets(compiled, {
			baseDir: "",
			reader: emptyReader,
			allowExternalResources: false,
		});

		expect(offline.blockedExternalResources).toEqual([
			"https://cdn.example.com/theme.css",
			"https://cdn.example.com/chart.min.js",
		]);
		const offlineHtml = offline.blocks.map((b) => b.html).join("\n");
		expect(offlineHtml).not.toContain(
			'<script src="https://cdn.example.com/chart.min.js">',
		);
		expect(offlineHtml).not.toContain(
			'<link rel="stylesheet" href="https://cdn.example.com/theme.css">',
		);
		expect(
			offline.diagnostics.some(
				(d) =>
					d.source === "asset" &&
					d.message.includes("https://cdn.example.com/chart.min.js"),
			),
		).toBe(true);
		expect(
			offline.diagnostics.some(
				(d) =>
					d.source === "asset" &&
					d.message.includes("https://cdn.example.com/theme.css"),
			),
		).toBe(true);

		const online = await inlinePreviewAssets(compiled, {
			baseDir: "",
			reader: emptyReader,
			allowExternalResources: true,
		});
		expect(online.blockedExternalResources).toEqual([]);
		const onlineHtml = online.blocks.map((b) => b.html).join("\n");
		expect(onlineHtml).toContain(
			'<script src="https://cdn.example.com/chart.min.js"></script>',
		);
		expect(onlineHtml).toContain(
			'<link rel="stylesheet" href="https://cdn.example.com/theme.css">',
		);
	});
});
