const GUARDED = /^'+[=+\-@\t\r\n]/;

export function unguardFormula(text: string): string {
	return GUARDED.test(text) ? text.slice(1) : text;
}
