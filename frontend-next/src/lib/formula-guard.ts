// A spreadsheet writes a cell that opens with one of these with a leading `'` so it
// is not run as a formula; reading removes exactly one.
const GUARDED = /^'+[=+\-@\t\r\n]/;

export function unguardFormula(text: string): string {
	return GUARDED.test(text) ? text.slice(1) : text;
}
