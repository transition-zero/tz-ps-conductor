import { useQuery } from "@tanstack/react-query";
import type {
	DerivedValue,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkMeasuresQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useMemo } from "react";
import {
	customColumn,
	measureColumn,
	statisticField,
} from "@/features/components/utils";

// A Store's capacity is its energy capacity, in MWh, so it has no row of these.
function isOffered(measure: string, componentType: string) {
	return !(
		componentType === "Store" &&
		(measure === "optimal_capacity" || measure === "installed_capacity")
	);
}

// Any custom statistic may have a value per component, which only reading it tells, so
// each is listed; a built-in one says so in the framework's description.
export function useStatisticFields(
	framework: string,
	componentType: string,
	custom: readonly DerivedValue[] | undefined,
): FieldDescription[] {
	const published = useQuery({
		...getGetFrameworkMeasuresQueryOptions(framework),
		enabled: framework !== "",
	}).data;
	return useMemo(
		() =>
			componentType === ""
				? []
				: [
						...(published?.measures ?? [])
							.filter(
								(measure) =>
									measure.dimensions.includes("components") &&
									isOffered(measure.name, componentType) &&
									(measure.component_types === null ||
										measure.component_types.includes(componentType)),
							)
							.map((measure) =>
								statisticField(
									measureColumn(measure.name),
									measure.name,
									measure.unit,
								),
							),
						...(custom ?? []).map((statistic) =>
							statisticField(
								customColumn(statistic.name),
								statistic.name,
								statistic.unit ?? "",
							),
						),
					],
		[published, componentType, custom],
	);
}
