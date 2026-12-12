import { describe, expect, it } from "vitest";
import { fnv1aHash } from "../../src/core/hash";

describe("fnv1aHash", () => {
	it("produces deterministic 64-bit hex hashes sensitive to small changes and Unicode", () => {
		const a1 = fnv1aHash("hello world");
		const a2 = fnv1aHash("hello world");
		const b = fnv1aHash("hello world!");
		const ja1 = fnv1aHash("日本語のドキュメント");
		const ja2 = fnv1aHash("日本語のドキュメン卜");

		expect(a1).toBe(a2);
		expect(a1).toMatch(/^[0-9a-f]{16}$/);
		expect(a1).not.toBe(b);
		expect(ja1).toMatch(/^[0-9a-f]{16}$/);
		expect(ja1).not.toBe(ja2);
	});
});
