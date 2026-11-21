import type { I18n } from "@lingui/core";
import { plural, t } from "@lingui/core/macro";
import { type DraftRecord, seriesPart } from "@/features/drafts/record";
import { changedSeries } from "@/features/drafts/series-draft";
import { shownNumber } from "@/lib/format-number";

export function changeCount(record: DraftRecord | undefined): number {
	return (
		(record?.entries.length ?? 0) + changedSeries(seriesPart(record)).length
	);
}

export function shownValue(i18n: I18n, value: unknown): string {
	if (typeof value === "number") return shownNumber(i18n, value);
	if (typeof value === "boolean") return value ? t`True` : t`False`;
	if (typeof value === "object" && value !== null) {
		const points = Object.keys(value).length;
		return plural(points, {
			one: "Curve · # point",
			other: "Curve · # points",
		});
	}
	return String(value);
}
