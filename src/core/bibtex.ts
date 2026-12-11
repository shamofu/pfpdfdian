export interface BibEntry {
	key: string;
	type: string;
	fields: Record<string, string>;
	title?: string;
	author?: string;
	year?: string;
	venue?: string;
	/** 1-based line number of the `@type{key` declaration. */
	line: number;
}

class BibScanner {
	private pos = 0;
	private line = 1;
	private readonly len: number;

	constructor(private readonly src: string) {
		this.len = src.length;
	}

	eof(): boolean {
		return this.pos >= this.len;
	}

	peek(): string {
		return this.src[this.pos] ?? "";
	}

	currentLine(): number {
		return this.line;
	}

	next(): string {
		const ch = this.src[this.pos++] ?? "";
		if (ch === "\n") {
			this.line++;
		}
		return ch;
	}

	skipWhitespaceAndComments(): void {
		while (!this.eof()) {
			const ch = this.peek();
			if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
				this.next();
			} else if (ch === "%") {
				while (!this.eof() && this.peek() !== "\n") {
					this.next();
				}
			} else {
				break;
			}
		}
	}

	readIdentifier(): string {
		let out = "";
		while (!this.eof()) {
			const ch = this.peek();
			if (/[A-Za-z0-9_:\-./+]/.test(ch)) {
				out += this.next();
			} else {
				break;
			}
		}
		return out;
	}

	readEntryKey(closeDelim: string): string {
		let out = "";
		while (!this.eof()) {
			const ch = this.peek();
			if (
				ch === "," ||
				ch === closeDelim ||
				ch === " " ||
				ch === "\t" ||
				ch === "\r" ||
				ch === "\n"
			) {
				break;
			}
			out += this.next();
		}
		return out;
	}

	readBracedRaw(): string {
		// Assumes opening '{' has not been consumed yet
		if (this.peek() !== "{") {
			return "";
		}
		this.next();
		let depth = 1;
		let out = "";
		while (!this.eof() && depth > 0) {
			const ch = this.next();
			if (ch === "\\" && !this.eof()) {
				const escaped = this.next();
				out += ch + escaped;
				continue;
			}
			if (ch === "{") {
				depth++;
				out += ch;
			} else if (ch === "}") {
				depth--;
				if (depth > 0) {
					out += ch;
				}
			} else {
				out += ch;
			}
		}
		return out;
	}

	readQuotedRaw(): string {
		// Assumes opening '"' has not been consumed yet
		if (this.peek() !== '"') {
			return "";
		}
		this.next();
		let braceDepth = 0;
		let out = "";
		while (!this.eof()) {
			const ch = this.next();
			if (ch === "\\" && !this.eof()) {
				const escaped = this.next();
				out += escaped === '"' ? '"' : ch + escaped;
				continue;
			}
			if (ch === "{") {
				braceDepth++;
				out += ch;
			} else if (ch === "}") {
				if (braceDepth > 0) {
					braceDepth--;
				}
				out += ch;
			} else if (ch === '"' && braceDepth === 0) {
				break;
			} else {
				out += ch;
			}
		}
		return out;
	}

	skipBalancedBlock(openDelim: string, closeDelim: string): void {
		if (this.peek() !== openDelim) {
			return;
		}
		this.next();
		let depth = 1;
		while (!this.eof() && depth > 0) {
			const ch = this.next();
			if (ch === "\\" && !this.eof()) {
				this.next();
				continue;
			}
			if (ch === openDelim) {
				depth++;
			} else if (ch === closeDelim) {
				depth--;
			}
		}
	}

	readValueAtom(
		closeDelim: string,
		macros: Map<string, string>,
	): string | null {
		this.skipWhitespaceAndComments();
		if (this.eof()) {
			return null;
		}
		const ch = this.peek();
		if (ch === "{") {
			return this.readBracedRaw();
		}
		if (ch === '"') {
			return this.readQuotedRaw();
		}
		let token = "";
		while (!this.eof()) {
			const c = this.peek();
			if (
				c === "," ||
				c === "#" ||
				c === closeDelim ||
				c === " " ||
				c === "\t" ||
				c === "\r" ||
				c === "\n"
			) {
				break;
			}
			token += this.next();
		}
		if (token.length === 0) {
			return null;
		}
		const macroVal = macros.get(token.toLowerCase());
		return macroVal !== undefined ? macroVal : token;
	}

	readFieldValue(closeDelim: string, macros: Map<string, string>): string {
		const parts: string[] = [];
		const first = this.readValueAtom(closeDelim, macros);
		if (first !== null) {
			parts.push(first);
		}
		while (!this.eof()) {
			this.skipWhitespaceAndComments();
			if (this.peek() === "#") {
				this.next();
				const nextPart = this.readValueAtom(closeDelim, macros);
				if (nextPart !== null) {
					parts.push(nextPart);
				}
			} else {
				break;
			}
		}
		return cleanBibValue(parts.join(""));
	}
}

function cleanBibValue(raw: string): string {
	let out = "";
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (ch === "\\" && i + 1 < raw.length) {
			const next = raw[i + 1];
			if (next === "{" || next === "}" || next === "%" || next === "&") {
				out += next;
				i++;
				continue;
			}
		}
		if (ch === "{" || ch === "}") {
			continue;
		}
		out += ch;
	}
	return out.replace(/\s+/g, " ").trim();
}

export function parseBibtex(source: string): BibEntry[] {
	const scanner = new BibScanner(source);
	const macros = new Map<string, string>();
	const entries: BibEntry[] = [];

	while (!scanner.eof()) {
		const ch = scanner.peek();
		if (ch !== "@") {
			if (ch === "%") {
				scanner.skipWhitespaceAndComments();
			} else {
				scanner.next();
			}
			continue;
		}

		const entryLine = scanner.currentLine();
		scanner.next(); // consume '@'
		scanner.skipWhitespaceAndComments();
		const rawType = scanner.readIdentifier();
		if (!rawType) {
			continue;
		}
		const type = rawType.toLowerCase();
		scanner.skipWhitespaceAndComments();

		const openDelim = scanner.peek();
		if (openDelim !== "{" && openDelim !== "(") {
			continue;
		}
		const closeDelim = openDelim === "{" ? "}" : ")";

		if (type === "comment" || type === "preamble") {
			scanner.skipBalancedBlock(openDelim, closeDelim);
			continue;
		}

		scanner.next(); // consume openDelim

		if (type === "string") {
			scanner.skipWhitespaceAndComments();
			const macroName = scanner.readIdentifier().toLowerCase();
			scanner.skipWhitespaceAndComments();
			if (scanner.peek() === "=") {
				scanner.next();
				const macroVal = scanner.readFieldValue(closeDelim, macros);
				if (macroName) {
					macros.set(macroName, macroVal);
				}
			}
			while (!scanner.eof() && scanner.peek() !== closeDelim) {
				scanner.next();
			}
			if (scanner.peek() === closeDelim) {
				scanner.next();
			}
			continue;
		}

		scanner.skipWhitespaceAndComments();
		const key = scanner.readEntryKey(closeDelim);
		scanner.skipWhitespaceAndComments();

		const fields: Record<string, string> = {};

		if (scanner.peek() === ",") {
			scanner.next();
		}

		while (!scanner.eof()) {
			scanner.skipWhitespaceAndComments();
			if (scanner.peek() === closeDelim) {
				scanner.next();
				break;
			}
			if (scanner.peek() === ",") {
				scanner.next();
				continue;
			}

			const fieldName = scanner.readIdentifier().toLowerCase();
			scanner.skipWhitespaceAndComments();
			if (!fieldName) {
				// Avoid infinite loop on unexpected character
				scanner.next();
				continue;
			}
			if (scanner.peek() !== "=") {
				// Skip malformed token until comma or closeDelim
				while (
					!scanner.eof() &&
					scanner.peek() !== "," &&
					scanner.peek() !== closeDelim
				) {
					scanner.next();
				}
				continue;
			}
			scanner.next(); // consume '='
			const value = scanner.readFieldValue(closeDelim, macros);
			fields[fieldName] = value;

			scanner.skipWhitespaceAndComments();
			if (scanner.peek() === ",") {
				scanner.next();
			}
		}

		if (key.length > 0) {
			const venue =
				fields.journal ||
				fields.booktitle ||
				fields.publisher ||
				fields.howpublished;
			entries.push({
				key,
				type,
				fields,
				title: fields.title,
				author: fields.author,
				year: fields.year,
				venue,
				line: entryLine,
			});
		}
	}

	return entries;
}

function formatAuthors(rawAuthor: string): string {
	const authors = rawAuthor
		.split(/\s+and\s+/i)
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
	return authors.join(", ");
}

function ensureEndsWithPeriod(text: string): string {
	const trimmed = text.trim();
	if (trimmed.length === 0) {
		return "";
	}
	if (/[.!?。！？]$/.test(trimmed)) {
		return trimmed;
	}
	return `${trimmed}.`;
}

export function formatBibEntry(entry: BibEntry): string {
	const author = entry.author ?? entry.fields.author;
	const title = entry.title ?? entry.fields.title;
	const venue =
		entry.venue ??
		entry.fields.journal ??
		entry.fields.booktitle ??
		entry.fields.publisher ??
		entry.fields.howpublished;
	const year = entry.year ?? entry.fields.year;

	const segments: string[] = [];

	if (author && author.trim().length > 0) {
		segments.push(ensureEndsWithPeriod(formatAuthors(author)));
	}
	if (title && title.trim().length > 0) {
		const cleanedTitle = title.trim().replace(/\.$/, "");
		segments.push(`"${cleanedTitle}."`);
	}

	const pubParts: string[] = [];
	if (venue && venue.trim().length > 0) {
		pubParts.push(venue.trim().replace(/[,.]$/, ""));
	}
	if (year && year.trim().length > 0) {
		pubParts.push(year.trim());
	}
	if (pubParts.length > 0) {
		segments.push(ensureEndsWithPeriod(pubParts.join(", ")));
	}

	if (segments.length === 0) {
		return entry.key;
	}
	return segments.join(" ");
}
