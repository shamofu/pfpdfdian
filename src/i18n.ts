type Fields<S extends string> = S extends `${string}{${infer Key}}${infer Tail}` ? Exclude<Key, ""> | Fields<Tail> : never;
type Values<K extends string> = Record<K, string | number>;
type DifferentFields<A, B> = Exclude<A, B> | Exclude<B, A>;

let japanese = false;

export function setLanguage(language: string): void {
	japanese = /^ja(?:-|$)/i.test(language);
}

/** Both versions must name the same fields, even when their word order differs. */
export function t<const En extends string, const Ja extends string>(
	en: En,
	ja: Ja,
	...args: [DifferentFields<Fields<En>, Fields<Ja>>] extends [never]
		? [Fields<En>] extends [never] ? [] : [values: Values<Fields<En>>]
		: [mismatchedFields: never]
): string;
export function t(en: string, ja: string, values?: Values<string>): string {
	const message = japanese ? ja : en;
	return values ? message.replace(/\{(\w+)\}/g, (token, key: string) => String(values[key] ?? token)) : message;
}
