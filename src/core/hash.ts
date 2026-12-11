const FNV64_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV64_PRIME = 0x100000001b3n;
const FNV64_MASK = 0xffffffffffffffffn;

/**
 * Computes a deterministic 64-bit FNV-1a hash encoded as a 16-character
 * lowercase hexadecimal string.
 */
export function fnv1aHash(input: string): string {
	let hash = FNV64_OFFSET_BASIS;
	for (let i = 0; i < input.length; i++) {
		const code = input.charCodeAt(i);
		hash ^= BigInt(code & 0xff);
		hash = (hash * FNV64_PRIME) & FNV64_MASK;
		hash ^= BigInt((code >>> 8) & 0xff);
		hash = (hash * FNV64_PRIME) & FNV64_MASK;
	}
	return hash.toString(16).padStart(16, "0");
}
