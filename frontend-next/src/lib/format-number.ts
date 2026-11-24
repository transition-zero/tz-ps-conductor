import type { I18n } from "@lingui/core";

export function shownNumber(i18n: I18n, value: number): string {
	if (Object.is(value, -0)) return i18n.number(0);
	const shown = i18n.number(value, { maximumFractionDigits: 6 });
	return value !== 0 && /^[-−]?0$/.test(shown)
		? i18n.number(value, { maximumSignificantDigits: 3 })
		: shown;
}
