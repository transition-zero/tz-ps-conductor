// A spreadsheet runs a cell that opens with one of these as a formula. Written text
// gets a leading `'`, so a text that already opens with quotes before one of them
// takes another.
const FORMULA_START = /^'*[=+\-@\t\r\n]/;

export function guardFormula(text: string): string {
	return FORMULA_START.test(text) ? `'${text}` : text;
}
