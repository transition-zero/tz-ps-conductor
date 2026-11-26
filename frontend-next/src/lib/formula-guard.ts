// A spreadsheet runs a cell that opens with one of these as a formula. Written text
// gets a leading `'`, so a text that already opens with quotes before one of them
// takes another, and reading removes exactly one. The writer matches `'*` (a bare
// formula start included) and the reader `'+`, so a leading quote that guards nothing
// is part of the text.
const FORMULA_START = /^'*[=+\-@\t\r\n]/;

const GUARDED = /^'+[=+\-@\t\r\n]/;

export function guardFormula(text: string): string {
	return FORMULA_START.test(text) ? `'${text}` : text;
}

export function unguardFormula(text: string): string {
	return GUARDED.test(text) ? text.slice(1) : text;
}
