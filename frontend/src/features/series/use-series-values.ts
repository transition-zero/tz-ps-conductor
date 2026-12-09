import { useQuery } from "@tanstack/react-query";
import type {
	ExtendedFloat,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";
import type { DraftRow } from "@/features/drafts/draft";
import { componentPart, seriesPart } from "@/features/drafts/record";
import {
	axisCompatible,
	axisFingerprint,
	editedSeries,
	extendedFloat,
	fallbackOf,
	type SeriesAddress,
	seriesAt,
} from "@/features/drafts/series-draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { seriesKept } from "@/features/drafts/utils";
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
	// The solve that wrote an output; undefined while it is read, null when unknown.
	run?: string | null;
}

const asNumber = (value: ExtendedFloat | undefined) =>
	value === undefined ? Number.NaN : Number(value);

/**
 * One series as the panel and the hover card show it: what the version holds with the
 * draft's edits laid over it. The statistics and the chart come from the same resolved
 * values, and the draft's positional edits count only on the version and axis they were
 * made on.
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
	run,
}: SeriesValuesSource) {
	const component = row.key;
	// A pending run hashes to the unknown run's key, so the values that key holds are not
	// shown.
	const runPending = field.is_output && run === undefined;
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
			run,
		}),
		enabled: savedSteps !== undefined && !runPending,
	});
	const data = runPending ? undefined : read.data;
	const record = useDraftRecord(project, network, !readOnly);
	const address = useMemo(
		(): SeriesAddress => ({ type, attribute: field.name, component }),
		[type, field.name, component],
	);
	const part = seriesPart(record);
	const draft = useMemo(() => {
		const cells = seriesAt(part?.changes, address);
		const values = seriesAt(part?.values, address);
		return part === undefined || (cells === undefined && values === undefined)
			? undefined
			: { cells, values, base: part.baseVersion, axis: part.baseAxis };
	}, [part, address]);
	const saved = data?.values;
	const fallback = fallbackOf(field, (row.saved ?? row.body)[field.name]);
	const labels =
		data?.timesteps ?? (savedSteps === undefined ? timesteps : undefined);
	const base = part?.baseVersion ?? record?.baseVersion;
	const axisChanged =
		labels !== undefined &&
		part?.baseAxis !== undefined &&
		!axisCompatible(part.baseAxis, axisFingerprint(labels));
	const compatible =
		labels !== undefined &&
		(base === undefined || base === version) &&
		!axisChanged;
	const applies = draft !== undefined && compatible;
	const kept = seriesKept(componentPart(record), type, component);
	const shown = useMemo(() => {
		if (labels === undefined) return undefined;
		if (draft === undefined || !applies) return saved ?? [];
		const under =
			draft.values === undefined
				? saved
				: Array.from(draft.values, extendedFloat);
		return editedSeries(
			under,
			under?.length ?? labels.length,
			fallback,
			draft.cells ?? {},
		);
	}, [labels, draft, applies, saved, fallback]);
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
	return {
		axisChanged,
		read,
		record,
		address,
		draft,
		saved,
		fallback,
		labels,
		compatible,
		applies,
		kept,
		shown,
		statistics,
		chartSeries,
	};
}
