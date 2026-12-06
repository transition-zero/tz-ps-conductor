import { queryOptions } from "@tanstack/react-query";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkOutputSeriesQueryKey,
	getGetNetworkSeriesQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { readAttributeSeries } from "@/features/drafts/series-read";
import { own } from "@/lib/own";

export interface OneSeriesAddress {
	project: string;
	network: string;
	type: string;
	attribute: string;
	component: string;
	version: string;
	// How many steps the series index gives it, which sizes the read.
	steps: number;
	output?: boolean;
	// An output's run: another solve of the version writes other values.
	run?: string | null;
}

export interface OneSeries {
	version_id: string;
	timesteps: string[];
	values: ExtendedFloat[];
}

/**
 * One component's series, whole, at a version. The side panel and the hover card read
 * it through this one key, so whichever reads first serves the other.
 */
export function seriesQueryOptions({
	project,
	network,
	type,
	attribute,
	component,
	version,
	steps,
	output = false,
	run = null,
}: OneSeriesAddress) {
	const key = output
		? getGetNetworkOutputSeriesQueryKey
		: getGetNetworkSeriesQueryKey;
	return queryOptions({
		queryKey: [
			...key(project, network, {
				type: [type],
				attribute: [attribute],
				component: [component],
				version,
			}),
			"whole",
			...(output ? [run] : []),
		],
		queryFn: async ({ signal }): Promise<OneSeries> => {
			const read = await readAttributeSeries(
				{
					project,
					network,
					type,
					attribute,
					components: [component],
					version,
					output,
				},
				steps,
				signal,
			);
			return {
				version_id: read.version_id,
				timesteps: read.timesteps,
				values: own(read.series, component) ?? [],
			};
		},
		// A version's inputs never change, nor does a run's output. An output whose run is
		// unknown may be another solve's, so it is read again.
		staleTime: output && run === null ? 0 : "static",
	});
}

export interface SeriesSetAddress {
	project: string;
	network: string;
	type: string;
	attribute: string;
	// Only those holding a series at `version`.
	components: readonly string[];
	version: string;
	// The time axis' length at `version`, which sizes the read's parts.
	steps: number;
	output?: boolean;
	// An output's run: another solve of the version writes other values.
	run?: string | null;
}

/** One attribute's series for a set of components, each whole, at a version. */
export function seriesSetQueryOptions({
	project,
	network,
	type,
	attribute,
	components,
	version,
	steps,
	output = false,
	run = null,
}: SeriesSetAddress) {
	const key = output
		? getGetNetworkOutputSeriesQueryKey
		: getGetNetworkSeriesQueryKey;
	return queryOptions({
		queryKey: [
			...key(project, network, {
				type: [type],
				attribute: [attribute],
				component: [...components],
				version,
			}),
			// Not "whole": one component's set would share the panel's key, which holds
			// another shape.
			"set",
			...(output ? [run] : []),
		],
		queryFn: ({ signal }) =>
			readAttributeSeries(
				{ project, network, type, attribute, components, version, output },
				steps,
				signal,
			),
		staleTime: "static",
	});
}

export interface SeriesStatistics {
	length: number;
	// Over the finite values; undefined when there are none.
	min: number | undefined;
	max: number | undefined;
	mean: number | undefined;
	nan: number;
	infinite: number;
}

/** The old app's statistics of a series; a timestep with no number counts as NaN. */
export function seriesStatistics(
	values: readonly (ExtendedFloat | undefined)[],
): SeriesStatistics {
	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;
	let sum = 0;
	let finite = 0;
	let nan = 0;
	let infinite = 0;
	for (const value of values) {
		if (value === undefined || value === "NaN") nan += 1;
		else if (typeof value === "string") infinite += 1;
		else {
			finite += 1;
			sum += value;
			min = Math.min(min, value);
			max = Math.max(max, value);
		}
	}
	return {
		length: values.length,
		min: finite === 0 ? undefined : min,
		max: finite === 0 ? undefined : max,
		mean: finite === 0 ? undefined : sum / finite,
		nan,
		infinite,
	};
}
