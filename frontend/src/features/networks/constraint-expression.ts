export type Completion =
	| { kind: "quantity"; from: number; typed: string }
	| { kind: "key"; quantity: string; from: number; typed: string }
	| {
			kind: "value";
			quantity: string;
			key: string;
			from: number;
			typed: string;
			quote: string | undefined;
	  };

const NAME = String.raw`[A-Za-z_][\w.]*`;
const QUANTITY = new RegExp(String.raw`sum\(\s*(${NAME})?$`);
const FILTER = new RegExp(String.raw`sum\(\s*(${NAME})\s*\[([^\]]*)$`);
const IN_LIST = /(?:^|,)\s*(\w+)\s+in\s*\((?:[^)]*,)?\s*$/;
const EQUALS = /(?:^|,)\s*(\w+)\s*=\s*$/;
const KEY_START = /(?:^|,)\s*$/;

export function completionAt(
	text: string,
	cursor: number,
): Completion | undefined {
	const before = text.slice(0, cursor);
	const quantity = QUANTITY.exec(before);
	if (quantity !== null) {
		const typed = quantity[1] ?? "";
		return { kind: "quantity", from: cursor - typed.length, typed };
	}
	const filter = FILTER.exec(before);
	if (filter === null) {
		return undefined;
	}
	const [, name = "", inside = ""] = filter;
	const opened = openQuoteAt(inside);
	const typed =
		opened === undefined
			? (/[\w.]*$/.exec(inside)?.[0] ?? "")
			: inside.slice(opened + 1);
	const head = inside.slice(
		0,
		inside.length - typed.length - (opened === undefined ? 0 : 1),
	);
	const quote = opened === undefined ? undefined : inside[opened];
	const from = cursor - typed.length - (quote === undefined ? 0 : 1);
	const key = IN_LIST.exec(head)?.[1] ?? EQUALS.exec(head)?.[1];
	if (key !== undefined) {
		return { kind: "value", quantity: name, key, from, typed, quote };
	}
	if (quote === undefined && KEY_START.test(head)) {
		return { kind: "key", quantity: name, from, typed };
	}
	return undefined;
}

// Inside quotes a backslash escapes the character after it, as the API reads a value.
function openQuoteAt(text: string): number | undefined {
	let opened: number | undefined;
	for (let index = 0; index < text.length; index += 1) {
		const character = text[index];
		if (opened === undefined && (character === '"' || character === "'")) {
			opened = index;
		} else if (opened !== undefined && character === "\\") {
			index += 1;
		} else if (opened !== undefined && character === text[opened]) {
			opened = undefined;
		}
	}
	return opened;
}

export function offersFor(
	completion: Completion,
	candidates: readonly string[],
): string[] {
	const typed = completion.typed.toLowerCase();
	const starting = candidates.filter((candidate) =>
		candidate.toLowerCase().startsWith(typed),
	);
	const containing = candidates.filter(
		(candidate) =>
			!candidate.toLowerCase().startsWith(typed) &&
			candidate.toLowerCase().includes(typed),
	);
	return [...starting, ...containing];
}

// How much of `rest`, the text after the cursor, belongs to the word or value the
// cursor is in: a quoted value runs through its closing quote.
function restOfToken(rest: string, completion: Completion): number {
	if (completion.kind !== "value" || completion.quote === undefined) {
		return /^[\w.]*/.exec(rest)?.[0].length ?? 0;
	}
	for (let index = 0; index < rest.length; index += 1) {
		if (rest[index] === "\\") {
			index += 1;
		} else if (rest[index] === completion.quote) {
			return index + 1;
		}
	}
	return rest.length;
}

// The text with `offer` accepted at the cursor, and where the cursor goes after it.
// A value is always written quoted, so one holding a space still reads as one value,
// with its backslashes and its quote escaped.
export function accept(
	text: string,
	cursor: number,
	completion: Completion,
	offer: string,
): { text: string; cursor: number } {
	let inserted = offer;
	const end = cursor + restOfToken(text.slice(cursor), completion);
	if (completion.kind === "value") {
		const quote = completion.quote ?? '"';
		const escaped = offer
			.replaceAll("\\", "\\\\")
			.replaceAll(quote, `\\${quote}`);
		inserted = `${quote}${escaped}${quote}`;
	}
	return {
		text: text.slice(0, completion.from) + inserted + text.slice(end),
		cursor: completion.from + inserted.length,
	};
}

// The API counts positions in code points; a JavaScript string counts UTF-16 units,
// which differ for any character outside the Basic Multilingual Plane.
export function utf16Offset(text: string, codePoints: number): number {
	let units = 0;
	let counted = 0;
	for (const character of text) {
		if (counted === codePoints) {
			break;
		}
		units += character.length;
		counted += 1;
	}
	return units;
}

// The span to underline for a problem at `position` (UTF-16): the word or value it
// starts, else the one character, else a blank past the end.
export function underlined(
	text: string,
	position: number,
): { start: number; end: number } {
	const rest = text.slice(position);
	const token = /^(?:"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|[\w.]+)/.exec(rest);
	const length = token?.[0].length ?? (rest.length > 0 ? 1 : 0);
	return { start: position, end: position + length };
}
