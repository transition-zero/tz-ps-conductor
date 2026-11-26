// A spreadsheet writes a cell that opens with one of these with a leading `'` so it
// is not run as a formula; reading removes exactly one.
const GUARDED = /^'+[=+\-@\t\r\n]/;

export function unguardFormula(text: string): string {
	return GUARDED.test(text) ? text.slice(1) : text;
}

const FORMULA_START = /^'*[=+\-@\t\r\n]/;

export function guardFormula(text: string): string {
	return FORMULA_START.test(text) ? `'${text}` : text;
}
