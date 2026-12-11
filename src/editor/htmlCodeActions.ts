import { scanHtmlDocument } from "./htmlContext";

export interface AutoCloseResult {
	insertText: string;
	cursorOffset: number;
	tagName: string;
}

export interface PairedRenameEdit {
	/** Start offset in `nextDoc` of the partner tag name to replace. */
	from: number;
	/** End offset in `nextDoc` of the partner tag name to replace. */
	to: number;
	/** New tag name to insert into the partner tag. */
	insert: string;
	/** Start offset in `prevDoc` of the partner tag name. */
	prevFrom: number;
	/** End offset in `prevDoc` of the partner tag name. */
	prevTo: number;
}

const VALID_TAG_NAME_RE = /^[a-zA-Z][a-zA-Z0-9-]*$/;

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Computes an HTML closing tag insertion right after the user has typed `>`.
 * `doc` is the document AFTER `>` was inserted, and `cursorAfterGt` is the offset immediately after `>`.
 */
export function computeAutoCloseTag(
	doc: string,
	cursorAfterGt: number,
): AutoCloseResult | null {
	if (cursorAfterGt <= 0 || cursorAfterGt > doc.length) {
		return null;
	}
	if (doc[cursorAfterGt - 1] !== ">") {
		return null;
	}

	const scan = scanHtmlDocument(doc);
	const openTag = scan.tags.find(
		(t) => t.kind === "open" && t.to === cursorAfterGt,
	);
	if (!openTag) {
		return null;
	}

	// Do not duplicate if matching closing tag already immediately follows cursor
	const afterCursor = doc.slice(cursorAfterGt);
	const immediateCloseRe = new RegExp(
		`^</${escapeRegExp(openTag.tagName)}[ \\t]*>`,
		"i",
	);
	if (immediateCloseRe.test(afterCursor)) {
		return null;
	}

	return {
		insertText: `</${openTag.tagName}>`,
		cursorOffset: cursorAfterGt,
		tagName: openTag.tagName,
	};
}

/**
 * Computes the mirrored edit for a paired HTML tag rename when the user edits
 * inside either the opening or closing tag name.
 */
export function computePairedTagRename(
	prevDoc: string,
	_nextDoc: string,
	changeFrom: number,
	changeTo: number,
	inserted: string,
): PairedRenameEdit | null {
	if (changeFrom < 0 || changeTo < changeFrom || changeTo > prevDoc.length) {
		return null;
	}

	// Reject multi-line or invalid-character insertions quickly
	if (/[\s<>/]/.test(inserted)) {
		return null;
	}

	const scan = scanHtmlDocument(prevDoc);
	const delta = inserted.length - (changeTo - changeFrom);

	for (const pair of scan.tagPairs) {
		// Edited inside the opening tag name
		if (changeFrom >= pair.open.nameFrom && changeTo <= pair.open.nameTo) {
			const relFrom = changeFrom - pair.open.nameFrom;
			const relTo = changeTo - pair.open.nameFrom;
			const newTagName =
				pair.open.tagName.slice(0, relFrom) +
				inserted +
				pair.open.tagName.slice(relTo);

			if (!VALID_TAG_NAME_RE.test(newTagName)) {
				return null;
			}
			if (newTagName === pair.close.tagName) {
				return null;
			}

			return {
				from: pair.close.nameFrom + delta,
				to: pair.close.nameTo + delta,
				insert: newTagName,
				prevFrom: pair.close.nameFrom,
				prevTo: pair.close.nameTo,
			};
		}

		// Edited inside the closing tag name
		if (changeFrom >= pair.close.nameFrom && changeTo <= pair.close.nameTo) {
			const relFrom = changeFrom - pair.close.nameFrom;
			const relTo = changeTo - pair.close.nameFrom;
			const newTagName =
				pair.close.tagName.slice(0, relFrom) +
				inserted +
				pair.close.tagName.slice(relTo);

			if (!VALID_TAG_NAME_RE.test(newTagName)) {
				return null;
			}
			if (newTagName === pair.open.tagName) {
				return null;
			}

			return {
				from: pair.open.nameFrom,
				to: pair.open.nameTo,
				insert: newTagName,
				prevFrom: pair.open.nameFrom,
				prevTo: pair.open.nameTo,
			};
		}
	}

	return null;
}
