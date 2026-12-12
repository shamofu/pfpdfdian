export type MathRenderer = (
	tex: string,
	displayMode: boolean,
) => string | Promise<string>;

export type MermaidRenderer = (
	code: string,
	id: string,
) => string | Promise<string>;

export class LruCache<K, V> {
	private readonly map = new Map<K, V>();

	constructor(private readonly maxEntries: number = 256) {}

	get(key: K): V | undefined {
		const value = this.map.get(key);
		if (value === undefined) {
			return undefined;
		}
		this.map.delete(key);
		this.map.set(key, value);
		return value;
	}

	set(key: K, value: V): void {
		if (this.map.has(key)) {
			this.map.delete(key);
		} else if (this.map.size >= this.maxEntries) {
			const oldestKey = this.map.keys().next().value;
			if (oldestKey !== undefined) {
				this.map.delete(oldestKey);
			}
		}
		this.map.set(key, value);
	}

	clear(): void {
		this.map.clear();
	}

	get size(): number {
		return this.map.size;
	}
}

export interface PreviewRenderCache {
	math: LruCache<string, string>;
	mermaid: LruCache<string, string>;
}

export function createPreviewRenderCache(
	maxEntries = 256,
): PreviewRenderCache {
	return {
		math: new LruCache<string, string>(maxEntries),
		mermaid: new LruCache<string, string>(maxEntries),
	};
}

const implicitMathCaches = new WeakMap<MathRenderer, LruCache<string, string>>();
const implicitMermaidCaches = new WeakMap<
	MermaidRenderer,
	LruCache<string, string>
>();

export function getMathCache(
	renderer: MathRenderer,
	explicit?: PreviewRenderCache,
): LruCache<string, string> {
	if (explicit) {
		return explicit.math;
	}
	let cache = implicitMathCaches.get(renderer);
	if (!cache) {
		cache = new LruCache<string, string>(256);
		implicitMathCaches.set(renderer, cache);
	}
	return cache;
}

export function getMermaidCache(
	renderer: MermaidRenderer,
	explicit?: PreviewRenderCache,
): LruCache<string, string> {
	if (explicit) {
		return explicit.mermaid;
	}
	let cache = implicitMermaidCaches.get(renderer);
	if (!cache) {
		cache = new LruCache<string, string>(128);
		implicitMermaidCaches.set(renderer, cache);
	}
	return cache;
}
