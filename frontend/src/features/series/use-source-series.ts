import { type UseQueryResult, useQueries } from "@tanstack/react-query";
import type {
	ExtendedFloat,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { useCallback, useMemo } from "react";
import type { DraftRow } from "@/features/drafts/draft";
import { seriesPart } from "@/features/drafts/record";
import {
	type AxisFingerprint,
	axisFingerprint,
	editedSeries,
	extendedFloat,
	fallbackOf,
	seriesAt,
	seriesPartAt,
} from "@/features/drafts/series-draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { isApiNotFound } from "@/lib/errors";
import { type OneSeries, seriesQueryOptions } from "./series-read";

/**
 * A component's series as the draft shows them at `version`, for a duplicate to start
 * with: the draft's whole values where it holds them, else the saved values, each with
 * the draft's cell edits, and the time axis each runs along. A draft resting on another
 * version or axis, or whole values of another length, counts for nothing. `failed` are
 * the fields whose series could not be read, which are left out.
 */
export function useSourceSeries({
	project,
	network,
	version,
	type,
	row,
	held,
	axis,
}: {
	project: string;
	network: string;
	version: string;
	type: string;
	row: DraftRow | undefined;
	// The fields the row holds as a series, with each one's steps.
	held: readonly { field: FieldDescription; steps: number }[];
	// The network's time axis at `version`.
	axis: readonly string[];
}) {
	const draft = seriesPart(useDraftRecord(project, network));
	const fingerprint = useMemo(() => axisFingerprint(axis), [axis]);
	const part = seriesPartAt(draft, version, fingerprint);
	const component = row?.key ?? "";
	const address = useCallback(
		(field: FieldDescription) => ({ type, attribute: field.name, component }),
		[type, component],
	);
	const whole = useCallback(
		(field: FieldDescription) => {
			const values = seriesAt(part?.values, address(field));
			return values?.length === axis.length ? values : undefined;
		},
		[part, address, axis],
	);
	const removed = useCallback(
		(field: FieldDescription) =>
			seriesAt(part?.removed, address(field)) !== undefined,
		[part, address],
	);
	const combine = useCallback(
		(reads: readonly UseQueryResult<OneSeries>[]) => {
			const series: Record<
				string,
				{ values: readonly ExtendedFloat[]; axis: AxisFingerprint }
			> = {};
			const failed: FieldDescription[] = [];
			let reading = row === undefined;
			for (const [index, { field }] of held.entries()) {
				if (row === undefined || removed(field)) continue;
				const read = reads[index];
				const own = whole(field);
				if (own === undefined && (read?.isPending || read?.isFetching)) {
					reading = true;
					continue;
				}
				const absent =
					own === undefined &&
					(isApiNotFound(read?.error) || read?.data?.values.length === 0);
				if (own === undefined && read?.isError && !absent) {
					failed.push(field);
					continue;
				}
				const edits = seriesAt(part?.changes, address(field)) ?? {};
				if (absent && Object.keys(edits).length === 0) continue;
				const values = editedSeries(
					own === undefined
						? read?.data?.values
						: Array.from(own, extendedFloat),
					axis.length,
					fallbackOf(field, (row.saved ?? row.body)[field.name]),
					edits,
				);
				if (values.some((value) => value === undefined)) failed.push(field);
				else
					series[field.name] = {
						values: values as ExtendedFloat[],
						axis:
							own === undefined && read?.data !== undefined && !absent
								? axisFingerprint(read.data.timesteps)
								: (part?.baseAxis ?? fingerprint),
					};
			}
			return { reading, series, failed };
		},
		[row, held, axis, fingerprint, part, address, whole, removed],
	);
	return useQueries({
		queries: held.map(({ field, steps }) => ({
			...seriesQueryOptions({
				project,
				network,
				type,
				attribute: field.name,
				component,
				version,
				steps,
			}),
			enabled:
				row !== undefined && whole(field) === undefined && !removed(field),
			retry: false,
		})),
		combine,
	});
}
