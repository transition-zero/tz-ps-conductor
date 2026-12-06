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
import { isOffered, measureLabel } from "@/features/statistics/utils";
import { problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

const NO_FIELDS: FieldDescription[] = [];

// Any custom statistic may have a value per component, which only reading it tells, so
// each is listed; a built-in one says so in the framework's description.
export function useStatisticFields(
	framework: string,
	componentType: string,
	custom: readonly DerivedValue[] | undefined,
	// Whether the statistics are in view, so a failed read of the list is told.
	inView: boolean,
	// False while the table is not shown: nothing is read.
	enabled = true,
): {
	fields: FieldDescription[];
	measuresKnown: boolean;
	// The server's word on why it keeps no run measures, where it keeps none.
	measuresOff: string | undefined;
	// The measures the type is offered could not be read, so they are unknown.
	measuresFailed: boolean;
	// A measure any run of the framework has, whose read tells the run's backfill.
	probe: string | undefined;
} {
	const { t, i18n } = useLingui();
	// Until the server says it keeps run measures, none is offered.
	const capabilities = useQuery({
		...getGetCapabilitiesQueryOptions(),
		enabled,
	});
	const runMeasures = capabilities.data?.run_measures;
	const keepsMeasures = runMeasures?.is_available === true;
	const measures = useQuery({
		...getGetFrameworkMeasuresQueryOptions(framework),
		enabled: enabled && framework !== "" && keepsMeasures,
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
									measureLabel(i18n, measure.name),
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
		[keepsMeasures, published, componentType, custom, i18n],
	);
	const probe = keepsMeasures
		? published?.measures.find((measure) =>
				measure.dimensions.includes("components"),
			)?.name
		: undefined;
	const failure =
		enabled && inView ? (capabilities.error ?? measures.error) : null;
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
		measuresOff:
			runMeasures === undefined || keepsMeasures
				? undefined
				: runMeasures.detail,
		measuresFailed:
			(runMeasures === undefined && capabilities.isError) ||
			(keepsMeasures && published === undefined && measures.isError),
		probe,
	};
}
