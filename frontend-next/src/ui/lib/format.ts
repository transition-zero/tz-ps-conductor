import { useLingui } from "@lingui/react";

export function useFormat() {
	const { i18n } = useLingui();
	return {
		number: (value: number, options?: Intl.NumberFormatOptions) =>
			new Intl.NumberFormat(i18n.locale, options).format(value),
		date: (
			value: Date,
			options: Intl.DateTimeFormatOptions = { dateStyle: "medium" },
		) => new Intl.DateTimeFormat(i18n.locale, options).format(value),
	};
}
