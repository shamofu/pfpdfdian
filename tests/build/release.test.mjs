import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { runtimeFiles } from "../../scripts/e2e/artifact-identity.mjs";
import { validateRelease } from "../../scripts/validate-release.mjs";
import { tokenizeCommandLine } from "../../src/pdf/cliOptions";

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
	const testedFiles = runtimeFiles.map(file => `dist/${file}`).sort();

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
			expect(steps[0].run.trim()).toMatch(/(?:^| )pnpm test:e2e$/);
			expect(steps[0]["continue-on-error"] ?? false).toBe(false);
		}
		const diagnostics = actionStep(jobs.e2e, "actions/upload-artifact");
		expect(diagnostics.with.name).toContain("${{ matrix.os }}");
		expect(diagnostics.with.name).toContain("${{ matrix.obsidian }}");
	});

	it("requires the PDF cancellation model in Ubuntu quality checks and the runtime suite in both unit legs", () => {
		expect(jobs.quality["runs-on"]).toMatch(/^ubuntu-/);
		expect(jobs.quality.if).toBeUndefined();
		const modelGate = jobs.quality.steps.filter(step => step.run?.trim().endsWith("\npnpm run check:pdf-cancellation"));
		const runtimeGate = jobs.unit.steps.filter(step => step.run === "pnpm test");
		const desktopGate = jobs.e2e.steps.filter(step => step.run === "node scripts/check-pdf-cancellation.mjs --desktop-report .test-runtime/results/report.json");
		expect(jobs.unit.if).toBeUndefined();
		expect(jobs.e2e.if).toBeUndefined();
		for (const gate of [modelGate, runtimeGate, desktopGate]) {
			expect(gate).toHaveLength(1);
			expect(gate[0].if).toBeUndefined();
			expect(gate[0]["continue-on-error"] ?? false).toBe(false);
		}
		expect(modelGate[0]["timeout-minutes"]).toBeGreaterThan(0);
		const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
		expect(pkg.scripts["check:pdf-cancellation"]).toBe("node scripts/check-pdf-cancellation.mjs");
		expect(pkg.scripts.test).toBe("vitest run");
		expect(pkg.scripts["test:e2e"]).toBe("node scripts/e2e/ci.mjs");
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
		for (const job of [jobs.e2e, release.jobs.publish]) {
			expect(actionStep(job, "actions/download-artifact")?.with.path).toMatch(/^dist\/?$/);
		}
	});

	it("attests exactly the files tested by desktop E2E", () => {
		const subjects = release.jobs.publish.steps
			.filter(step => step.uses?.startsWith("actions/attest@"))
			.flatMap(step => step.with["subject-path"].split(/\r?\n/))
			.map(path => path.trim())
			.filter(Boolean);
		expect(subjects.sort()).toEqual(testedFiles);
	});

	it("publishes exactly the files tested by desktop E2E", () => {
		const commands = release.jobs.publish.steps
			.flatMap(step => step.run?.replace(/\\\r?\n/g, "").split(/\r?\n/) ?? [])
			.filter(line => /^\s*gh\s+release\s+create\s/.test(line));
		expect(commands).toHaveLength(1);
		const { positionals: [releaseTag, ...files] } = parseArgs({
			args: tokenizeCommandLine(commands[0]).slice(3),
			allowPositionals: true,
			options: {
				repo: { type: "string" },
				title: { type: "string" },
				"verify-tag": { type: "boolean" },
				"generate-notes": { type: "boolean" },
			},
		});
		expect(releaseTag).toBe("$GITHUB_REF_NAME");
		expect(files.sort()).toEqual(testedFiles);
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

	it.each(["--prod", "--dev"])("runs pnpm audit %s as an advisory check", (scope) => {
		expect(jobs.quality.steps).toContainEqual(expect.objectContaining({
			run: `pnpm audit ${scope}`,
			"continue-on-error": true,
		}));
	});
});
