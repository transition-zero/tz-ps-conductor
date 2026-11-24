import { useQueries } from "@tanstack/react-query";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import { useMemo } from "react";
import {
	type AxisFingerprint,
	axisFingerprint,
	editedSeries,
	extendedFloat,
} from "#/features/series/series-draft";
import { seriesQueryOptions } from "#/features/series/series-read";
import { useSeriesDraft } from "../draft/store";

export type HeldSeries = Readonly<
	Record<string, { values: readonly ExtendedFloat[]; axis: AxisFingerprint }>
>;

export type SourceSeries =
	| { state: "reading" }
	| { state: "read"; series: HeldSeries; failed: readonly string[] };

/**
 * A duplicated component's series as the draft shows them: its whole values where the
 * draft wrote them, else the saved values, else, for a series only the draft's cell
 * edits made, the static value, each with those edits. A field the server holds no
 * series for (404) and the draft has not touched is left out; a series that cannot be
 * read, or has a timestep with no valid value, is failed.
 */
export function useSourceSeries(
	address: { project: string; network: string; type: string },
	component: string,
	attributes: readonly string[],
	draftOnly: readonly string[] | undefined,
	fallbacks: Readonly<Record<string, ExtendedFloat | undefined>>,
	timesteps: readonly string[],
): SourceSeries {
	const draft = useSeriesDraft(address.project, address.network)?.draft;
	const { type } = address;
	const whole = (attribute: string) =>
		draft?.values?.[type]?.[attribute]?.[component];
	const saved = (attribute: string) =>
		draftOnly !== undefined &&
		whole(attribute) === undefined &&
		!draftOnly.includes(attribute);
	const reads = useQueries({
		queries: attributes.map((attribute) => ({
			...seriesQueryOptions({ ...address, attribute, component }),
			enabled: saved(attribute),
		})),
	});
	const states = reads
		.map((read) => `${read.status}:${read.fetchStatus}`)
		.join();
	// biome-ignore lint/correctness/useExhaustiveDependencies: `states` and the draft stand for the reads.
	return useMemo((): SourceSeries => {
		const axis = axisFingerprint(timesteps);
		const series: Record<
			string,
			{ values: readonly ExtendedFloat[]; axis: AxisFingerprint }
		> = {};
		const failed: string[] = [];
		if (draftOnly === undefined) {
			return { state: "reading" };
		}
		for (const [index, attribute] of attributes.entries()) {
			const read = reads[index];
			// A refetch after a save keeps the old data until it lands, under the same key.
			if (saved(attribute) && (read?.isPending || read?.isFetching)) {
				return { state: "reading" };
			}
			const own = whole(attribute);
			const edits = draft?.changes[type]?.[attribute]?.[component] ?? {};
			const absent =
				saved(attribute) &&
				read?.error instanceof ApiError &&
				read.error.status === 404;
			if (absent && Object.keys(edits).length === 0) {
				continue;
			}
			const values = editedSeries(
				own === undefined ? read?.data?.values : Array.from(own, extendedFloat),
				timesteps.length,
				fallbacks[attribute],
				edits,
			);
			if (
				(saved(attribute) && read?.isError === true && !absent) ||
				values.some((value) => value === undefined)
			) {
				failed.push(attribute);
			} else {
				series[attribute] = { values: values as ExtendedFloat[], axis };
			}
		}
		return { state: "read", series, failed };
	}, [
		states,
		draft,
		attributes,
		draftOnly,
		fallbacks,
		component,
		type,
		timesteps,
	]);
}
