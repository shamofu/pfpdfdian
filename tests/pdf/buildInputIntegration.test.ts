import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { preparePfpdfBuildInput } from "../../src/pdf/buildInputStaging";
import { readBuildSources } from "../../src/pdf/vaultFiles";
import { makeTempDir } from "./tempDirectory";

interface PfpdfResolvedInput {
	files: Array<{ path: string; name: string; content: string; lineOffset: number }>;
	bibliography: Array<{ path: string; declaredPath: string; content: string }>;
	config: {
		template: string | null;
		toc: boolean | null;
		cover: boolean | null;
		logo: { kind: "none" } | { kind: "local"; path: string; absPath: string } | null;
	};
	metadata: {
		title: { lines: string[]; plainText: string };
		author: string[] | null;
		series: string | null;
		subtitle: string | null;
		date: string;
		confidential: boolean;
		pageSize: { css: string };
		lang: string;
		dir: string;
	};
}

interface PfpdfResourceManifest {
	entries: Map<string, string>;
}

interface RealPfpdfModules {
	resolveInput: (
		inputAbs: string,
		cliTitle: string | null,
		env: NodeJS.ProcessEnv,
		warn: (msg: string) => void,
		options?: { strictFrontMatter?: boolean },
	) => PfpdfResolvedInput;
	buildDocumentBody: (
		files: PfpdfResolvedInput["files"],
		manifest: PfpdfResourceManifest,
		reservedIds: string[],
		opts: {
			warn: (msg: string) => void;
			bibliography: PfpdfResolvedInput["bibliography"];
			lang: string;
		},
	) => Promise<unknown>;
	ResourceManifest: new () => PfpdfResourceManifest;
}

async function loadRealPfpdfModules(): Promise<RealPfpdfModules> {
	const pfpdfDist = path.resolve(
		__dirname,
		"..",
		"..",
		"node_modules",
		"@pfnet-research",
		"pfpdf",
		"dist",
	);
	const inputMod = (await import(
		pathToFileURL(path.join(pfpdfDist, "input.js")).href
	)) as Pick<RealPfpdfModules, "resolveInput">;
	const markdownMod = (await import(
		pathToFileURL(path.join(pfpdfDist, "markdown.js")).href
	)) as Pick<RealPfpdfModules, "buildDocumentBody">;
	const resourcesMod = (await import(
		pathToFileURL(path.join(pfpdfDist, "resources.js")).href
	)) as Pick<RealPfpdfModules, "ResourceManifest">;

	return {
		resolveInput: inputMod.resolveInput,
		buildDocumentBody: markdownMod.buildDocumentBody,
		ResourceManifest: resourcesMod.ResourceManifest,
	};
}

async function prepareFolder(inputPath: string) {
	const target = { scope: "folder" as const, path: path.basename(inputPath) };
	const vault = {
		getFileByPath: () => null,
		read: async () => { throw new Error("Unexpected indexed chapter"); },
		adapter: {
			read: (name: string) => fs.promises.readFile(path.join(path.dirname(inputPath), name), "utf8"),
		},
	};
	const sources = await readBuildSources(vault, target, inputPath);
	return preparePfpdfBuildInput({ inputPath, scope: target.scope, sources });
}

describe("PDF build inputs with the installed pfpdf", () => {
	let realPfpdf!: RealPfpdfModules;

	beforeAll(async () => {
		realPfpdf = await loadRealPfpdfModules();
	}, 30_000);

	it("allows real @pfnet-research/pfpdf resolveInput & buildDocumentBody to succeed on empty front matter and empty-string properties with relative assets", async () => {
		const { resolveInput, buildDocumentBody, ResourceManifest } = realPfpdf;

		const vaultDir = path.join(makeTempDir(), "日本語 ノート");
		fs.mkdirSync(path.join(vaultDir, "assets"), { recursive: true });

		// Create real minimal asset files
		const pngBytes = Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
			"base64",
		);
		const imgPath = path.join(vaultDir, "assets", "図 1.png");
		const logoPath = path.join(vaultDir, "assets", "logo.png");
		const cssPath = path.join(vaultDir, "assets", "custom.css");
		const jsPath = path.join(vaultDir, "assets", "chart.js");
		const bibPath = path.join(vaultDir, "refs.bib");

		fs.writeFileSync(imgPath, pngBytes);
		fs.writeFileSync(logoPath, pngBytes);
		fs.writeFileSync(cssPath, "body { color: #222; }\n", "utf8");
		fs.writeFileSync(jsPath, "console.log('ok');\n", "utf8");
		fs.writeFileSync(
			bibPath,
			"@article{k1,\n  author = {Alice},\n  title = {Paper},\n  year = {2026}\n}\n",
			"utf8",
		);

		// Case 1: Empty front matter `---\n---` followed by horizontal rule `---`
		const emptyFmPath = path.join(vaultDir, "空フロントマター.md");
		const emptyFmContent = "---\n---\n---\n\n本文のみ。\n";
		fs.writeFileSync(emptyFmPath, emptyFmContent, "utf8");

		// Confirm real pfpdf rejects the raw file
		expect(() => resolveInput(emptyFmPath, null, {}, () => {})).toThrow(
			/front matter must be a mapping/i,
		);

		const preparedEmpty = await preparePfpdfBuildInput({
			inputPath: emptyFmPath,
			scope: "file",
			sources: [{ path: path.basename(emptyFmPath), content: emptyFmContent }],
		});
		let stageDirEmpty = "";
		try {
			expect(preparedEmpty.staged).toBe(true);
			stageDirEmpty = path.dirname(preparedEmpty.effectiveInputPath);
			const resolved = resolveInput(
				preparedEmpty.effectiveInputPath,
				null,
				{},
				() => {},
			);
			// Fallback title matches original filename without .md
			expect(resolved.metadata.title.plainText).toBe("空フロントマター");
			// Original file untouched
			expect(fs.readFileSync(emptyFmPath, "utf8")).toBe(emptyFmContent);
		} finally {
			await preparedEmpty.cleanup();
		}
		expect(fs.existsSync(stageDirEmpty)).toBe(false);

		// Case 2: All empty-string & null pfpdf properties + valid relative assets
		const blankPropsPath = path.join(vaultDir, "空プロパティ.md");
		const blankPropsContent = [
			"---",
			'title: ""',
			"author:",
			'date: ""',
			'series: ""',
			'template: ""',
			'page_size: ""',
			'lang: ""',
			'dir: ""',
			"toc:",
			'confidential: ""',
			"logo: ./assets/logo.png",
			"bibliography:",
			"  - ./refs.bib",
			'  - ""',
			"---",
			"",
			"# 推論されるタイトル",
			"",
			"引用 \\cite{k1} と図 ![図](<./assets/図 1.png>)",
			'<link rel="stylesheet" href="./assets/custom.css">',
			'<script src="./assets/chart.js"></script>',
		].join("\n");
		fs.writeFileSync(blankPropsPath, blankPropsContent, "utf8");

		// Confirm real pfpdf rejects the raw file
		expect(() => resolveInput(blankPropsPath, null, {}, () => {})).toThrow();

		const preparedBlank = await preparePfpdfBuildInput({
			inputPath: blankPropsPath,
			scope: "file",
			sources: [{ path: path.basename(blankPropsPath), content: blankPropsContent }],
		});
		let stageDirBlank = "";
		try {
			expect(preparedBlank.staged).toBe(true);
			stageDirBlank = path.dirname(preparedBlank.effectiveInputPath);

			const resolved = resolveInput(
				preparedBlank.effectiveInputPath,
				null,
				{},
				() => {},
			);
			expect(resolved.metadata.title.plainText).toBe("推論されるタイトル");
			expect(resolved.config.template).toBeNull();
			expect(resolved.config.logo).toMatchObject({
				kind: "local",
				absPath: path.normalize(logoPath),
			});
			expect(resolved.bibliography).toHaveLength(1);
			expect(resolved.bibliography[0].path).toBe(path.normalize(bibPath));

			const manifest = new ResourceManifest();
			await buildDocumentBody(resolved.files, manifest, [], {
				warn: () => {},
				bibliography: resolved.bibliography,
				lang: resolved.metadata.lang,
			});

			const manifestTargets = Array.from(manifest.entries.values());
			expect(manifestTargets).toContain(fs.realpathSync(imgPath));
			expect(manifestTargets).toContain(fs.realpathSync(jsPath));
			// Original file untouched
			expect(fs.readFileSync(blankPropsPath, "utf8")).toBe(blankPropsContent);
		} finally {
			await preparedBlank.cleanup();
		}
		expect(fs.existsSync(stageDirBlank)).toBe(false);
	});

	it("sanitizes all markdown files in folder scope and preserves folder name fallback and cross-file links", async () => {
		const { resolveInput, buildDocumentBody, ResourceManifest } = realPfpdf;

		const folderDir = path.join(makeTempDir(), "レポート 2026");
		fs.mkdirSync(folderDir, { recursive: true });

		const imgPath = path.join(folderDir, "fig.png");
		fs.writeFileSync(
			imgPath,
			Buffer.from(
				"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
				"base64",
			),
		);

		const ch1 = path.join(folderDir, "01_intro.md");
		const ch2 = path.join(folderDir, "02_body.md");
		fs.writeFileSync(
			ch1,
			'---\ntitle: ""\ntemplate: ""\n---\n\nSee [chapter 2](./02_body.md).\n',
			"utf8",
		);
		fs.writeFileSync(
			ch2,
			"---\n---\n\n![fig](./fig.png)\n",
			"utf8",
		);

		// Raw folder fails real pfpdf
		expect(() => resolveInput(folderDir, null, {}, () => {})).toThrow();

		const prepared = await prepareFolder(folderDir);
		let stageParent = "";
		try {
			expect(prepared.staged).toBe(true);
			expect(path.basename(prepared.effectiveInputPath)).toBe("レポート 2026");
			stageParent = path.dirname(prepared.effectiveInputPath);

			const resolved = resolveInput(
				prepared.effectiveInputPath,
				null,
				{},
				() => {},
			);
			expect(resolved.files).toHaveLength(2);
			expect(resolved.metadata.title.plainText).toBe("レポート 2026");

			const manifest = new ResourceManifest();
			await buildDocumentBody(resolved.files, manifest, [], {
				warn: () => {},
				bibliography: resolved.bibliography,
				lang: resolved.metadata.lang,
			});
			expect(Array.from(manifest.entries.values())).toContain(
				fs.realpathSync(imgPath),
			);
		} finally {
			await prepared.cleanup();
		}
		expect(fs.existsSync(stageParent)).toBe(false);
	});

	it("resolves relative logo and bibliography in a clean first folder file when a sibling file triggers staging", async () => {
		const { resolveInput } = realPfpdf;

		const folderDir = path.join(makeTempDir(), "SiblingAssets");
		fs.mkdirSync(folderDir, { recursive: true });

		const logoPath = path.join(folderDir, "logo.png");
		const bibPath = path.join(folderDir, "refs.bib");
		fs.writeFileSync(
			logoPath,
			Buffer.from(
				"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
				"base64",
			),
		);
		fs.writeFileSync(
			bibPath,
			"@article{k1,\n  author = {Bob},\n  title = {Ref},\n  year = {2026}\n}\n",
			"utf8",
		);
		fs.writeFileSync(
			path.join(folderDir, "01_first.md"),
			"---\ntitle: Clean First\nlogo: ./logo.png\nbibliography: ./refs.bib\n---\n# Intro \\cite{k1}\n",
			"utf8",
		);
		fs.writeFileSync(
			path.join(folderDir, "02_empty.md"),
			"---\n---\n## Second\n",
			"utf8",
		);

		const prepared = await prepareFolder(folderDir);
		try {
			expect(prepared.staged).toBe(true);
			const resolved = resolveInput(
				prepared.effectiveInputPath,
				null,
				{},
				() => {},
			);
			expect(resolved.config.logo).toMatchObject({
				kind: "local",
				absPath: path.normalize(logoPath),
			});
			expect(resolved.bibliography).toHaveLength(1);
			expect(resolved.bibliography[0].path).toBe(path.normalize(bibPath));
			expect(prepared.frontMatter?.fields).toMatchObject({
				logo: path.normalize(logoPath), bibliography: [resolved.bibliography[0].path],
			});
		} finally {
			await prepared.cleanup();
		}
	});

	it.each([true, false])("uses pfpdf's first nonblank template in byte order (staged %s)", async staged => {
		const { resolveInput } = realPfpdf;
		const folder = makeTempDir();
		fs.writeFileSync(path.join(folder, "a.md"), "# Body");
		fs.writeFileSync(path.join(folder, "Z.md"), "---\ntemplate: book\n---\n# Start");
		fs.writeFileSync(path.join(folder, ".先頭.md"), staged ? "---\ntemplate: null\n---\n# Hidden" : "# Hidden");
		fs.writeFileSync(path.join(folder, "skip.MD"), "ignored");
		const prepared = await prepareFolder(folder);
		try {
			const resolved = resolveInput(prepared.effectiveInputPath, null, {}, () => {});
			expect(prepared.staged).toBe(staged);
			expect(resolved.files.map(file => file.name)).toEqual([".先頭.md", "Z.md", "a.md"]);
			expect(resolved.config.template).toBe("book");
			expect(prepared.frontMatter?.fields.template).toBe(resolved.config.template);
		} finally {
			await prepared.cleanup();
		}
	});
});
