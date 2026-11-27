import type {
	ExtendedFloat,
	NetworkSeriesIndexSeries,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	componentPart,
	type DraftRecord,
	seriesPart,
} from "@/features/drafts/record";
import {
	addressed,
	axisCompatible,
	axisFingerprint,
	editedSeries,
	extendedFloat,
	type SeriesAddress,
	type SeriesDraft,
	seriesAt,
} from "@/features/drafts/series-draft";
import { seriesKept } from "@/features/drafts/utils";

/** The draft's series part where it rests on `version` and holds along `labels`. */
export function appliedPart(
	record: DraftRecord | undefined,
	version: string,
	labels: readonly string[],
): SeriesDraft | undefined {
	const part = seriesPart(record);
	return part !== undefined &&
		part.baseVersion === version &&
		(part.baseAxis === undefined ||
			axisCompatible(part.baseAxis, axisFingerprint(labels)))
		? part
		: undefined;
}

/**
 * The series index as the draft leaves it: the saved series less those the draft
 * removed or deletes the component of, plus those only the draft holds.
 */
export function indexWithDraft(
	index: NetworkSeriesIndexSeries,
	record: DraftRecord | undefined,
	part: SeriesDraft | undefined,
): NetworkSeriesIndexSeries {
	if (part === undefined) return index;
	const components = componentPart(record);
	const kept = ({ type, component }: SeriesAddress) =>
		seriesKept(components, type, component);
	const merged: Record<string, Record<string, Record<string, number>>> = {};
	const put = (address: SeriesAddress, steps: number) => {
		const { type, attribute, component } = address;
		merged[type] ??= {};
		merged[type][attribute] ??= {};
		merged[type][attribute][component] = steps;
	};
	for (const [address, steps] of addressed(index)) {
		if (seriesAt(part.removed, address) === undefined && kept(address))
			put(address, steps);
	}
	for (const [address, whole] of addressed(part.values ?? {})) {
		if (kept(address)) put(address, whole.length);
	}
	return merged;
}

/**
 * The series at `address` as the draft shows it: its whole values over `saved`, then its
 * cells. `saved` is undefined where only the draft holds the series.
 */
export function seriesWithDraft(
	part: SeriesDraft,
	address: SeriesAddress,
	saved: readonly ExtendedFloat[] | undefined,
): ExtendedFloat[] | undefined {
	const whole = seriesAt(part.values, address);
	const cells = seriesAt(part.changes, address);
	const under = whole === undefined ? saved : Array.from(whole, extendedFloat);
	if (under === undefined) return undefined;
	return editedSeries(under, under.length, undefined, cells ?? {}).map(
		(value) => value ?? "NaN",
	);
}
