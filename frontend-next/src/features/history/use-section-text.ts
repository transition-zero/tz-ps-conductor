import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { WeightingSummary } from "@tz-ps-conductor/sdk/generated/model";

export function useSectionText() {
	const { t, i18n } = useLingui();
	const number = (value: number) =>
		i18n.number(value, { maximumSignificantDigits: 17 });
	const weighting = ({ values, other_snapshots }: WeightingSummary) => {
		const [only] = values;
		if (only !== undefined && values.length === 1 && other_snapshots === 0) {
			const shown = number(only.value);
			return t`${shown} at every snapshot`;
		}
		const listed = values.map(
			({ value, snapshots }) => `${number(value)} × ${number(snapshots)}`,
		);
		const other =
			other_snapshots > 0
				? [
						t`${plural(other_snapshots, {
							one: "+# other snapshot",
							other: "+# other snapshots",
						})}`,
					]
				: [];
		const text = [...listed, ...other].join(", ");
		return text === "" ? t`None` : text;
	};
	const stamp = (value: number | string | null) =>
		value === null
			? t`None`
			: typeof value === "number"
				? i18n.number(value)
				: value;
	const words = (value: unknown) =>
		value === null || value === undefined
			? "—"
			: value === ""
				? t`(empty)`
				: String(value);
	const values = (length: number) =>
		t`${plural(length, { one: "# value", other: "# values" })}`;
	return { weighting, stamp, words, values };
}
