interface BlockRegion {
	kind: "verbatim" | "display-math";
	end: number;
}

interface InlineRegion {
	kind: "code" | "unmatched-backticks" | "inline-math";
	end: number;
}

export function isEscaped(text: string, index: number): boolean {
	let count = 0;
	for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) {
		count++;
	}
	return count % 2 === 1;
}

function fenceEnd(text: string, start: number): number | undefined {
	const newline = text.indexOf("\n", start);
	const line = text.slice(start, newline === -1 ? text.length : newline);
	const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line);
	if (!fence || (fence[1][0] === "`" && line.includes("`", fence[0].length))) {
		return undefined;
	}

	const marker = fence[1][0];
	const closingFence = new RegExp(`^ {0,3}${marker}{${fence[1].length},}[ \\t]*\\r?$`);
	let cursor = newline === -1 ? text.length : newline + 1;
	while (cursor < text.length) {
		const nextNewline = text.indexOf("\n", cursor);
		if (nextNewline === -1) break;
		if (closingFence.test(text.slice(cursor, nextNewline))) {
			return nextNewline + 1;
		}
		cursor = nextNewline + 1;
	}
	return text.length;
}

function htmlBlockEnd(text: string, start: number): number | undefined {
	if (text.startsWith("<!--", start)) {
		const close = text.indexOf("-->", start + 4);
		return close === -1 ? text.length : close + 3;
	}

	const tag = /^<(script|style|pre|code)(?=[\s>/])/i.exec(text.slice(start));
	if (!tag) return undefined;
	const openEnd = text.indexOf(">", start + tag[0].length);
	if (openEnd === -1) return undefined;

	const closingTag = new RegExp(`</${tag[1]}\\s*>`, "i");
	const close = closingTag.exec(text.slice(openEnd + 1));
	return close ? openEnd + 1 + close.index + close[0].length : text.length;
}

export function blockRegionAt(text: string, start: number): BlockRegion | undefined {
	if (start === 0 || text[start - 1] === "\n") {
		const end = fenceEnd(text, start);
		if (end !== undefined) return { kind: "verbatim", end };
	}

	if (text[start] === "<") {
		const end = htmlBlockEnd(text, start);
		if (end !== undefined) return { kind: "verbatim", end };
	}

	if (text.startsWith("$$", start) && !isEscaped(text, start)) {
		let close = text.indexOf("$$", start + 2);
		while (close !== -1) {
			if (!isEscaped(text, close)) return { kind: "display-math", end: close + 2 };
			close = text.indexOf("$$", close + 1);
		}
	}
	return undefined;
}

function backtickRunEnd(text: string, start: number): number {
	let end = start + 1;
	while (text[end] === "`") end++;
	return end;
}

export function inlineRegionAt(text: string, start: number): InlineRegion | undefined {
	const marker = text[start];
	if ((marker !== "`" && marker !== "$") || isEscaped(text, start)) {
		return undefined;
	}

	if (marker === "`") {
		const openEnd = backtickRunEnd(text, start);
		let closeStart = text.indexOf("`", openEnd);
		while (closeStart !== -1) {
			const closeEnd = backtickRunEnd(text, closeStart);
			if (closeEnd - closeStart === openEnd - start) {
				return { kind: "code", end: closeEnd };
			}
			closeStart = text.indexOf("`", closeEnd);
		}
		return { kind: "unmatched-backticks", end: openEnd };
	}

	const first = text[start + 1];
	if (first === undefined || first === "$" || /\s/.test(first)) {
		return undefined;
	}

	for (let close = start + 2; close < text.length && text[close] !== "\n"; close++) {
		if (
			text[close] === "$" &&
			!isEscaped(text, close) &&
			!/\s/.test(text[close - 1]) &&
			!/[0-9]/.test(text[close + 1] ?? "")
		) {
			return { kind: "inline-math", end: close + 1 };
		}
	}
	return undefined;
}
