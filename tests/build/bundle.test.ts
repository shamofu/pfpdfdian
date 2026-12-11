import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT_DIR = path.resolve(__dirname, "..", "..");
const DIST_DIR = path.join(ROOT_DIR, "dist");
const MAIN_BUNDLE_PATH = path.join(DIST_DIR, "main.js");

describe("Single-file plugin bundle invariants", () => {
	it("emits dist/ with main.js, manifest.json, and styles.css only and keeps root clean", () => {
		expect(fs.existsSync(DIST_DIR)).toBe(true);
		expect(fs.existsSync(MAIN_BUNDLE_PATH)).toBe(true);
		expect(fs.existsSync(path.join(ROOT_DIR, "main.js"))).toBe(false);

		const stat = fs.statSync(MAIN_BUNDLE_PATH);
		expect(stat.size).toBeGreaterThan(0);

		const distEntries = fs.readdirSync(DIST_DIR).sort();
		expect(distEntries).toEqual(["main.js", "manifest.json", "styles.css"]);

		expect(fs.readFileSync(path.join(DIST_DIR, "manifest.json"), "utf8")).toBe(
			fs.readFileSync(path.join(ROOT_DIR, "manifest.json"), "utf8"),
		);
		expect(fs.readFileSync(path.join(DIST_DIR, "styles.css"), "utf8")).toBe(
			fs.readFileSync(path.join(ROOT_DIR, "styles.css"), "utf8"),
		);

		const chunkFiles = distEntries.filter(
			(name) => /^main-.+\.js$/.test(name) || /^chunk-.+\.js$/.test(name),
		);
		expect(chunkFiles).toEqual([]);
	});

	it("externalizes obsidian and CodeMirror 6 and never bundles @pfnet-research/pfpdf", () => {
		const bundle = fs.readFileSync(MAIN_BUNDLE_PATH, "utf8");

		expect(bundle).toMatch(/require\(["']obsidian["']\)/);
		expect(bundle).toMatch(/require\(["']@codemirror\/state["']\)/);
		expect(bundle).toMatch(/require\(["']@codemirror\/view["']\)/);

		// Never bundle @pfnet-research/pfpdf or CodeMirror core implementations
		// The package name is used to identify an installed CLI's template directory.
		expect(bundle).not.toMatch(/require\(["']@pfnet-research\/pfpdf(?:\/[^"']*)?["']\)/);
		expect(bundle).not.toMatch(/node_modules\/(?:\.pnpm\/@pfnet-research\+pfpdf|@pfnet-research\/pfpdf)\//);
		expect(bundle).not.toContain("node_modules/.pnpm/@codemirror+state");
		expect(bundle).not.toContain("node_modules/.pnpm/@codemirror+view");
		expect(bundle).not.toContain("node_modules/.pnpm/@lezer+");
	});

	it("ships license texts with the code that Obsidian downloads", () => {
		const bundle = fs.readFileSync(MAIN_BUNDLE_PATH, "utf8");
		const roots = [
			ROOT_DIR,
			path.join(ROOT_DIR, "node_modules", "@pfnet-research", "pfpdf"),
			path.join(ROOT_DIR, "node_modules", "markdown-it"),
			path.join(ROOT_DIR, "node_modules", "yaml"),
		];
		for (const root of roots) {
			const license = fs.readFileSync(path.join(root, "LICENSE"), "utf8");
			const comment = license.trimEnd().split(/\r?\n/)
				.map((line) => `// ${line}`).join("\n");
			expect(bundle.includes(comment), `Missing license from ${root}`).toBe(true);
		}

		// entities and punycode.js are transitive dependencies with different license filenames.
		expect(bundle).toMatch(/^\/\/ entities@[\d.]+ — LICENSE$/m);
		expect(bundle).toMatch(/^\/\/ punycode\.js@[\d.]+ — LICENSE-MIT\.txt$/m);
		expect(bundle).toContain("Copyright Joyent, Inc. and other Node contributors.");
		expect(bundle).toContain("decoder adapted from he by Mathias Bynens");
		expect(bundle).toContain("UNICODE LICENSE V3");
		expect(bundle).not.toMatch(/^\/\/ (?:obsidian|@pfnet-research\/pfpdf)@/m);
	});

	it("preserves security invariants and compiles as valid CommonJS", () => {
		const bundle = fs.readFileSync(MAIN_BUNDLE_PATH, "utf8");

		expect(bundle).toContain("pfpdfdian-preview");
		expect(bundle).toContain("allow-scripts");
		expect(bundle).not.toContain("allow-same-origin");

		// Verify syntactically valid CommonJS module without executing plugin runtime
		expect(
			() =>
				new Function(
					"require",
					"module",
					"exports",
					"__filename",
					"__dirname",
					bundle,
				),
		).not.toThrow();
	});

	it("keeps @pfnet-research/pfpdf strictly in devDependencies and sets desktop manifest fields", () => {
		const pkg = JSON.parse(
			fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"),
		) as {
			version: string;
			dependencies?: Record<string, string>;
			devDependencies?: Record<string, string>;
		};

		expect(pkg.dependencies?.["@pfnet-research/pfpdf"]).toBeUndefined();
		expect(pkg.devDependencies?.["@pfnet-research/pfpdf"]).toBeDefined();

		const manifest = JSON.parse(
			fs.readFileSync(path.join(ROOT_DIR, "manifest.json"), "utf8"),
		) as {
			id: string;
			name: string;
			version: string;
			isDesktopOnly: boolean;
			minAppVersion: string;
		};

		expect(manifest.id).toBe("pfpdfdian");
		expect(manifest.name).toBe("pfpdfdian");
		expect(manifest.isDesktopOnly).toBe(true);
		expect(manifest.minAppVersion).toBe("1.15.0");
		expect(manifest.version).toBe(pkg.version);
		const versions = JSON.parse(
			fs.readFileSync(path.join(ROOT_DIR, "versions.json"), "utf8"),
		) as Record<string, string>;
		expect(versions[manifest.version]).toBe(manifest.minAppVersion);
	});

	it("ensures every [hidden]-toggled UI selector has an explicit display: none rule and safe PDF centering", () => {
		const css = fs.readFileSync(path.join(ROOT_DIR, "styles.css"), "utf8");
		const hiddenSelectors = [
			".pfpdfdian-live-pane[hidden]",
			".pfpdfdian-pdf-pane[hidden]",
			".pfpdfdian-live-empty[hidden]",
			".pfpdf-live-iframe[hidden]",
			".pfpdfdian-pdf-outdated-banner[hidden]",
			".pfpdfdian-pdf-status[hidden]",
			".pfpdfdian-pdf-viewport[hidden]",
			".pfpdfdian-drawer-body[hidden]",
			".pfpdfdian-console-list[hidden]",
			".pfpdfdian-problems-list[hidden]",
			".pfpdfdian-build-log-pane[hidden]",
			".pfpdfdian-doctor-output[hidden]",
		];

		for (const selector of hiddenSelectors) {
			const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			expect(
				css,
				`Missing explicit display: none rule for ${selector}`,
			).toMatch(
				new RegExp(`${escaped}[^{]*\\{[^}]*display\\s*:\\s*none`, "s"),
			);
		}

		expect(css).toMatch(
			/\.pfpdfdian-pdf-pages\s*\{[^}]*justify-content\s*:\s*safe\s+center/s,
		);
		expect(css).toMatch(
			/\.pfpdfdian-pdf-pages\.is-fit-width\s*\{[^}]*align-items\s*:\s*safe\s+center/s,
		);
	});

	it("reserves Obsidian status-bar clearance on preview container and wraps drawer header controls", () => {
		const css = fs.readFileSync(path.join(ROOT_DIR, "styles.css"), "utf8");

		const previewContainerMatch = css.match(
			/\.pfpdfdian-preview-container\s*\{([^}]*)\}/,
		);
		expect(
			previewContainerMatch,
			"Missing .pfpdfdian-preview-container rule block in styles.css",
		).not.toBeNull();
		const previewContainerRule = previewContainerMatch?.[1] ?? "";

		expect(
			previewContainerRule,
			"Expected .pfpdfdian-preview-container to set box-sizing: border-box",
		).toMatch(/box-sizing\s*:\s*border-box(?![-\w])/);
		expect(
			previewContainerRule,
			"Expected .pfpdfdian-preview-container to reserve bottom padding via --pfpdfdian-status-bar-clearance with --size-4-8 fallback",
		).toMatch(
			/padding(?:-bottom)?\s*:[^;]*var\(\s*--pfpdfdian-status-bar-clearance\s*,[^;]*var\(\s*--size-4-8(?![-\w])/,
		);

		const drawerHeaderMatch = css.match(
			/^\s*\.pfpdfdian-drawer-header\s*\{([^}]*)\}/m,
		);
		expect(
			drawerHeaderMatch,
			"Missing .pfpdfdian-drawer-header rule block in styles.css",
		).not.toBeNull();
		const drawerHeaderRule = drawerHeaderMatch?.[1] ?? "";

		expect(
			drawerHeaderRule,
			"Expected .pfpdfdian-drawer-header to set flex-wrap: wrap",
		).toMatch(/flex-wrap\s*:\s*wrap(?![-\w])/);
	});
});
