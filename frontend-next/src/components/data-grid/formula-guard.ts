// A spreadsheet runs a cell that opens with one of these as a formula, so such text
// gets a leading `'`, as `unguardFormula` in src/lib reads back.
const FORMULA_START = /^'*[=+\-@\t\r\n]/;

export function guardFormula(text: string): string {
	return FORMULA_START.test(text) ? `'${text}` : text;
}
