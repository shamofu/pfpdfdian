export interface HighlightToken {
	from: number;
	to: number;
	tokenClass: string;
}

export function isDigit(ch: string | undefined): boolean {
	if (!ch) return false;
	const code = ch.charCodeAt(0);
	return code >= 48 && code <= 57;
}
