import type { I18n } from "@lingui/core";

// Up to six decimal places; a value smaller than that keeps three significant digits
// rather than reading as 0, and -0 reads as 0.
export function shownNumber(i18n: I18n, value: number): string {
	if (Object.is(value, -0)) return i18n.number(0);
	const shown = i18n.number(value, { maximumFractionDigits: 6 });
	return value !== 0 && /^[-−]?0$/.test(shown)
		? i18n.number(value, { maximumSignificantDigits: 3 })
		: shown;
}

/** The number "Infinity" or "-Infinity" stands for, which the API sends as text; any other value as it is. */
export function unboundedAsNumber(value: unknown): unknown {
	return value === "Infinity" || value === "-Infinity" ? Number(value) : value;
}
