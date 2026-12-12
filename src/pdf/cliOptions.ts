import { t } from "../i18n";

export interface ParsedCommand {
	command: string;
	baseArgs: string[];
}

/**
 * Tokenize a CLI command or argument string respecting single and double quotes
 * while preserving Windows path backslashes (only escaping quotes per Windows argv rules).
 */
export function tokenizeCommandLine(raw: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let hasToken = false;
	let quote: '"' | "'" | null = null;

	let i = 0;
	while (i < raw.length) {
		const ch = raw[i];

		if (quote === "'") {
			if (ch === "'") {
				quote = null;
			} else {
				current += ch;
			}
			i += 1;
			continue;
		}

		if (quote === '"') {
			if (ch === "\\") {
				let backslashes = 0;
				while (i < raw.length && raw[i] === "\\") {
					backslashes += 1;
					i += 1;
				}
				if (i < raw.length && raw[i] === '"') {
					current += "\\".repeat(Math.floor(backslashes / 2));
					if (backslashes % 2 === 1) {
						current += '"';
					} else {
						quote = null;
					}
					i += 1;
				} else {
					current += "\\".repeat(backslashes);
				}
				continue;
			}
			if (ch === '"') {
				quote = null;
				i += 1;
				continue;
			}
			current += ch;
			i += 1;
			continue;
		}

		if (/\s/.test(ch)) {
			if (hasToken) {
				tokens.push(current);
				current = "";
				hasToken = false;
			}
			i += 1;
			continue;
		}

		if (ch === '"' || ch === "'") {
			quote = ch;
			hasToken = true;
			i += 1;
			continue;
		}

		current += ch;
		hasToken = true;
		i += 1;
	}

	if (quote !== null) {
		throw new Error(t("Unclosed {quote} quote in command string", "コマンド内の引用符 {quote} が閉じていません。", { quote }));
	}

	if (hasToken) {
		tokens.push(current);
	}

	return tokens;
}

export function parseCommandString(raw: string): ParsedCommand {
	const tokens = tokenizeCommandLine(raw);
	if (tokens.length === 0 || tokens[0].length === 0) {
		throw new Error(t("pfpdf command string cannot be empty", "pfpdf コマンドを入力してください。"));
	}
	return {
		command: tokens[0],
		baseArgs: tokens.slice(1),
	};
}

const optionsWithValues = new Set([
	"--input", "--output", "--template", "--template-preset", "--title",
	"--logo", "--font-dir", "--browser-path", "--render-timeout-ms", "--log-level",
]);

type PfpdfOption =
	| { kind: "flag"; name: string }
	| { kind: "missing-value"; name: string }
	| { kind: "value"; name: string; value: string };

export function* readPfpdfOptions(args: readonly string[]): Generator<PfpdfOption, void> {
	for (let i = 0; i < args.length; i++) {
		const name = args[i];
		if (!optionsWithValues.has(name)) {
			yield { kind: "flag", name };
		} else if (i + 1 < args.length) {
			yield { kind: "value", name, value: args[++i] };
		} else {
			yield { kind: "missing-value", name };
		}
	}
}
