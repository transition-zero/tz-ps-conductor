import type { I18n } from "@lingui/core";

// `notation: "compact"` prints a capital K, which is not the design.
export function formatTick(i18n: I18n, value: number): string {
	const size = Math.abs(value);
	if (size >= 1e6) {
		return `${i18n.number(value / 1e6, { maximumFractionDigits: 1 })}M`;
	}
	if (size >= 1e3) {
		return `${i18n.number(value / 1e3, { maximumFractionDigits: 1 })}k`;
	}
	return i18n.number(value, { maximumFractionDigits: 2 });
}
