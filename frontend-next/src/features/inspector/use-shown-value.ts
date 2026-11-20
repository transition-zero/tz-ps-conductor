import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useCallback } from "react";

export function useShownValue() {
	const { t, i18n } = useLingui();
	return useCallback(
		(value: unknown, numeric: boolean) => {
			if (value === undefined || value === null) return "";
			if (typeof value === "number")
				return i18n.number(value, { maximumSignificantDigits: 15 });
			if (
				numeric &&
				(value === "Infinity" || value === "-Infinity" || value === "NaN")
			)
				return i18n.number(Number(value));
			if (typeof value === "object")
				return t`Curve · ${plural(Object.keys(value as object).length, {
					one: "# point",
					other: "# points",
				})}`;
			return String(value);
		},
		[t, i18n],
	);
}
