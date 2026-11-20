import { Token } from "antlr4ng";
import { tokenStream } from "./syntax";

export interface Range {
	start: number;
	end: number;
}

// The API and the parser count positions in code points; a JavaScript string counts
// UTF-16 units, which differ for any character outside the Basic Multilingual Plane.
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

/** A problem's `position` and `end`, in code points, as a span in UTF-16 units. */
export function utf16Range(
	text: string,
	position: number,
	end: number,
): { start: number; end: number } {
	return { start: utf16Offset(text, position), end: utf16Offset(text, end) };
}

/**
 * The span, in UTF-16 units, to underline for a problem at `position` (code points)
 * that names no end: the token it starts, else the one character, else a blank past
 * the end.
 */
export function underlined(
	text: string,
	position: number,
): { start: number; end: number } {
	const start = utf16Offset(text, position);
	const token = tokenStream(text)
		.getTokens()
		.find((one) => one.start === position && one.type !== Token.EOF);
	if (token?.text != null) {
		return { start, end: start + token.text.length };
	}
	const point = text.codePointAt(start);
	const length = point === undefined ? 0 : String.fromCodePoint(point).length;
	return { start, end: start + length };
}
