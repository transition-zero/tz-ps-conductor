import { useQuery } from "@tanstack/react-query";
import type {
	ExtendedFloat,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";
import type { DraftRow } from "@/features/drafts/draft";
import { seriesPart } from "@/features/drafts/record";
import {
	axisFingerprint,
	editedSeries,
	extendedFloat,
	fallbackOf,
	matchAxis,
	type SeriesAddress,
	seriesAt,
} from "@/features/drafts/series-draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import {
	seriesQueryOptions,
	seriesStatistics,
} from "@/features/series/series-read";

export interface SeriesValuesSource {
	project: string;
	network: string;
	version: string;
	type: string;
	field: FieldDescription;
	row: DraftRow;
	// The series' length at `version`; undefined for a series only the draft holds.
	savedSteps: number | undefined;
	// The time axis a series only the draft holds runs along.
	timesteps: readonly string[] | undefined;
	// An earlier version or an output has no draft.
	readOnly: boolean;
}

const asNumber = (value: ExtendedFloat | undefined) =>
	value === undefined ? Number.NaN : Number(value);

/**
 * One series as the panel and the hover card show it: what the version holds with the
 * draft's edits laid over it. The statistics and the chart come from the same resolved
 * values, and the draft's positional edits count only on the axis they were made on.
 */
export function useSeriesValues({
	project,
	network,
	version,
	type,
	field,
	row,
	savedSteps,
	timesteps,
	readOnly,
}: SeriesValuesSource) {
	const component = row.key;
	const read = useQuery({
		...seriesQueryOptions({
			project,
			network,
			type,
			attribute: field.name,
			component,
			version,
			steps: savedSteps ?? 0,
			output: field.is_output,
		}),
		enabled: savedSteps !== undefined,
	});
	const record = useDraftRecord(project, network, !readOnly);
	const draft = useMemo(() => {
		const part = seriesPart(record);
		const at: SeriesAddress = { type, attribute: field.name, component };
		const cells = seriesAt(part?.changes, at);
		const values = seriesAt(part?.values, at);
		return part === undefined || (cells === undefined && values === undefined)
			? undefined
			: { cells, values, base: part.baseVersion, axis: part.baseAxis };
	}, [record, type, field.name, component]);
	const saved = read.data?.values;
	const labels =
		read.data?.timesteps ?? (savedSteps === undefined ? timesteps : undefined);
	// A draft's edits are by position, so they hold only on the axis they were made on.
	const shown = useMemo(() => {
		if (labels === undefined) return undefined;
		if (
			draft === undefined ||
			(draft.base !== version &&
				matchAxis(draft.axis, axisFingerprint(labels)) !== "same")
		)
			return saved ?? [];
		const under =
			draft.values === undefined
				? saved
				: Array.from(draft.values, extendedFloat);
		return editedSeries(
			under,
			under?.length ?? labels.length,
			fallbackOf(field, (row.saved ?? row.body)[field.name]),
			draft.cells ?? {},
		);
	}, [labels, draft, saved, version, field, row]);
	const statistics = useMemo(
		() => (shown === undefined ? undefined : seriesStatistics(shown)),
		[shown],
	);
	const chartSeries = useMemo(
		() => [
			{
				label: field.name,
				...(saved !== undefined && {
					saved: Float64Array.from(saved, asNumber),
				}),
				...(shown !== undefined &&
					shown !== saved && {
						draft: { values: Float64Array.from(shown, asNumber) },
					}),
			},
		],
		[field.name, saved, shown],
	);
	return { read, record, labels, shown, statistics, chartSeries };
}
