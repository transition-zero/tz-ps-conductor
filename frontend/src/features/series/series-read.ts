import { queryOptions } from "@tanstack/react-query";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { NetworkSeriesItem } from "#/sdk/generated/model/networkSeriesItem";
import {
	getGetNetworkSeriesItemQueryKey,
	getGetNetworkSeriesQueryKey,
	getNetworkSeries,
	getNetworkSeriesItem,
} from "#/sdk/generated/networks/networks";

// The read has no upper limit, so a long series comes in windows. 50,000 values, about
// 1 MB of JSON, take a year of quarter-hours (35,040) in one read.
export const SERIES_WINDOW = 50_000;

export interface SeriesAddress {
	project: string;
	network: string;
	type: string;
	attribute: string;
	component: string;
}

// Every window after the first is read at the first's version, so a write between
// two windows cannot splice two versions together.
export async function readSeries({
	project,
	network,
	type,
	attribute,
	component,
}: SeriesAddress): Promise<NetworkSeriesItem> {
	const read = (offset: number, version?: string) =>
		getNetworkSeriesItem(project, network, type, attribute, component, {
			offset,
			limit: SERIES_WINDOW,
			...(version === undefined ? {} : { version }),
		});
	const first = await read(0);
	const timesteps = [...first.timesteps];
	const values = [...first.values];
	let last = first;
	while (last.values.length === SERIES_WINDOW) {
		last = await read(values.length, first.version_id);
		timesteps.push(...last.timesteps);
		values.push(...last.values);
	}
	return { version_id: first.version_id, timesteps, values };
}

export function seriesQueryOptions(address: SeriesAddress) {
	const { project, network, type, attribute, component } = address;
	return queryOptions({
		queryKey: [
			...getGetNetworkSeriesItemQueryKey(
				project,
				network,
				type,
				attribute,
				component,
			),
			"windows",
		],
		queryFn: () => readSeries(address),
	});
}

export interface AttributeAddress {
	project: string;
	network: string;
	type: string;
	attribute: string;
}

export interface AttributeSeries {
	version_id: string;
	timesteps: string[];
	// component -> values; only the components holding a series.
	series: Record<string, ExtendedFloat[]>;
}

// One attribute's series across a type, every window at the first's version. A
// window holds SERIES_WINDOW values in all, shared between the type's components.
export async function readAttributeSeries(
	{ project, network, type, attribute }: AttributeAddress,
	components: number,
): Promise<AttributeSeries> {
	const limit = Math.max(
		1,
		Math.floor(SERIES_WINDOW / Math.max(1, components)),
	);
	const read = (offset: number, version?: string) =>
		getNetworkSeries(project, network, {
			type: [type],
			attribute: [attribute],
			offset,
			limit,
			...(version === undefined ? {} : { version }),
		});
	const first = await read(0);
	const timesteps = [...first.timesteps];
	const series: Record<string, ExtendedFloat[]> = {};
	const add = (window: typeof first) => {
		for (const [component, values] of Object.entries(
			window.series[type]?.[attribute] ?? {},
		)) {
			const held = series[component] ?? [];
			held.push(...values);
			series[component] = held;
		}
	};
	add(first);
	let last = first;
	while (last.timesteps.length === limit) {
		last = await read(timesteps.length, first.version_id);
		timesteps.push(...last.timesteps);
		add(last);
	}
	return { version_id: first.version_id, timesteps, series };
}

export function attributeSeriesQueryOptions(
	address: AttributeAddress,
	components: number,
) {
	const { project, network, type, attribute } = address;
	return queryOptions({
		queryKey: [
			...getGetNetworkSeriesQueryKey(project, network, {
				type: [type],
				attribute: [attribute],
			}),
			"windows",
		],
		queryFn: () => readAttributeSeries(address, components),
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

export function seriesStatistics(
	values: readonly ExtendedFloat[],
): SeriesStatistics {
	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;
	let sum = 0;
	let finite = 0;
	let nan = 0;
	let infinite = 0;
	for (const value of values) {
		if (value === "NaN") {
			nan += 1;
		} else if (typeof value === "string") {
			infinite += 1;
		} else {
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
