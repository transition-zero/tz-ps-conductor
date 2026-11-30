// A spreadsheet runs a cell that opens with one of these as a formula, so such text
// gets a leading `'`, as `unguardFormula` in src/lib reads back. The writer matches
// `'*` and the reader `'+`, so a text with quotes before a formula start takes one more
// quote on writing and exactly one is removed on reading.
const FORMULA_START = /^'*[=+\-@\t\r\n]/;

export function guardFormula(text: string): string {
	return FORMULA_START.test(text) ? `'${text}` : text;
}
