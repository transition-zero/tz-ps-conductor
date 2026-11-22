import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type {
	DerivedValue,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkMeasuresQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useEffect, useMemo, useRef } from "react";
import {
	customColumn,
	measureColumn,
	signatureOf,
	statisticField,
} from "@/features/components/utils";
import { problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

// A Store's capacity is its energy capacity, in MWh, so it has no row of these.
function isOffered(measure: string, componentType: string) {
	return !(
		componentType === "Store" &&
		(measure === "optimal_capacity" || measure === "installed_capacity")
	);
}

const NO_FIELDS: FieldDescription[] = [];

// The API names a measure by its identifier alone.
const readable = (measure: string) => {
	const words = measure.replaceAll("_", " ");
	return words.charAt(0).toUpperCase() + words.slice(1);
};

// Any custom statistic may have a value per component, which only reading it tells, so
// each is listed; a built-in one says so in the framework's description.
export function useStatisticFields(
	framework: string,
	componentType: string,
	custom: readonly DerivedValue[] | undefined,
	// Whether the statistics are in view, so a failed read of the list is told.
	inView: boolean,
): {
	fields: FieldDescription[];
	measuresKnown: boolean;
} {
	const { t } = useLingui();
	// Until the server says it keeps run measures, none is offered.
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const keepsMeasures = capabilities.data?.run_measures.is_available === true;
	const measures = useQuery({
		...getGetFrameworkMeasuresQueryOptions(framework),
		enabled: framework !== "" && keepsMeasures,
	});
	const published = measures.data;
	const measuresKnown =
		componentType !== "" &&
		(capabilities.isFetched || capabilities.data !== undefined) &&
		(!keepsMeasures || measures.isFetched || published !== undefined);
	const listed = useMemo(
		() =>
			componentType === ""
				? NO_FIELDS
				: [
						...((keepsMeasures && published?.measures) || [])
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
									readable(measure.name),
									measure.unit,
									measure.description,
								),
							),
						...(custom ?? []).map((statistic) =>
							statisticField(
								customColumn(statistic.name),
								statistic.name,
								statistic.unit ?? "",
								statistic.description ?? "",
							),
						),
					],
		[keepsMeasures, published, componentType, custom],
	);
	const failure = inView ? measures.error : null;
	const told = useRef(new Set<string>());
	useEffect(() => {
		if (failure === null) return;
		const signature = JSON.stringify([framework, signatureOf(failure)]);
		if (told.current.has(signature)) return;
		told.current.add(signature);
		toast.add({
			title: t`Couldn't read the statistics.`,
			description: problemOf(failure)?.detail ?? undefined,
			type: "error",
		});
	}, [failure, framework, t]);
	// A new empty list would rebuild every grid column for nothing.
	return {
		fields: listed.length === 0 ? NO_FIELDS : listed,
		measuresKnown,
	};
}
