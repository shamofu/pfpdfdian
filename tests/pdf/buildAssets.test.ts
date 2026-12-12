import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { sanitizeMarkdownForPfpdfBuild } from "../../src/pdf/buildInputSanitizer";
import { makeTempDir } from "./tempDirectory";

describe("buildInputSanitizer — front matter detection and rewriting", () => {
	it("strips empty/null pfpdf keys, preserves valid booleans and Obsidian keys, and rewrites relative local assets", () => {
		const originalDir = path.join(makeTempDir(), "日本語 フォルダ");
		fs.mkdirSync(originalDir, { recursive: true });

		const md = [
			"---",
			'title: ""',
			'template: ""',
			"toc: false",
			"logo: ./images/ロゴ 1.png",
			"bibliography:",
			"  - ./refs.bib",
			'  - ""',
			"tags:",
			"  - notes",
			"---",
			"",
			"# 見出し",
			"",
			"![図1](<./images/図 1.png>)",
			"![図1b](./images/図1.png)",
			'<img src="./images/図 2.png?v=1#top" srcset="./a.png 1x, ./b.png 2x">',
			'<script src="./chart.js"></script>',
			'<link rel="stylesheet" href="./extra.css">',
			'<style>.bg { background: url("./bg.png"); } @import "./imported.css";</style>',
			'<div style="background-image: url(\'./inline.png\')"></div>',
			"",
			"```html",
			'<img src="./ignored-in-fence.png">',
			"```",
			"Inline `<img src=\"./ignored-inline.png\">` and https://example.com/a.png and [next](./02_next.md).",
			"",
			"[ref-img]: ./images/ref.png",
		].join("\n");

		const res = sanitizeMarkdownForPfpdfBuild(md, {
			originalDir,
			isFolderScope: true,
		});

		expect(res.modified).toBe(true);
		// Empty pfpdf keys removed; valid keys preserved
		expect(res.content).not.toMatch(/^title:/m);
		expect(res.content).not.toMatch(/^template:/m);
		expect(res.content).toContain("toc: false");
		expect(res.content).toContain("tags:");
		expect(res.content).toContain(path.resolve(originalDir, "./images/ロゴ 1.png"));
		expect(res.content).toContain(path.resolve(originalDir, "./refs.bib"));

		// Body relative assets rewritten to file:/// URLs
		expect(res.content).toContain(
			pathToFileURL(path.resolve(originalDir, "./images/図 1.png")).href,
		);
		expect(res.content).toContain(
			pathToFileURL(path.resolve(originalDir, "./images/図1.png")).href,
		);
		expect(res.content).toContain(
			`${pathToFileURL(path.resolve(originalDir, "./images/図 2.png")).href}?v=1#top`,
		);
		expect(res.content).toContain(
			pathToFileURL(path.resolve(originalDir, "./a.png")).href,
		);
		expect(res.content).toContain(
			pathToFileURL(path.resolve(originalDir, "./b.png")).href,
		);
		expect(res.content).toContain(
			pathToFileURL(path.resolve(originalDir, "./chart.js")).href,
		);
		expect(res.content).toContain(
			pathToFileURL(path.resolve(originalDir, "./extra.css")).href,
		);
		expect(res.content).toContain(
			pathToFileURL(path.resolve(originalDir, "./bg.png")).href,
		);
		expect(res.content).toContain(
			pathToFileURL(path.resolve(originalDir, "./imported.css")).href,
		);
		expect(res.content).toContain(
			pathToFileURL(path.resolve(originalDir, "./inline.png")).href,
		);
		expect(res.content).toContain(
			pathToFileURL(path.resolve(originalDir, "./images/ref.png")).href,
		);

		// Excluded constructs and folder-scope .md links remain untouched
		expect(res.content).toContain('<img src="./ignored-in-fence.png">');
		expect(res.content).toContain('`<img src="./ignored-inline.png">`');
		expect(res.content).toContain("https://example.com/a.png");
		expect(res.content).toContain("[next](./02_next.md)");
	});
});
