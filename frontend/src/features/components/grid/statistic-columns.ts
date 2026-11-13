import { useQuery } from "@tanstack/react-query";
import type { DerivedValue } from "@tz-ps-composer/sdk/generated/model/derivedValue";
import type { FieldDescription } from "@tz-ps-composer/sdk/generated/model/fieldDescription";
import { getGetNetworkDerivedValueResultsQueryOptions } from "@tz-ps-composer/sdk/generated/networks/networks";
import { getGetFrameworkMeasuresQueryOptions } from "@tz-ps-composer/sdk/generated/registry/registry";
import { useMemo } from "react";
import { measuresQueryOptions } from "#/features/statistics/built-in-statistics";
import { derivedValuesQueryOptions } from "#/features/statistics/custom-statistics";

const MEASURE = "measure:";
const STATISTIC = "statistic:";

export const isStatisticName = (name: string) =>
	name.startsWith(MEASURE) || name.startsWith(STATISTIC);

const ENERGY_CAPACITIES = [
	"optimal_energy_capacity",
	"installed_energy_capacity",
];

// A Store has no capacity in MW, and the energy capacities hold a row for these two
// types alone.
const STORAGE_TYPES = ["Store", "StorageUnit"];

function isOffered(measure: string, componentType: string) {
	if (ENERGY_CAPACITIES.includes(measure)) {
		return STORAGE_TYPES.includes(componentType);
	}
	return !(
		componentType === "Store" &&
		(measure === "optimal_capacity" || measure === "installed_capacity")
	);
}

export function defaultStatistics(componentType: string): string[] {
	return STORAGE_TYPES.includes(componentType)
		? ENERGY_CAPACITIES.map((measure) => MEASURE + measure)
		: [];
}

type ByComponent = Record<string, Record<string, number>>;

function statisticField(
	name: string,
	displayName: string,
	unit: string,
): FieldDescription {
	return {
		name,
		display_name: displayName,
		value_type: "float",
		unit: unit === "" ? null : unit,
		default: null,
		required: null,
		series_support: "none",
		is_output: true,
		kind: "result",
		curve: null,
		references: null,
		default_rank: null,
		group: null,
		paired_input: null,
	};
}

function put(
	values: ByComponent,
	component: string,
	id: string,
	total: unknown,
) {
	if (typeof total === "number") {
		values[component] = { ...values[component], [id]: total };
	}
}

// Any custom statistic may have a value per component, which only reading it tells, so
// each is listed; a built-in one says so in the framework's description.
export function useStatisticFields(
	framework: string,
	componentType: string,
	custom: readonly DerivedValue[] | undefined,
): FieldDescription[] {
	const published = useQuery(
		getGetFrameworkMeasuresQueryOptions(framework),
	).data;
	return useMemo(
		() => [
			...(published?.measures ?? [])
				.filter(
					(measure) =>
						measure.dimensions.includes("components") &&
						isOffered(measure.name, componentType) &&
						(measure.component_types === null ||
							measure.component_types.includes(componentType)),
				)
				.map((measure) =>
					statisticField(MEASURE + measure.name, measure.name, measure.unit),
				),
			...(custom ?? []).map((statistic) =>
				statisticField(
					STATISTIC + statistic.name,
					statistic.name,
					statistic.unit ?? "",
				),
			),
		],
		[published, componentType, custom],
	);
}

interface StatisticReads {
	runId: string | undefined;
	// The network's version, so an edit to its statistics reads them again.
	versionId: string | undefined;
	// Given, the custom statistics are those of `versionId`, not the network's current.
	network: { project: string; name: string } | undefined;
	componentType: string;
	fields: readonly FieldDescription[];
	shown: ReadonlySet<string>;
}

export function useStatisticValues({
	runId,
	versionId,
	network,
	componentType,
	fields,
	shown,
}: StatisticReads): ByComponent {
	const measured = useMeasureValues(runId, componentType, shown);
	const wanted =
		runId !== undefined &&
		fields.some(({ name }) => name.startsWith(STATISTIC) && shown.has(name));
	const ofRun = useQuery(
		derivedValuesQueryOptions(
			runId,
			versionId,
			wanted && network === undefined,
		),
	).data;
	const ofVersion = useQuery(
		getGetNetworkDerivedValueResultsQueryOptions(
			network?.project ?? "",
			network?.name ?? "",
			{ version: versionId },
			{ query: { enabled: wanted && network !== undefined } },
		),
	).data;
	const derived = network === undefined ? ofRun : ofVersion;
	return useMemo(() => {
		const values: ByComponent = { ...measured };
		for (const statistic of derived?.derived_values ?? []) {
			if (statistic.value?.dimensions.includes("components")) {
				for (const row of statistic.value.rows) {
					if (row.component_type === componentType && row.component !== null) {
						put(values, row.component, STATISTIC + statistic.name, row.total);
					}
				}
			}
		}
		return values;
	}, [measured, derived, componentType]);
}

// The built-in statistics are read only once one is shown.
function useMeasureValues(
	runId: string | undefined,
	componentType: string,
	chosen: ReadonlySet<string>,
): ByComponent {
	const pinned = [...chosen].some((name) => name.startsWith(MEASURE));
	const query = useQuery(
		measuresQueryOptions(
			runId ?? "",
			{
				group_by: ["component_type", "component"],
				filters: { component_type: [componentType] },
			},
			runId !== undefined && pinned,
		),
	);
	// The options keep the previous run's data as a placeholder, which here would show a
	// run's values on a version that no longer holds them.
	const read =
		runId === undefined || query.isPlaceholderData ? undefined : query.data;
	return useMemo(() => {
		const values: ByComponent = {};
		for (const measure of read?.measures ?? []) {
			for (const row of measure.rows) {
				if (row.group.component_type === componentType && row.group.component) {
					put(values, row.group.component, MEASURE + measure.name, row.total);
				}
			}
		}
		return values;
	}, [read, componentType]);
}

export function withStatistics(
	base: ByComponent,
	skip: ReadonlySet<string>,
	...statistics: ByComponent[]
): ByComponent {
	const values: ByComponent = { ...base };
	for (const held of statistics) {
		for (const [component, byId] of Object.entries(held)) {
			if (!skip.has(component)) {
				values[component] = { ...values[component], ...byId };
			}
		}
	}
	return values;
}
