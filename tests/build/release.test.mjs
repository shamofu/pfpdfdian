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

describe("CI release gates", () => {
	const { jobs } = parse(readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"));
	const actionStep = (job, action) => jobs[job].steps.find(step => step.uses?.startsWith(action + "@"));

	it("runs the desktop E2E suite on the minimum version declared by the plugin", () => {
		const plugin = JSON.parse(readFileSync(new URL("../../manifest.json", import.meta.url), "utf8"));
		expect(jobs.e2e.strategy.matrix.include).toContainEqual(
			expect.objectContaining({ obsidian: plugin.minAppVersion }),
		);
	});

	it("lets quality, desktop E2E and tag reproduction start once the Linux candidate passes", () => {
		expect(jobs["linux-candidate"].needs).toBeUndefined();
		expect(jobs["windows-test"].needs).toBeUndefined();
		for (const name of ["quality", "e2e", "reproduce"]) {
			expect([jobs[name].needs].flat(), name).toEqual(["linux-candidate"]);
		}
		expect(jobs.reproduce.if).toBe("github.ref_type == 'tag'");
	});

	it("publishes only tag pushes after all required jobs succeed", () => {
		const gates = ["windows-test", "quality", "e2e", "reproduce"];
		expect(new Set(jobs.release.needs)).toEqual(new Set(gates));
		expect(jobs.release.if).toBe("github.event_name == 'push' && github.ref_type == 'tag'");
		for (const name of ["linux-candidate", ...gates]) {
			expect(jobs[name]["continue-on-error"] ?? false, name).toBe(false);
		}
		expect([jobs["verify-published"].needs].flat()).toEqual(["release"]);
	});

	it("scans, tests and publishes the artifact uploaded by the Linux build", () => {
		const upload = actionStep("linux-candidate", "actions/upload-artifact");
		expect(upload?.with.name).toBeTruthy();
		for (const name of ["quality", "e2e", "reproduce", "release", "verify-published"]) {
			const download = actionStep(name, "actions/download-artifact");
			expect(download?.with.name, name).toBe(upload.with.name);
		}
	});

	it("runs the strict Obsidian scanner after downloading the candidate to dist", () => {
		const { steps } = jobs.quality;
		const download = actionStep("quality", "actions/download-artifact");
		const scanner = actionStep("quality", "obsidianmd/obsidian-workflows");
		expect(download?.with.path).toMatch(/^dist\/?$/);
		expect(steps.indexOf(scanner)).toBeGreaterThan(steps.indexOf(download));
		expect(scanner.with).toMatchObject({ mode: "pr", build: "false", "scanner-lint": "true", strict: "true" });
		expect(scanner["continue-on-error"] ?? false).toBe(false);
	});

	it("requires the production dependency audit and treats development advisories as nonblocking", () => {
		const audits = jobs.quality.steps;
		const production = audits.find(step => step.run === "pnpm audit --prod");
		expect(production).toBeDefined();
		expect(production["continue-on-error"] ?? false).toBe(false);
		expect(audits).toContainEqual(expect.objectContaining({ run: "pnpm audit --dev", "continue-on-error": true }));
	});
});
