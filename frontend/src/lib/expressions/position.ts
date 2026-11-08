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
