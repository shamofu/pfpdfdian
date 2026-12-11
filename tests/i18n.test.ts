import { afterEach, describe, expect, it } from "vitest";
import { setLanguage, t } from "../src/i18n";

afterEach(() => setLanguage("en"));

describe("plugin messages", () => {
	it.each(["ja", "ja-JP", "JA-jp"])("uses Japanese for %s", locale => {
		setLanguage(locale);
		expect(t("Build PDF", "PDF をビルド")).toBe("PDF をビルド");
	});

	it.each(["en-US", "de", "", "javanese"])("uses English for %s", locale => {
		setLanguage(locale);
		expect(t("Build PDF", "PDF をビルド")).toBe("Build PDF");
	});

	it("interpolates fields in the selected language's order and preserves literal values", () => {
		setLanguage("ja");
		expect(t("{name}: {count}", "{count} 件（{name}）", { name: "$&{count}", count: 2 }))
			.toBe("2 件（$&{count}）");
	});

	// TypeScript checks the templates even when their language is inactive.
	it("requires matching fields and arguments", () => {
		// @ts-expect-error The Japanese translation omitted the name.
		t("Open {name}", "開く", { name: "A" });
		// @ts-expect-error Both translations need a value for name.
		t("Open {name}", "{name}を開く");
	});
});
