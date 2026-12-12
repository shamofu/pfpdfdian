import { describe, expect, it } from "vitest";
import { computePreviewUpdatePlan } from "../../src/preview/blockDiff";
import type {
	CompiledBlock,
	CompiledDocument,
} from "../../src/preview/markdownCompiler";

function makeBlock(
	id: string,
	html: string,
	opts: { hasScriptOrStyle?: boolean; startLine?: number; hash?: string } = {},
): CompiledBlock {
	const line = opts.startLine ?? 1;
	return {
		id,
		sourceFile: "note.md",
		startLine: line,
		endLine: line,
		html,
		hash: opts.hash ?? `hash:${html}`,
		hasScriptOrStyle: opts.hasScriptOrStyle ?? false,
	};
}

function makeDoc(
	blocks: CompiledBlock[],
	shellHash = "shell-1",
): CompiledDocument {
	return {
		shellHash,
		headerHtml: "",
		blocks,
		footerHtml: "",
		templateCss: "",
		pageSize: "A4",
		dir: "auto",
		lang: "ja",
		title: "Test",
		diagnostics: [],
		hasScripts: blocks.some((b) => b.hasScriptOrStyle),
	};
}

describe("computePreviewUpdatePlan", () => {
	it("returns full reload when prev is null or shellHash changes", () => {
		const doc1 = makeDoc([makeBlock("b0", "<p>A</p>")], "shell-1");
		const doc2 = makeDoc([makeBlock("b0", "<p>A</p>")], "shell-2");

		expect(computePreviewUpdatePlan(null, doc1)).toEqual({ kind: "full" });
		expect(computePreviewUpdatePlan(doc1, doc2)).toEqual({ kind: "full" });
	});

	it("returns a single replace patch op on a plain paragraph edit when shellHash is unchanged", () => {
		const prev = makeDoc([
			makeBlock("b0", "<p>One</p>", { startLine: 1 }),
			makeBlock("b1", "<p>Two</p>", { startLine: 3 }),
			makeBlock("b2", "<script>keepState()</script>", {
				startLine: 5,
				hasScriptOrStyle: true,
			}),
		]);
		const next = makeDoc([
			makeBlock("b0", "<p>One</p>", { startLine: 1 }),
			makeBlock("b1", "<p>Two edited</p>", { startLine: 3 }),
			makeBlock("b2", "<script>keepState()</script>", {
				startLine: 5,
				hasScriptOrStyle: true,
			}),
		]);

		const plan = computePreviewUpdatePlan(prev, next);
		expect(plan.kind).toBe("patch");
		if (plan.kind === "patch") {
			expect(plan.ops).toHaveLength(1);
			expect(plan.ops[0]).toEqual({
				type: "replace",
				index: 1,
				block: next.blocks[1],
			});
		}
	});

	it("returns full reload when an edited, inserted, or removed block has hasScriptOrStyle: true", () => {
		const prev = makeDoc([
			makeBlock("b0", "<p>Intro</p>"),
			makeBlock("b1", "<style>p { color: red; }</style>", {
				hasScriptOrStyle: true,
			}),
		]);
		const nextEditedStyle = makeDoc([
			makeBlock("b0", "<p>Intro</p>"),
			makeBlock("b1", "<style>p { color: blue; }</style>", {
				hasScriptOrStyle: true,
			}),
		]);
		expect(computePreviewUpdatePlan(prev, nextEditedStyle)).toEqual({
			kind: "full",
		});

		const nextAddedScript = makeDoc([
			makeBlock("b0", "<p>Intro</p>"),
			makeBlock("b1", "<style>p { color: red; }</style>", {
				hasScriptOrStyle: true,
			}),
			makeBlock("b2", "<script>run()</script>", { hasScriptOrStyle: true }),
		]);
		expect(computePreviewUpdatePlan(prev, nextAddedScript)).toEqual({
			kind: "full",
		});
		expect(computePreviewUpdatePlan(nextAddedScript, prev)).toEqual({ kind: "full" });
	});

	it("updates the surviving suffix at its final index after an insertion or deletion", () => {
		const prev = makeDoc([
			makeBlock("b0", "<p>A</p>", { startLine: 1 }),
			makeBlock("b1", "<p>C</p>", { startLine: 3 }),
		]);
		const inserted = makeDoc([
			makeBlock("b0", "<p>A</p>", { startLine: 1 }),
			makeBlock("b1", "<p>B</p>", { startLine: 3 }),
			makeBlock("b2", "<p>C</p>", { startLine: 5 }),
		]);

		const insertPlan = computePreviewUpdatePlan(prev, inserted);
		expect(insertPlan).toEqual({
			kind: "patch",
			ops: [
				{ type: "insert", index: 1, block: inserted.blocks[1] },
				{ type: "metadata", index: 2, id: "b2", sourceFile: "note.md", startLine: 5, endLine: 5 },
			],
		});

		const removedPlan = computePreviewUpdatePlan(inserted, prev);
		expect(removedPlan).toEqual({
			kind: "patch",
			ops: [
				{ type: "remove", index: 1 },
				{ type: "metadata", index: 1, id: "b1", sourceFile: "note.md", startLine: 3, endLine: 3 },
			],
		});
	});

	it("patches source changes independently of content and skips unchanged blocks", () => {
		const block = makeBlock("b0", "<p>A</p>");
		const prev = makeDoc([block]);
		expect(computePreviewUpdatePlan(prev, makeDoc([{ ...block }]))).toEqual({ kind: "patch", ops: [] });
		for (const change of [{ sourceFile: "renamed.md" }, { id: "other" }, { endLine: 2 }, { startLine: 2, endLine: 2 }]) {
			const next = makeDoc([{ ...block, ...change }]);
			expect(computePreviewUpdatePlan(prev, next)).toEqual({
				kind: "patch",
				ops: [{ type: "metadata", index: 0, id: "b0", sourceFile: "note.md", startLine: 1, endLine: 1, ...change }],
			});
		}
	});

	it("keeps a matching block between two edits and updates its source after the insertion", () => {
		const retained = makeBlock("b0", "<input>", { startLine: 1 });
		const prev = makeDoc([retained, makeBlock("b1", "Before")]);
		const next = makeDoc([
			makeBlock("b0", "Intro"),
			{ ...retained, id: "b1", startLine: 3, endLine: 3 },
			makeBlock("b2", "After", { startLine: 5 }),
		]);
		const plan = computePreviewUpdatePlan(prev, next);
		expect(plan.kind).toBe("patch");
		if (plan.kind !== "patch") return;
		expect(plan.ops).toHaveLength(3);
		expect(plan.ops).toContainEqual({ type: "insert", index: 0, block: next.blocks[0] });
		expect(plan.ops).toContainEqual({
			type: "metadata", index: 1, id: "b1", sourceFile: "note.md", startLine: 3, endLine: 3,
		});
		expect(plan.ops).toContainEqual({ type: "replace", index: 2, block: next.blocks[2] });
	});

	it("returns full reload when effectiveShellHash differs even if base shellHash matches", () => {
		const prev = {
			...makeDoc([makeBlock("b0", "<p>A</p>")], "shell-1"),
			effectiveShellHash: "eff-1",
		};
		const next = {
			...makeDoc([makeBlock("b0", "<p>A</p>")], "shell-1"),
			effectiveShellHash: "eff-2",
		};
		expect(computePreviewUpdatePlan(prev, next)).toEqual({ kind: "full" });
	});
});
