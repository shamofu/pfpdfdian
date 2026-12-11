// Plugin stylesheet rules from obsidianmd/obsidian-workflows v1.2.3.
export default {
	plugins: ["stylelint-no-unsupported-browser-features"],
	ignoreDisables: true,
	defaultSeverity: "warning",
	rules: {
		"function-url-scheme-disallowed-list": [["http", "https", "file"], { severity: "error" }],
		"function-url-scheme-allowed-list": [["data"], { severity: "error" }],
		"declaration-no-important": true,
		"color-named": "never",
		"declaration-block-no-duplicate-properties": true,
		"plugin/no-unsupported-browser-features": [true, {
			browsers: ["electron >= 39"],
			ignore: ["css-nesting", "css-cascade-layers"],
		}],
		"selector-pseudo-class-disallowed-list": ["has"],
		"selector-pseudo-class-no-unknown": [true, { ignorePseudoClasses: ["global", "local"] }],
		"selector-pseudo-element-no-unknown": true,
		"selector-type-no-unknown": true,
		"at-rule-no-unknown": [true, { ignoreAtRules: ["layer", "property", "container"] }],
		"unit-no-unknown": true,
		"property-disallowed-list": ["all"],
	},
};
