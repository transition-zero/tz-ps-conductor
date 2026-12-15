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

// Not compact notation: en-GB writes a million as "m", which reads as milli beside a unit.
export const summaryNumber = (i18n: I18n, value: number) =>
	i18n.number(
		value,
		Math.abs(value) >= 1000
			? { maximumFractionDigits: 0 }
			: { maximumSignificantDigits: 4 },
	);

// A value this many times smaller than its column's largest magnitude is solver noise.
const NOISE = 1e-9;

export interface ColumnNumber {
	format: (value: number) => string;
	// A value smaller than this in magnitude is solver noise.
	noise: number;
}

/**
 * A formatter for one column: every value rounded to the same decimals, four
 * significant digits of the column's largest magnitude, and solver noise as 0.
 */
export function columnNumber(
	i18n: I18n,
	values: Iterable<number | null | undefined>,
): ColumnNumber {
	let largest = 0;
	for (const value of values)
		if (typeof value === "number" && Number.isFinite(value))
			largest = Math.max(largest, Math.abs(value));
	const digits =
		largest === 0
			? 0
			: Math.min(20, Math.max(0, 3 - Math.floor(Math.log10(largest))));
	const options = { maximumFractionDigits: digits };
	// Below this a value rounds to zero, and a negative one would read as -0.
	const noise = largest * NOISE;
	const zero = Math.max(noise, 0.5 * 10 ** -digits);
	return {
		format: (value) => i18n.number(Math.abs(value) < zero ? 0 : value, options),
		noise,
	};
}
