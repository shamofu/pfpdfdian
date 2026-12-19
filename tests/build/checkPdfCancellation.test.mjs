import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { assertDesktopChecks, assertTestsCompleted, assertTlcCompleted } from "../../scripts/check-pdf-cancellation.mjs";

const checker = fileURLToPath(new URL("../../scripts/check-pdf-cancellation.mjs", import.meta.url));
const success = "Model checking completed. No error has been found.";
const stats = "8 states generated, 4 distinct states found, 0 states left on queue.";
const coverage = [
	...["LoseInstallation", "RecoverSamePath", "PressCancel", "RequestAgain", "PrepareOutputAndStart"]
		.map(name => `<${name} line 1, col 1 to line 1, col 2 of module PdfBuildCancellation>: 1:2`),
	...["NoStartAfterLoss", "NoStartAfterCancel", "CancelIsNotBuild", "OwnsPendingRequest", "OnlyInterruptedRequestsDrop"]
		.map(name => `<${name} line 1, col 1 to line 1, col 2 of module PdfBuildCancellation>`),
].join("\n");
const complete = [success, coverage, stats].join("\n");

describe("PDF cancellation checker", () => {
	it.each([
		["", /Set TLA2TOOLS/],
		[checker, /SHA-256 mismatch/],
	])("rejects a missing or incorrect TLC JAR (%s) before running Java", (jar, message) => {
		const result = spawnSync(process.execPath, [checker, "--tlc-only"], {
			env: { ...process.env, TLA2TOOLS: jar, JAVA: process.execPath },
			encoding: "utf8",
		});
		expect(result.status).toBe(1);
		expect(result.stderr).toMatch(message);
	});

	it.each(["\n", "\r\n"])("accepts a successful TLC run with newline %j", (newline) => {
		expect(() => assertTlcCompleted(0, complete.replaceAll("\n", newline))).not.toThrow();
	});

	it.each([
		["a nonzero exit", 12, complete],
		["a terminated process", null, complete],
		["a missing completion message", 0, complete.replace(success, "")],
		["missing state counts", 0, complete.replace(stats, "")],
		["no reachable states", 0, complete.replace("4 distinct", "0 distinct")],
		["states left to check", 0, complete.replace("0 states left", "2 states left")],
		["missing invariant coverage", 0, complete.replace("NoStartAfterLoss", "AnotherRule")],
		["a disabled cancel action", 0, complete.replace("PressCancel", "AnotherAction")],
		["an unreachable retry", 0, complete.replace(/(<RequestAgain .*>): 1:2/, "$1: 0:0")],
	])("rejects %s", (_scenario, status, stdout) => {
		expect(() => assertTlcCompleted(status, stdout)).toThrow();
	});

	it("requires every focused implementation test to run", () => {
		const report = { success: true, numPassedTests: 2, numTotalTests: 2 };
		expect(() => assertTestsCompleted(report)).not.toThrow();
		expect(() => assertTestsCompleted({ ...report, numPassedTests: 1 })).toThrow();
		expect(() => assertTestsCompleted({ success: true, numPassedTests: 0, numTotalTests: 0 })).toThrow();
	});

	it("requires both automatic and toolbar cancellation in the desktop report", () => {
		const automatic = { "pfpdf-required": { passed: true } };
		const toolbar = { "pending-pdf-cancellation": { passed: true } };
		expect(() => assertDesktopChecks({ checks: { ...automatic, ...toolbar } })).not.toThrow();
		expect(() => assertDesktopChecks({ checks: automatic })).toThrow(/pending-pdf-cancellation/);
		expect(() => assertDesktopChecks({ checks: toolbar })).toThrow(/pfpdf-required/);
		expect(() => assertDesktopChecks({ checks: { ...toolbar, "pfpdf-required": { passed: false } } })).toThrow(/pfpdf-required/);
	});
});
