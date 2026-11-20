import { useLingui } from "@lingui/react/macro";

export function useShownValue(): (value: unknown) => string {
	const { t, i18n } = useLingui();
	return (value) =>
		value === null || value === undefined || value === ""
			? t`empty`
			: typeof value === "number"
				? i18n.number(value)
				: String(value);
}
