import type { CompiledBlock, CompiledDocument } from "./markdownCompiler";

type BlockMetadata = Pick<CompiledBlock, "id" | "sourceFile" | "startLine" | "endLine">;

export type BlockPatchOp =
	| { type: "replace" | "insert"; index: number; block: CompiledBlock }
	| { type: "remove"; index: number }
	| ({ type: "metadata"; index: number } & BlockMetadata);

export type PreviewUpdatePlan =
	| { kind: "full" }
	| { kind: "patch"; ops: BlockPatchOp[] };

export type DiffablePreviewDocument = CompiledDocument & {
	effectiveShellHash?: string;
};

interface LcsPair {
	aIndex: number;
	bIndex: number;
}

/**
 * Computes Longest Common Subsequence index pairs matching equal block hashes.
 */
function computeHashLcs(
	a: readonly CompiledBlock[],
	b: readonly CompiledBlock[],
): LcsPair[] {
	const m = a.length;
	const n = b.length;
	if (m === 0 || n === 0) {
		return [];
	}

	const width = n + 1;
	const dp = new Int32Array((m + 1) * width);

	for (let i = m - 1; i >= 0; i--) {
		const rowOffset = i * width;
		const nextRowOffset = (i + 1) * width;
		const hashA = a[i].hash;
		for (let j = n - 1; j >= 0; j--) {
			if (hashA === b[j].hash) {
				dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
			} else {
				const down = dp[nextRowOffset + j];
				const right = dp[rowOffset + j + 1];
				dp[rowOffset + j] = down >= right ? down : right;
			}
		}
	}

	const pairs: LcsPair[] = [];
	let i = 0;
	let j = 0;
	while (i < m && j < n) {
		if (a[i].hash === b[j].hash) {
			pairs.push({ aIndex: i, bIndex: j });
			i++;
			j++;
		} else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
			i++;
		} else {
			j++;
		}
	}

	return pairs;
}

const MAX_LCS_CELLS = 250_000;

/**
 * Computes whether a preview update can be applied as an incremental DOM block
 * patch or requires a full iframe reload.
 *
 * Returns `{ kind: "patch", ops }` only when `effectiveShellHash` / `shellHash`
 * is unchanged and none of the edited, inserted, or removed blocks contain
 * `<script>` or `<style>` elements.
 */
export function computePreviewUpdatePlan(
	prev: DiffablePreviewDocument | null,
	next: DiffablePreviewDocument,
): PreviewUpdatePlan {
	if (!prev) {
		return { kind: "full" };
	}

	const prevShell = prev.effectiveShellHash ?? prev.shellHash;
	const nextShell = next.effectiveShellHash ?? next.shellHash;
	if (prevShell !== nextShell) {
		return { kind: "full" };
	}

	const prevBlocks = prev.blocks;
	const nextBlocks = next.blocks;
	const ops: BlockPatchOp[] = [];

	function updateMetadata(previous: CompiledBlock, index: number): void {
		const { id, sourceFile, startLine, endLine } = nextBlocks[index];
		if (
			previous.id !== id || previous.sourceFile !== sourceFile ||
			previous.startLine !== startLine || previous.endLine !== endLine
		) {
			ops.push({ type: "metadata", index, id, sourceFile, startLine, endLine });
		}
	}

	// Trim matching prefix
	let prefix = 0;
	while (
		prefix < prevBlocks.length &&
		prefix < nextBlocks.length &&
		prevBlocks[prefix].hash === nextBlocks[prefix].hash
	) {
		updateMetadata(prevBlocks[prefix], prefix);
		prefix++;
	}
	if (prefix === prevBlocks.length && prefix === nextBlocks.length) {
		return { kind: "patch", ops };
	}

	// Trim matching suffix
	let suffix = 0;
	while (
		suffix < prevBlocks.length - prefix &&
		suffix < nextBlocks.length - prefix &&
		prevBlocks[prevBlocks.length - 1 - suffix].hash ===
			nextBlocks[nextBlocks.length - 1 - suffix].hash
	) {
		suffix++;
	}

	const aMid = prevBlocks.slice(prefix, prevBlocks.length - suffix);
	const bMid = nextBlocks.slice(prefix, nextBlocks.length - suffix);

	if (aMid.length * bMid.length > MAX_LCS_CELLS) {
		return { kind: "full" };
	}

	const anchors = computeHashLcs(aMid, bMid);
	anchors.push({ aIndex: aMid.length, bIndex: bMid.length });

	let aCursor = 0;
	let bCursor = 0;
	let liveIndex = prefix;

	for (const anchor of anchors) {
		const removed = aMid.slice(aCursor, anchor.aIndex);
		const inserted = bMid.slice(bCursor, anchor.bIndex);

		// Any edited/inserted/removed block containing <script> or <style> requires full reload
		for (const blk of removed) {
			if (blk.hasScriptOrStyle) {
				return { kind: "full" };
			}
		}
		for (const blk of inserted) {
			if (blk.hasScriptOrStyle) {
				return { kind: "full" };
			}
		}

		const replaceCount = Math.min(removed.length, inserted.length);
		for (let k = 0; k < replaceCount; k++) {
			ops.push({
				type: "replace",
				index: liveIndex,
				block: inserted[k],
			});
			liveIndex++;
		}

		if (inserted.length > replaceCount) {
			for (let k = replaceCount; k < inserted.length; k++) {
				ops.push({
					type: "insert",
					index: liveIndex,
					block: inserted[k],
				});
				liveIndex++;
			}
		} else if (removed.length > replaceCount) {
			const removeCount = removed.length - replaceCount;
			for (let k = 0; k < removeCount; k++) {
				ops.push({
					type: "remove",
					index: liveIndex,
				});
			}
		}

		// Step past matched anchor (except the synthetic sentinel at the end)
		if (anchor.aIndex < aMid.length) {
			updateMetadata(aMid[anchor.aIndex], liveIndex);
			liveIndex++;
		}
		aCursor = anchor.aIndex + 1;
		bCursor = anchor.bIndex + 1;
	}

	for (let offset = suffix; offset > 0; offset--) {
		updateMetadata(prevBlocks[prevBlocks.length - offset], nextBlocks.length - offset);
	}

	return { kind: "patch", ops };
}
