import type { I18n } from "@lingui/core";

const UNITS = [
	[1e6, "M"],
	[1e3, "k"],
] as const;

// toFixed throws past 100 digits.
const MAX_DIGITS = 20;

function fractionDigits(value: number, size: number, step?: number) {
	if (step) {
		const digits = Math.ceil(-Math.log10(step / size) - 1e-9);
		return Math.min(MAX_DIGITS, Math.max(0, digits));
	}
	if (size > 1) return 1;
	if (value === 0) return 0;
	const digits = 2 - Math.floor(Math.log10(Math.abs(value)));
	return Math.min(MAX_DIGITS, Math.max(0, digits));
}

/**
 * Prints a value as `6k` or `1.2M`, choosing the suffix from the value as it rounds,
 * so 999,960 prints `1M`. With `step`, the gap between ticks, adjacent ticks print
 * apart. `notation: "compact"` is not used: it prints a capital K.
 */
export function formatTick(i18n: I18n, value: number, step?: number): string {
	for (const [size, suffix] of UNITS) {
		const digits = fractionDigits(value, size, step);
		const rounded = Number((value / size).toFixed(digits));
		if (Math.abs(rounded) >= 1) {
			return `${i18n.number(rounded, { maximumFractionDigits: digits })}${suffix}`;
		}
	}
	const digits = fractionDigits(value, 1, step);
	return i18n.number(Number(value.toFixed(digits)), {
		maximumFractionDigits: digits,
	});
}

/** Prints a value in full, as `6,845`, keeping a small one such as `0.043`. */
export function formatValue(i18n: I18n, value: number): string {
	return Math.abs(value) >= 1
		? i18n.number(value, { maximumFractionDigits: 1 })
		: i18n.number(value, { maximumSignificantDigits: 3 });
}
