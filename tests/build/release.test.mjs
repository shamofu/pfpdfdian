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
	const release = parse(readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8"));
	const actionStep = (job, action) => job.steps.find(step => step.uses?.startsWith(action + "@"));

	it("runs unit and desktop tests on Ubuntu and Windows, including the minimum Obsidian version on each", () => {
		const plugin = JSON.parse(readFileSync(new URL("../../manifest.json", import.meta.url), "utf8"));
		for (const job of [jobs.unit, jobs.e2e]) {
			expect(job.strategy["fail-fast"]).toBe(false);
			expect(job["runs-on"]).toBe("${{ matrix.runner }}");
			for (const [os, runner] of [["Ubuntu", /^ubuntu-/], ["Windows", /^windows-/]]) {
				const expected = { os, runner: expect.stringMatching(runner) };
				if (job === jobs.e2e) expected.obsidian = plugin.minAppVersion;
				expect(job.strategy.matrix.include).toContainEqual(expect.objectContaining(expected));
			}
		}
	});

	it("starts unit tests, E2E and quality checks as soon as the distribution is built", () => {
		expect(jobs.build.needs).toBeUndefined();
		for (const name of ["unit", "e2e", "quality"]) {
			expect([jobs[name].needs].flat(), name).toEqual(["build"]);
		}
	});

	it("requires the desktop test command on both runners and retains diagnostics for each", () => {
		const testSteps = jobs.e2e.steps.filter(step => step.run?.includes("pnpm test:e2e"));
		for (const os of ["Linux", "Windows"]) {
			const steps = testSteps.filter(step => !step.if || step.if === `runner.os == '${os}'`);
			expect(steps, os).toHaveLength(1);
			expect(steps[0]["continue-on-error"] ?? false).toBe(false);
		}
		const diagnostics = actionStep(jobs.e2e, "actions/upload-artifact");
		expect(diagnostics.with.name).toContain("${{ matrix.os }}");
		expect(diagnostics.with.name).toContain("${{ matrix.obsidian }}");
	});

	it("requires every matrix leg and quality checks before calling the release workflow on a tag", () => {
		expect(jobs.release.uses).toBe("./.github/workflows/release.yml");
		expect(new Set(jobs.release.needs)).toEqual(new Set(["unit", "e2e", "quality"]));
		expect(jobs.release.if).toBe("github.ref_type == 'tag'");
		for (const name of ["build", "unit", "e2e", "quality"]) {
			expect(jobs[name]["continue-on-error"] ?? false, name).toBe(false);
		}
	});

	it("publishes only tag pushes after a successful rebuild and verifies the published files", () => {
		expect(Object.keys(release.on)).toEqual(["workflow_call"]);
		expect([release.jobs.publish.needs].flat()).toEqual(["reproduce"]);
		expect(release.jobs.reproduce["continue-on-error"] ?? false).toBe(false);
		expect(release.jobs.publish.if).toBe("github.event_name == 'push' && github.ref_type == 'tag'");
		expect([release.jobs.verify.needs].flat()).toEqual(["publish"]);
	});

	it("scans, tests and publishes the artifact uploaded by the Linux build", () => {
		const upload = actionStep(jobs.build, "actions/upload-artifact");
		expect(upload?.with.name).toBeTruthy();
		for (const job of [jobs.unit, jobs.quality, jobs.e2e]) {
			expect(actionStep(job, "actions/download-artifact")?.with.name).toBe(upload.with.name);
		}
		expect(jobs.release.with["candidate-name"]).toBe(upload.with.name);
		expect(release.on.workflow_call.inputs["candidate-name"].required).toBe(true);
		for (const job of [release.jobs.reproduce, release.jobs.publish, release.jobs.verify]) {
			expect(actionStep(job, "actions/download-artifact")?.with.name).toBe("${{ inputs.candidate-name }}");
		}
	});

	it("runs the strict Obsidian scanner after downloading the candidate to dist", () => {
		const { steps } = jobs.quality;
		const download = actionStep(jobs.quality, "actions/download-artifact");
		const scanner = actionStep(jobs.quality, "obsidianmd/obsidian-workflows");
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
