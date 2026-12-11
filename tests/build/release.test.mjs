import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { validateRelease } from "../../scripts/validate-release.mjs";

const tag = "1.0.0";
const manifest = { id: "pfpdfdian", version: tag, minAppVersion: "1.15.0", description: "Preview Markdown." };
const metadata = {
	manifest,
	pkg: { version: tag, description: manifest.description },
	versions: { "0.1.0": "1.5.0", [tag]: "1.15.0" },
	packagedManifest: { ...manifest },
};

describe("Obsidian release validation", () => {
	it("validates the built candidate against the current repository metadata", () => {
		const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
		const plugin = readJson("../../manifest.json");
		validateRelease(plugin.version, {
			manifest: plugin,
			pkg: readJson("../../package.json"),
			versions: readJson("../../versions.json"),
			packagedManifest: readJson("../../dist/manifest.json"),
		});
	});

	it("runs the desktop E2E suite on the minimum version declared by the plugin", () => {
		const workflow = parse(readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"));
		const plugin = JSON.parse(readFileSync(new URL("../../manifest.json", import.meta.url), "utf8"));
		expect(workflow.jobs.e2e.strategy.matrix.include).toContainEqual(
			expect.objectContaining({ obsidian: plugin.minAppVersion }),
		);
	});

	it("accepts a matching bare tag, packaged manifest, and compatibility entry", () => {
		expect(() => validateRelease(tag, metadata)).not.toThrow();
	});

	it.each(["v1.0.0", "01.0.0", "1.0.0-alpha.1", "1.0.0+build", "1.0"])(
		"rejects the unsupported tag %s even when the metadata matches",
		(invalidTag) => {
			const invalidManifest = { ...manifest, version: invalidTag };
			expect(() => validateRelease(invalidTag, {
				manifest: invalidManifest,
				pkg: { ...metadata.pkg, version: invalidTag },
				versions: { [invalidTag]: "1.15.0" },
				packagedManifest: invalidManifest,
			})).toThrow(/tag/i);
		},
	);

	it("preserves the published plugin ID when packaging a new version", () => {
		const renamed = { ...manifest, id: "new-plugin-id" };
		expect(() => validateRelease(tag, { ...metadata, manifest: renamed, packagedManifest: renamed }))
			.toThrow(/plugin ID/i);
	});

	it.each([
		["manifest", { ...manifest, version: "1.0.1" }],
		["pkg", { ...metadata.pkg, version: "1.0.1" }],
		["pkg", { ...metadata.pkg, description: "Changed separately." }],
		["versions", { "0.1.0": "1.5.0" }],
		["versions", { [tag]: "1.5.0" }],
		["packagedManifest", { ...manifest, version: "0.1.0" }],
		["packagedManifest", { ...manifest, minAppVersion: "1.5.0" }],
	])("rejects conflicting %s metadata", (key, value) => {
		expect(() => validateRelease(tag, { ...metadata, [key]: value })).toThrow();
	});

	it.each([undefined, "  "])("rejects a missing or blank description even if both metadata files agree", (description) => {
		const plugin = { ...manifest, description };
		expect(() => validateRelease(tag, {
			...metadata,
			manifest: plugin,
			pkg: { ...metadata.pkg, description },
			packagedManifest: plugin,
		})).toThrow(/description/i);
	});
});
