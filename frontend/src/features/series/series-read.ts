import { queryOptions } from "@tanstack/react-query";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { NetworkSeriesItem } from "#/sdk/generated/model/networkSeriesItem";
import {
	getGetNetworkResultsQueryKey,
	getGetNetworkResultsQueryOptions,
	getGetNetworkSeriesItemQueryKey,
	getGetNetworkSeriesQueryKey,
	getNetworkSeries,
	getNetworkSeriesItem,
} from "#/sdk/generated/networks/networks";

// The read has no upper limit, so a long series comes in windows. 50,000 values, about
// 1 MB of JSON, take a year of quarter-hours (35,040) in one read.
export const SERIES_WINDOW = 50_000;

// Without `version`, the latest version.
export interface SeriesAddress {
	project: string;
	network: string;
	type: string;
	attribute: string;
	component: string;
	version?: string;
}

export const versionParams = (version: string | undefined) =>
	version === undefined ? undefined : { version };

// Every window after the first is read at the first's version, so a write between
// two windows cannot splice two versions together.
export async function readSeries({
	project,
	network,
	type,
	attribute,
	component,
	version: pinned,
}: SeriesAddress): Promise<NetworkSeriesItem> {
	const read = (offset: number, version?: string) =>
		getNetworkSeriesItem(project, network, type, attribute, component, {
			offset,
			limit: SERIES_WINDOW,
			...(version === undefined ? {} : { version }),
		});
	const first = await read(0, pinned);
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

// A solve's output series are not in the series reads; they come from the results
// of the version it wrote, read whole and shared with the solved grid.
function resultsQueryOptions(
	project: string,
	network: string,
	version?: string,
) {
	return getGetNetworkResultsQueryOptions(
		project,
		network,
		versionParams(version),
	);
}

export function seriesQueryOptions(address: SeriesAddress, output = false) {
	const { project, network, type, attribute, component, version } = address;
	if (output) {
		return queryOptions({
			queryKey: [
				...getGetNetworkResultsQueryKey(
					project,
					network,
					versionParams(version),
				),
				type,
				attribute,
				component,
			],
			queryFn: async ({ client }): Promise<NetworkSeriesItem> => {
				const results = await client.fetchQuery(
					resultsQueryOptions(project, network, version),
				);
				const values = results.outputs[type]?.[attribute]?.[component];
				return {
					version_id: results.version_id ?? version ?? "",
					timesteps: results.snapshots,
					values: Array.isArray(values) ? values : [],
				};
			},
		});
	}
	return queryOptions({
		queryKey: [
			...getGetNetworkSeriesItemQueryKey(
				project,
				network,
				type,
				attribute,
				component,
				versionParams(version),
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
	version?: string;
	components: readonly string[];
}

export interface AttributeSeries {
	version_id: string;
	timesteps: string[];
	// component -> values; only the components holding a series.
	series: Record<string, ExtendedFloat[]>;
}

// A set read is cut into parts, one request each for whole series. A part's names stay
// within READ_BUDGET characters of the query, under common proxy limits, and its values
// within PART_VALUES. The server's DuckDB memory grows with a read's values, and its
// default limit is 1 GiB: 2,000,000 values read within 192 MiB, 4.4 million failed at
// 256 MiB, and 17 million in one read ran out at 1 GiB.
const READ_BUDGET = 6000;
export const PART_VALUES = 2_000_000;

export function seriesParts(
	names: readonly string[],
	valuesOf: (name: string) => number,
): string[][] {
	const parts: string[][] = [];
	let characters = 0;
	let values = 0;
	for (const name of names) {
		const cost = encodeURIComponent(name).length + "&component=".length;
		const held = valuesOf(name);
		const part = parts.at(-1);
		if (
			part === undefined ||
			characters + cost > READ_BUDGET ||
			values + held > PART_VALUES
		) {
			parts.push([name]);
			characters = cost;
			values = held;
		} else {
			part.push(name);
			characters += cost;
			values += held;
		}
	}
	return parts;
}

export interface SetReadSize {
	// The length of the network's time axis, which sizes the parts.
	steps: number;
}

type SeriesWindow = Pick<AttributeSeries, "version_id" | "timesteps"> & {
	series: Record<string, ExtendedFloat[]>;
};

// One attribute's series across a type, every part at the first's version. A part that
// holds one series longer than PART_VALUES is read in windows of PART_VALUES steps, since
// no move of whole components can make it smaller.
export async function readAttributeSeries(
	{
		project,
		network,
		type,
		attribute,
		version: pinned,
		components: named,
	}: AttributeAddress,
	{ steps }: SetReadSize,
): Promise<AttributeSeries> {
	if (named.length === 0) {
		throw new Error("An input series read names no component.");
	}
	const read = async (
		names: readonly string[],
		version?: string,
		window?: { offset: number; limit: number },
	): Promise<SeriesWindow> => {
		const answer = await getNetworkSeries(project, network, {
			type: [type],
			attribute: [attribute],
			component: [...names],
			...window,
			...(version === undefined ? {} : { version }),
		});
		return {
			version_id: answer.version_id,
			timesteps: answer.timesteps,
			series: { ...answer.series[type]?.[attribute] },
		};
	};
	const readPart = async (
		names: readonly string[],
		version?: string,
	): Promise<SeriesWindow> => {
		if (names.length > 1 || steps <= PART_VALUES) {
			return read(names, version);
		}
		const first = await read(names, version, { offset: 0, limit: PART_VALUES });
		const timesteps = [...first.timesteps];
		const values = [...(first.series[names[0] ?? ""] ?? [])];
		let last = first;
		while (last.timesteps.length === PART_VALUES) {
			last = await read(names, first.version_id, {
				offset: timesteps.length,
				limit: PART_VALUES,
			});
			timesteps.push(...last.timesteps);
			values.push(...(last.series[names[0] ?? ""] ?? []));
		}
		return {
			version_id: first.version_id,
			timesteps,
			series: values.length > 0 ? { [names[0] ?? ""]: values } : {},
		};
	};
	const [firstPart = [], ...rest] = seriesParts(named, () => steps);
	const first = await readPart(firstPart, pinned);
	const series = first.series;
	for (const names of rest) {
		Object.assign(series, (await readPart(names, first.version_id)).series);
	}
	return { version_id: first.version_id, timesteps: first.timesteps, series };
}

// An output's series come from the results body, whole, so its address names no
// components.
export function attributeSeriesQueryOptions(
	address: Omit<AttributeAddress, "components">,
	size: SetReadSize,
	output: true,
): ReturnType<typeof outputSeriesQueryOptions>;
export function attributeSeriesQueryOptions(
	address: AttributeAddress,
	size: SetReadSize,
	output?: false,
): ReturnType<typeof inputSeriesQueryOptions>;
export function attributeSeriesQueryOptions(
	address: Omit<AttributeAddress, "components"> &
		Partial<Pick<AttributeAddress, "components">>,
	size: SetReadSize,
	output = false,
) {
	return output
		? outputSeriesQueryOptions(address)
		: inputSeriesQueryOptions(
				{ ...address, components: address.components ?? [] },
				size,
			);
}

function outputSeriesQueryOptions({
	project,
	network,
	type,
	attribute,
	version,
}: Omit<AttributeAddress, "components">) {
	return queryOptions({
		queryKey: [
			...getGetNetworkResultsQueryKey(project, network, versionParams(version)),
			type,
			attribute,
		],
		queryFn: async ({ client }): Promise<AttributeSeries> => {
			const results = await client.fetchQuery(
				resultsQueryOptions(project, network, version),
			);
			return {
				version_id: results.version_id ?? version ?? "",
				timesteps: results.snapshots,
				series: Object.fromEntries(
					Object.entries(results.outputs[type]?.[attribute] ?? {}).filter(
						(entry): entry is [string, number[]] => Array.isArray(entry[1]),
					),
				),
			};
		},
	});
}

function inputSeriesQueryOptions(address: AttributeAddress, size: SetReadSize) {
	const { project, network, type, attribute, version, components } = address;
	return queryOptions({
		queryKey: [
			...getGetNetworkSeriesQueryKey(project, network, {
				type: [type],
				attribute: [attribute],
				component: [...components],
				...versionParams(version),
			}),
			"parts",
		],
		queryFn: () => readAttributeSeries(address, size),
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
