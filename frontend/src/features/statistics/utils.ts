import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { queryOptions } from "@tanstack/react-query";
import type {
	MeasureQuery,
	MeasureValues,
	NetworkMeasures,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getQueryNetworkMeasuresMutationKey,
	queryNetworkMeasures,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { isClientError, problemOf } from "@/lib/errors";

export const isResultsExpired = (error: unknown) =>
	problemOf(error)?.type === "/problems/results-expired";

// A Store's capacity is its energy capacity, in MWh, so it has none of the capacity measures.
export function isOffered(measure: string, componentType: string) {
	return !(
		componentType === "Store" &&
		(measure === "optimal_capacity" || measure === "installed_capacity")
	);
}

// The API names a measure by its identifier alone; one added since is shown as its
// identifier in words.
const MEASURE_LABELS: Readonly<Record<string, MessageDescriptor>> = {
	optimal_capacity: msg`Optimal capacity`,
	installed_capacity: msg`Installed capacity`,
	optimal_energy_capacity: msg`Optimal energy capacity`,
	installed_energy_capacity: msg`Installed energy capacity`,
	supply: msg`Supply`,
	withdrawal: msg`Withdrawal`,
	capex: msg`Capex`,
	opex: msg`Opex`,
	start_up_opex: msg`Start-up opex`,
	shut_down_opex: msg`Shut-down opex`,
	revenue: msg`Revenue`,
	congestion_rent: msg`Congestion rent`,
	load_weighted_price: msg`Load-weighted price`,
	capacity_factor: msg`Capacity factor`,
	curtailment: msg`Curtailment`,
	market_value: msg`Market value`,
};

const inWords = (identifier: string) => {
	const words = identifier.replaceAll("_", " ");
	return words.charAt(0).toUpperCase() + words.slice(1);
};

export const measureLabel = (i18n: I18n, measure: string) => {
	const known = Object.hasOwn(MEASURE_LABELS, measure)
		? MEASURE_LABELS[measure]
		: undefined;
	return known === undefined ? inWords(measure) : i18n._(known);
};

/**
 * Whether a measures read answered that the measures job is still working some out,
 * which a later read of the same query answers; `only` narrows it to one measure. A
 * refused read is never polled.
 */
export const measuresComputing = (
	data: NetworkMeasures | undefined,
	error: unknown,
	only?: string,
) =>
	data !== undefined &&
	!isClientError(error) &&
	(only === undefined
		? data.measures_computing.length > 0
		: data.measures_computing.includes(only));

/**
 * The network whose stored results a measures read answers from. Without a `version`
 * the server reads the one holding the latest results, as it does for the rest of the
 * page.
 */
export interface MeasuresTarget {
	project: string;
	name: string;
	version?: string;
	// What the server will answer for, where no version names it: an unversioned
	// warehouse keeps one version, so a new solve changes only this. It is part of the
	// key and never part of the request.
	results?: string | null;
}

export function measuresQueryOptions(
	{ project, name, version, results }: MeasuresTarget,
	query: MeasureQuery,
) {
	const params = version === undefined ? undefined : { version };
	return queryOptions({
		queryKey: [
			...getQueryNetworkMeasuresMutationKey(),
			project,
			name,
			version,
			{ results },
			query,
		],
		queryFn: ({ signal }) =>
			queryNetworkMeasures(project, name, query, params, { signal }),
		refetchInterval: ({ state }) =>
			measuresComputing(state.data, state.error) ? RUN_POLL_MS : false,
	});
}

export interface MeasureSeries {
	target: MeasuresTarget;
	measure: string;
	label: string;
	unit: string;
	keys: readonly string[];
	// The row's value under each of `keys`; none is null, as a filter cannot pick a gap.
	group: readonly string[];
	filters: StatisticsFilters;
	name: string;
}

export const measureSeriesQueryOptions = ({
	target,
	measure,
	keys,
	group,
	filters,
}: MeasureSeries) =>
	measuresQueryOptions(target, {
		measures: [measure],
		group_by: [...keys],
		filters: {
			...filters,
			...Object.fromEntries(keys.map((key, at) => [key, [group[at] ?? ""]])),
		},
		over_time: true,
	});

export const MEASURE_COLUMN = "measure:";

export const measureColumnId = (measure: string) =>
	`${MEASURE_COLUMN}${measure}`;

export const BY_COMPONENT = "component";
export const BY_COMPONENT_TYPE = "component_type";

// Calliope's keys are `nodes` and `techs`, each naming one node or tech.
const KEY_LABELS: Readonly<Record<string, MessageDescriptor>> = {
	[BY_COMPONENT]: msg`Component`,
	[BY_COMPONENT_TYPE]: msg`Component type`,
	carrier: msg`Carrier`,
	bus: msg`Bus`,
	nodes: msg`Node`,
	techs: msg`Tech`,
};

export const keyLabel = (i18n: I18n, key: string) => {
	const known = Object.hasOwn(KEY_LABELS, key) ? KEY_LABELS[key] : undefined;
	return known === undefined ? inWords(key) : i18n._(known);
};

// A branch's ends: too fine to group or filter by, beside its own bus.
const LEFT_OUT = new Set(["bus0", "bus1"]);

export const offeredKeys = (measureKeys: readonly string[]) =>
	measureKeys.filter((key) => !LEFT_OUT.has(key));

export const groupings = (measureKeys: readonly string[]) => [
	BY_COMPONENT,
	BY_COMPONENT_TYPE,
	...measureKeys,
];

// The first of these a framework offers is its default: PyPSA's carrier, Calliope's tech.
const DEFAULT_KEYS = ["carrier", "techs"];

/**
 * `asked` where the framework offers it, else its default grouping.
 * @example
 * grouping(["carrier", "bus"], "bus"); // "bus"
 * grouping(["nodes", "techs"], "carrier"); // "techs"
 */
export function grouping(
	measureKeys: readonly string[],
	asked: string | undefined,
) {
	if (asked !== undefined && groupings(measureKeys).includes(asked))
		return asked;
	return (
		DEFAULT_KEYS.find((key) => measureKeys.includes(key)) ??
		measureKeys[0] ??
		BY_COMPONENT_TYPE
	);
}

// PyPSA's and Calliope's word for money, as neither fixes a currency.
const MONEY_UNITS = new Set(["currency", "cost"]);

/** A unit as the Overview's card shows it: none for money. */
export const cardUnit = (unit: string | null | undefined) =>
	unit != null && MONEY_UNITS.has(unit) ? null : unit;

const CARD_MEASURES = ["optimal_capacity", "supply", "capex", "opex"];

/**
 * The four measures the Overview's card totals: these where the framework has them,
 * then its others in their own order.
 * @example
 * cardMeasures(["supply", "withdrawal", "opex", "curtailment", "revenue"]);
 * // ["supply", "opex", "withdrawal", "curtailment"]
 */
export function cardMeasures(offered: readonly string[]) {
	const preferred = CARD_MEASURES.filter((each) => offered.includes(each));
	const rest = offered.filter((each) => !CARD_MEASURES.includes(each));
	return [...preferred, ...rest].slice(0, CARD_MEASURES.length);
}

export function tabGroupings(measureKeys: readonly string[]) {
	const first = grouping(measureKeys, undefined);
	return [...new Set([first, BY_COMPONENT_TYPE, BY_COMPONENT, ...measureKeys])];
}

/** The keys a grouping reads by: a component is named within its type. */
export const groupKeys = (grouped: string) =>
	grouped === BY_COMPONENT ? [BY_COMPONENT_TYPE, BY_COMPONENT] : [grouped];

export type StatisticsFilters = Record<string, string[]>;

// A row's measure over time, open beside the table: the row by its value under each
// of the grouping's keys.
export interface StatisticsSeriesSearch {
	measure: string;
	row: string[];
}

export interface StatisticsSearch {
	group?: string;
	series?: StatisticsSeriesSearch;
	filter?: StatisticsFilters;
}

const isSeriesSearch = (value: unknown): value is StatisticsSeriesSearch =>
	typeof value === "object" &&
	value !== null &&
	"measure" in value &&
	typeof value.measure === "string" &&
	"row" in value &&
	Array.isArray(value.row) &&
	value.row.every((each) => typeof each === "string");

/**
 * The unit of the measure `series` names, when the table holds its row with a total
 * and the measure runs over time: what a cell offers as a series.
 */
export function seriesUnit(
	measures: NetworkMeasures,
	keys: readonly string[],
	{ measure, row }: StatisticsSeriesSearch,
): string | undefined {
	const held = measures.measures.find(({ name }) => name === measure);
	if (
		held === undefined ||
		!held.dimensions.includes("time") ||
		row.length !== keys.length
	)
		return undefined;
	const found = held.rows.some(
		({ group, total }) =>
			total != null && keys.every((key, at) => group[key] === row[at]),
	);
	return found ? held.unit : undefined;
}

export const sameRow = (
	series: MeasureSeries,
	keys: readonly string[],
	{ measure, row }: StatisticsSeriesSearch,
) =>
	series.measure === measure &&
	series.keys.length === keys.length &&
	series.keys.every((each, at) => each === keys[at]) &&
	series.group.length === row.length &&
	series.group.every((each, at) => each === row[at]);

export const sameSeries = (
	a: MeasureSeries | undefined,
	b: MeasureSeries | undefined,
) => JSON.stringify(a) === JSON.stringify(b);

function filtersOf(value: unknown): StatisticsFilters | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return undefined;
	const kept = Object.entries(value).filter(
		(entry): entry is [string, string[]] =>
			Array.isArray(entry[1]) &&
			entry[1].length > 0 &&
			entry[1].every((each) => typeof each === "string"),
	);
	return kept.length === 0 ? undefined : Object.fromEntries(kept);
}

export function validateStatisticsSearch(
	search: Record<string, unknown>,
): StatisticsSearch {
	const group =
		typeof search.group === "string" && search.group !== ""
			? search.group
			: undefined;
	const filter = filtersOf(search.filter);
	return {
		...(group !== undefined && { group }),
		...(filter !== undefined && { filter }),
		...(group !== undefined &&
			isSeriesSearch(search.series) && {
				series: { measure: search.series.measure, row: search.series.row },
			}),
	};
}

type Group = (string | null)[];

export interface StatisticsRow {
	id: string;
	group: Group;
	totals: (number | undefined)[];
}

function compareGroups(a: Group, b: Group): number {
	for (const [index, left] of a.entries()) {
		const right = b[index] ?? null;
		if (left === right) continue;
		if (left === null) return -1;
		if (right === null) return 1;
		return left.localeCompare(right);
	}
	return 0;
}

export function tabulate({ group_by: keys, measures }: NetworkMeasures): {
	keys: string[];
	measures: MeasureValues[];
	rows: StatisticsRow[];
} {
	const groups = new Map<string, Group>();
	const totals = measures.map((measure) => {
		const byGroup = new Map<string, number>();
		for (const row of measure.rows) {
			const group = keys.map((key) => row.group[key] ?? null);
			const id = JSON.stringify(group);
			groups.set(id, group);
			byGroup.set(id, row.total);
		}
		return byGroup;
	});
	return {
		keys,
		measures,
		rows: [...groups.entries()]
			.sort(([, a], [, b]) => compareGroups(a, b))
			.map(([id, group]) => ({
				id,
				group,
				totals: totals.map((byGroup) => byGroup.get(id)),
			})),
	};
}

export const ADD_CUSTOM_STATISTIC = "data-add-custom-statistic";

export const addCustomStatisticButton = () =>
	document.querySelector<HTMLElement>(`[${ADD_CUSTOM_STATISTIC}]`);
