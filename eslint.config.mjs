import obsidianmd from "eslint-plugin-obsidianmd";

// The strict scanner in obsidianmd/obsidian-workflows v1.2.3 treats most
// recommended rules as advisory. Preserve rule options when changing severity.
function scannerSeverity(name, setting) {
	const [severity, ...options] = Array.isArray(setting) ? setting : [setting];
	if (name.startsWith("eslint-comments/") || (severity !== "error" && severity !== 2)) {
		return setting;
	}
	return ["warn", ...options];
}

const recommended = obsidianmd.configs.recommended.map((config) => {
	if (!config.rules) return config;
	return {
		...config,
		rules: Object.fromEntries(Object.entries(config.rules).map(([name, setting]) => [
			name, scannerSeverity(name, setting),
		])),
	};
});

export default [
	{ ignores: [".test-runtime/", ".cache/", "dist/", "scripts/", "tests/", "**/*.{mjs,mts}"] },
	...recommended,
	{ linterOptions: { reportUnusedDisableDirectives: "off", reportUnusedInlineConfigs: "off" } },
	{
		files: ["src/**/*.{js,jsx,ts,tsx}"],
		languageOptions: {
			parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
		},
		rules: {
			"eslint-comments/require-description": "error",
			"no-eval": "error",
			"no-implied-eval": "error",
			"no-unsanitized/method": "error",
			"no-unsanitized/property": "error",
			"obsidianmd/regex-lookbehind": "error",
			"obsidianmd/no-forbidden-elements": "error",
			"obsidianmd/settings-tab/no-manual-html-headings": "error",
			"obsidianmd/settings-tab/no-problematic-settings-headings": "error",
			"obsidianmd/sample-names": "error",
			"obsidianmd/no-sample-code": "error",
			"obsidianmd/platform": "error",
			"obsidianmd/no-plugin-as-component": "error",
			"obsidianmd/detach-leaves": "error",
			"obsidianmd/no-static-styles-assignment": "error",
			"obsidianmd/no-view-references-in-plugin": "error",
			"obsidianmd/no-unsupported-api": "error",
			"@typescript-eslint/no-unsafe-member-access": "warn",
			"@typescript-eslint/no-unsafe-assignment": "warn",
			"@typescript-eslint/no-unsafe-argument": "warn",
			"@typescript-eslint/no-unsafe-call": "warn",
			"@typescript-eslint/no-unsafe-return": "warn",
			"obsidianmd/commands/no-command-in-command-id": "warn",
			"obsidianmd/commands/no-plugin-id-in-command-id": "warn",
			"no-undef": "off",
			"@typescript-eslint/restrict-template-expressions": "off",
			"@typescript-eslint/no-base-to-string": "off",
			"import/no-unresolved": "off",
			"obsidianmd/validate-manifest": "off",
			"obsidianmd/validate-license": "off",
			"obsidianmd/ui/sentence-case": "off",
			"obsidianmd/ui/sentence-case-json": "off",
			"obsidianmd/ui/sentence-case-locale-module": "off",
		},
	},
];
