import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { measuresQueryOptions } from "#/features/statistics/built-in-statistics";
import { derivedValuesQueryOptions } from "#/features/statistics/custom-statistics";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import { getGetFrameworkMeasuresQueryOptions } from "#/sdk/generated/registry/registry";

const MEASURE = "measure:";
const STATISTIC = "statistic:";

export const isStatisticName = (name: string) =>
	name.startsWith(MEASURE) || name.startsWith(STATISTIC);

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

// Only a solved version has a run to read, and only a statistic with a component
// dimension has one value per component.
export function useStatisticFields({
	framework,
	runId,
	versionId,
	hasCustom,
	componentType,
}: {
	framework: string;
	runId: string | undefined;
	versionId: string | undefined;
	hasCustom: boolean;
	componentType: string;
}) {
	const published = useQuery({
		...getGetFrameworkMeasuresQueryOptions(framework),
		enabled: runId !== undefined,
	}).data;
	const derived = useQuery(
		derivedValuesQueryOptions(
			runId,
			versionId,
			runId !== undefined && hasCustom,
		),
	).data;
	return useMemo(() => {
		const fields: FieldDescription[] = [];
		const values: ByComponent = {};
		if (runId === undefined) {
			return { fields, values };
		}
		for (const measure of published?.measures ?? []) {
			if (measure.dimensions.includes("components")) {
				fields.push(
					statisticField(MEASURE + measure.name, measure.name, measure.unit),
				);
			}
		}
		for (const statistic of derived?.derived_values ?? []) {
			if (statistic.value?.dimensions.includes("components")) {
				const id = STATISTIC + statistic.name;
				fields.push(statisticField(id, statistic.name, statistic.unit));
				for (const row of statistic.value.rows) {
					if (row.component_type === componentType && row.component !== null) {
						put(values, row.component, id, row.total);
					}
				}
			}
		}
		return { fields, values };
	}, [runId, published, derived, componentType]);
}

// The built-in statistics are read only once one is pinned.
export function useMeasureValues(
	runId: string | undefined,
	componentType: string,
	chosen: ReadonlySet<string>,
): ByComponent {
	const pinned = [...chosen].some((name) => name.startsWith(MEASURE));
	const read = useQuery(
		measuresQueryOptions(
			runId ?? "",
			{
				group_by: ["component_type", "component"],
				filters: { component_type: [componentType] },
			},
			runId !== undefined && pinned,
		),
	).data;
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
