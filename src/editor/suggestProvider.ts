import { t } from "../i18n";
import type { BibEntry } from "../core/bibtex";
import type { CursorContext } from "./htmlContext";
import { DOCS_AS_CODE_SNIPPETS } from "./htmlSnippets";
import { GLOBAL_HTML_ATTRS, HTML_TAG_SPECS, TAG_SPECIFIC_ATTRS } from "./htmlData";
import { PFPDF_FM_KEY_SPECS } from "./frontmatterCompletionData";
import { VOID_HTML_TAGS } from "./htmlTagParser";

export type SuggestionKind =
	| "html-tag"
	| "html-snippet"
	| "html-close-tag"
	| "html-attr"
	| "html-attr-value"
	| "frontmatter-key"
	| "frontmatter-value"
	| "citation";

export interface SuggestionCandidate {
	id: string;
	kind: SuggestionKind;
	label: string;
	detail: string;
	/** Replacement text with optional `$0` cursor placeholder. */
	insertText: string;
	replaceFrom: number;
	replaceTo: number;
	score: number;
}

export interface SuggestionDeps {
	bibEntries?: readonly BibEntry[];
}

export interface ResolvedSnippetInsertion {
	text: string;
	cursorOffset: number;
}

export function resolveSnippetInsertion(
	insertText: string,
): ResolvedSnippetInsertion {
	const markerIndex = insertText.indexOf("$0");
	if (markerIndex === -1) {
		return { text: insertText, cursorOffset: insertText.length };
	}
	return {
		text: insertText.slice(0, markerIndex) + insertText.slice(markerIndex + 2),
		cursorOffset: markerIndex,
	};
}

/**
 * Scores a candidate string against a user prefix:
 * - Exact match: 1000
 * - Case-insensitive prefix match: 700..900
 * - Case-insensitive substring match: 500..650
 * - Fuzzy subsequence match (e.g. `sc` -> `section`): 200..450
 * - No match: -1
 */
function scoreMatch(candidate: string, prefix: string): number {
	if (prefix.length === 0) {
		return 500;
	}
	const c = candidate.toLowerCase();
	const p = prefix.toLowerCase();

	if (c === p) {
		return 1000;
	}
	if (c.startsWith(p)) {
		return 850 - Math.min(150, c.length - p.length);
	}
	const subIdx = c.indexOf(p);
	if (subIdx !== -1) {
		return 600 - Math.min(100, subIdx * 10 + (c.length - p.length));
	}

	// Fuzzy ordered subsequence match
	let qi = 0;
	let consecutive = 0;
	let bonus = 0;
	let firstMatch = -1;
	for (let i = 0; i < c.length && qi < p.length; i++) {
		if (c[i] === p[qi]) {
			if (firstMatch === -1) firstMatch = i;
			if (i === 0) bonus += 40;
			consecutive++;
			bonus += consecutive * 15;
			qi++;
		} else {
			consecutive = 0;
		}
	}
	if (qi === p.length) {
		return 300 + bonus - Math.min(100, firstMatch * 10 + c.length);
	}
	return -1;
}

const POPULAR_OPEN_TAGS = new Set([
	"div",
	"span",
	"section",
	"script",
	"style",
	"canvas",
	"svg",
	"figure",
	"table",
	"p",
	"img",
	"details",
	"br",
	"hr",
]);

function formatTagInsert(tagName: string): string {
	if (VOID_HTML_TAGS.has(tagName.toLowerCase())) {
		if (tagName === "img") return '<img src="$0" alt="">';
		if (tagName === "link") return '<link rel="stylesheet" href="$0">';
		if (tagName === "input") return '<input type="$0">';
		return `<${tagName}>$0`;
	}
	return `<${tagName}>$0</${tagName}>`;
}

function formatBibDetail(entry: BibEntry): string {
	const parts: string[] = [];
	if (entry.author) parts.push(entry.author);
	if (entry.year) parts.push(`(${entry.year})`);
	if (entry.title) parts.push(`— ${entry.title}`);
	return parts.length > 0 ? parts.join(" ") : entry.type;
}

export function buildSuggestionsForContext(
	ctx: CursorContext,
	deps?: SuggestionDeps,
): SuggestionCandidate[] {
	switch (ctx.kind) {
		case "html-tag-open": {
			const items: SuggestionCandidate[] = [];

			for (const tag of HTML_TAG_SPECS) {
				const match = scoreMatch(tag.name, ctx.prefix);
				if (match < 0) continue;
				const popularityBoost =
					ctx.prefix.length === 0 && POPULAR_OPEN_TAGS.has(tag.name) ? 80 : 0;
				items.push({
					id: `tag:${tag.name}`,
					kind: "html-tag",
					label: `<${tag.name}>`,
					detail: tag.description(),
					insertText: formatTagInsert(tag.name),
					replaceFrom: ctx.replaceFrom,
					replaceTo: ctx.replaceTo,
					score: match + popularityBoost,
				});
			}

			for (const snippet of DOCS_AS_CODE_SNIPPETS) {
				const match = scoreMatch(snippet.triggerPrefix, ctx.prefix);
				if (match < 0) continue;
				const boost = ctx.prefix.length === 0 ? 100 : 10;
				items.push({
					id: `snippet:${snippet.id}`,
					kind: "html-snippet",
					label: snippet.label,
					detail: snippet.description(),
					insertText: snippet.insertText,
					replaceFrom: ctx.replaceFrom,
					replaceTo: ctx.replaceTo,
					score: match + boost,
				});
			}

			items.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
			return items;
		}

		case "html-tag-close": {
			const items: SuggestionCandidate[] = [];
			const seen = new Set<string>();
			let rank = 0;

			for (const tagName of ctx.openTagStack) {
				const lower = tagName.toLowerCase();
				if (seen.has(lower)) continue;
				seen.add(lower);

				const match = scoreMatch(tagName, ctx.prefix);
				if (match < 0) {
					rank++;
					continue;
				}
				items.push({
					id: `close:${tagName}`,
					kind: "html-close-tag",
					label: `</${tagName}>`,
					detail:
						rank === 0 ? t("Close innermost open tag", "一番内側のタグを閉じる") : t("Close open ancestor tag", "外側のタグを閉じる"),
					insertText: `</${tagName}>$0`,
					replaceFrom: ctx.replaceFrom,
					replaceTo: ctx.replaceTo,
					score: 2000 - rank * 100 + match,
				});
				rank++;
			}

			items.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
			return items;
		}

		case "html-tag-attr": {
			const existing = new Set(ctx.existingAttrs.map((a) => a.toLowerCase()));
			const specific = TAG_SPECIFIC_ATTRS[ctx.tagName.toLowerCase()] ?? [];
			const seen = new Set<string>();
			const items: SuggestionCandidate[] = [];

			const addAttr = (
				attr: (typeof GLOBAL_HTML_ATTRS)[number],
				isSpecific: boolean,
			) => {
				const lower = attr.name.toLowerCase();
				if (seen.has(lower) || existing.has(lower)) return;
				const match = scoreMatch(attr.name, ctx.prefix);
				if (match < 0) return;
				seen.add(lower);

				const insertText = attr.boolean
					? `${attr.name}$0`
					: attr.name.endsWith("-")
						? `${attr.name}$0=""`
						: `${attr.name}="$0"`;

				items.push({
					id: `attr:${attr.name}`,
					kind: "html-attr",
					label: attr.name,
					detail: attr.description(),
					insertText,
					replaceFrom: ctx.replaceFrom,
					replaceTo: ctx.replaceTo,
					score: match + (isSpecific ? 300 : 0),
				});
			};

			for (const attr of specific) addAttr(attr, true);
			for (const attr of GLOBAL_HTML_ATTRS) addAttr(attr, false);

			items.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
			return items;
		}

		case "html-attr-value": {
			const specific = TAG_SPECIFIC_ATTRS[ctx.tagName.toLowerCase()] ?? [];
			const spec =
				specific.find((a) => a.name.toLowerCase() === ctx.attrName) ??
				GLOBAL_HTML_ATTRS.find((a) => a.name.toLowerCase() === ctx.attrName);

			if (!spec?.values || spec.values.length === 0) {
				return [];
			}

			const items: SuggestionCandidate[] = [];
			for (const value of spec.values) {
				const match = scoreMatch(value, ctx.prefix);
				if (match < 0) continue;
				const insertText =
					ctx.quote === "" ? `"${value}"$0` : `${value}$0`;
				items.push({
					id: `attrval:${ctx.attrName}:${value}`,
					kind: "html-attr-value",
					label: value,
					detail: t("{attribute} value", "{attribute} の値", { attribute: ctx.attrName }),
					insertText,
					replaceFrom: ctx.replaceFrom,
					replaceTo: ctx.replaceTo,
					score: match,
				});
			}

			items.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
			return items;
		}

		case "frontmatter-key": {
			const existing = new Set(ctx.existingKeys);
			const items: SuggestionCandidate[] = [];

			for (const spec of PFPDF_FM_KEY_SPECS) {
				if (existing.has(spec.key) && spec.key !== ctx.prefix) continue;
				const match = scoreMatch(spec.key, ctx.prefix);
				if (match < 0) continue;

				items.push({
					id: `fm-key:${spec.key}`,
					kind: "frontmatter-key",
					label: spec.key,
					detail: spec.description(),
					insertText: `${spec.key}: $0`,
					replaceFrom: ctx.replaceFrom,
					replaceTo: ctx.replaceTo,
					score: match,
				});
			}

			items.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
			return items;
		}

		case "frontmatter-value": {
			const spec = PFPDF_FM_KEY_SPECS.find((s) => s.key === ctx.key);
			if (!spec?.enumValues || spec.enumValues.length === 0) {
				return [];
			}

			const items: SuggestionCandidate[] = [];
			for (const value of spec.enumValues) {
				const match = scoreMatch(value, ctx.prefix);
				if (match < 0) continue;
				const leading = ctx.needsLeadingSpace ? " " : "";
				items.push({
					id: `fm-val:${ctx.key}:${value}`,
					kind: "frontmatter-value",
					label: value,
					detail:
						spec.defaultValue === value
							? t("{key} (default)", "{key} の既定値", { key: spec.key })
							: t("{key} option", "{key} の選択肢", { key: spec.key }),
					insertText: `${leading}${value}$0`,
					replaceFrom: ctx.replaceFrom,
					replaceTo: ctx.replaceTo,
					score: match + (spec.defaultValue === value && ctx.prefix === "" ? 20 : 0),
				});
			}

			items.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
			return items;
		}

		case "citation": {
			const entries = deps?.bibEntries ?? [];
			const existing = new Set(ctx.existingKeys);
			const items: SuggestionCandidate[] = [];

			for (const entry of entries) {
				if (existing.has(entry.key)) continue;

				const keyScore = scoreMatch(entry.key, ctx.prefix);
				const titleScore = entry.title
					? Math.floor(scoreMatch(entry.title, ctx.prefix) * 0.6)
					: -1;
				const authorScore = entry.author
					? Math.floor(scoreMatch(entry.author, ctx.prefix) * 0.6)
					: -1;
				const bestScore = Math.max(keyScore, titleScore, authorScore);
				if (bestScore < 0) continue;

				items.push({
					id: `cite:${entry.key}`,
					kind: "citation",
					label: entry.key,
					detail: formatBibDetail(entry),
					insertText: `${entry.key}$0`,
					replaceFrom: ctx.replaceFrom,
					replaceTo: ctx.replaceTo,
					score: keyScore >= 0 ? keyScore + 200 : bestScore,
				});
			}

			items.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
			return items;
		}

		case "script-block":
		case "style-block":
		case "markdown":
			return [];
	}
}
