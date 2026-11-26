import type { I18n } from "@lingui/core";

// `notation: "compact"` prints a capital K, which is not the design. The suffix follows
// the rounded value, so 999,960 prints 1M rather than 1,000k.
export function formatTick(i18n: I18n, value: number): string {
	const thousands = Math.round(value / 100) / 10;
	if (Math.abs(thousands) >= 1000) {
		return `${i18n.number(value / 1e6, { maximumFractionDigits: 1 })}M`;
	}
	if (Math.abs(value) >= 1e3) {
		return `${i18n.number(thousands)}k`;
	}
	return i18n.number(value, { maximumSignificantDigits: 3 });
}
