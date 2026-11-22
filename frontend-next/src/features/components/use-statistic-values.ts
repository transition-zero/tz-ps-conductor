import {
	keepPreviousData,
	queryOptions,
	useQuery,
} from "@tanstack/react-query";
import type { MeasureQuery } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkDerivedValueResultsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetRunDerivedValuesQueryKey,
	getGetRunDerivedValuesQueryOptions,
	getQueryRunMeasuresMutationKey,
	queryRunMeasures,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useMemo } from "react";
import {
	customColumn,
	measureColumn,
	type OutputValues,
	statisticKind,
} from "@/features/components/utils";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { isClientError } from "@/lib/errors";

type ByComponent = Record<string, Record<string, number>>;

// A run's results may still wait on the measures backfill, which answers no rows until
// it ends.
const whileComputing = ({
	state,
}: {
	state: { data: { measures_computing: string[] } | undefined; error: unknown };
}) =>
	(state.data?.measures_computing.length ?? 0) > 0 &&
	!isClientError(state.error)
		? RUN_POLL_MS
		: false;

function measuresQueryOptions(
	id: string,
	query: MeasureQuery,
	enabled: boolean,
) {
	return queryOptions({
		queryKey: [...getQueryRunMeasuresMutationKey(), id, query],
		queryFn: ({ signal }) => queryRunMeasures(id, query, { signal }),
		placeholderData: keepPreviousData,
		enabled,
		refetchInterval: whileComputing,
	});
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

export interface StatisticReads {
	// The run that wrote the shown version's results; undefined when it holds none.
	runId: string | undefined;
	// The shown version, so an edit to the network's statistics reads them again.
	versionId: string | undefined;
	// Given, the custom statistics are those of `versionId`, not the network's current.
	network: { project: string; name: string } | undefined;
	componentType: string;
	shown: ReadonlySet<string>;
}

// Each kind is read only once a column of it shows.
export function useStatisticValues({
	runId,
	versionId,
	network,
	componentType,
	shown,
}: StatisticReads): OutputValues {
	const kinds = new Set([...shown].map(statisticKind));
	const measured = useQuery(
		measuresQueryOptions(
			runId ?? "",
			{
				group_by: ["component_type", "component"],
				filters: { component_type: [componentType] },
			},
			runId !== undefined && kinds.has("measure"),
		),
	);
	// The options keep the previous run's data as a placeholder, which here would show a
	// run's values on a version that no longer holds them.
	const measures =
		runId === undefined || measured.isPlaceholderData
			? undefined
			: measured.data;
	const wanted = runId !== undefined && kinds.has("custom");
	const ofRun = useQuery({
		...getGetRunDerivedValuesQueryOptions(runId ?? "", {
			query: {
				queryKey: [...getGetRunDerivedValuesQueryKey(runId ?? ""), versionId],
				refetchInterval: whileComputing,
			},
		}),
		enabled: wanted && network === undefined,
	}).data;
	const ofVersion = useQuery({
		...getGetNetworkDerivedValueResultsQueryOptions(
			network?.project ?? "",
			network?.name ?? "",
			{ version: versionId },
		),
		enabled: wanted && network !== undefined,
	}).data;
	const derived = network === undefined ? ofRun : ofVersion;
	return useMemo(() => {
		const values: ByComponent = {};
		for (const measure of measures?.measures ?? []) {
			for (const row of measure.rows) {
				const component = row.group.component;
				if (row.group.component_type === componentType && component) {
					put(values, component, measureColumn(measure.name), row.total);
				}
			}
		}
		if (runId !== undefined) {
			for (const statistic of derived?.derived_values ?? []) {
				if (statistic.value?.dimensions.includes("components")) {
					for (const row of statistic.value.rows) {
						if (
							row.component_type === componentType &&
							row.component !== null
						) {
							put(
								values,
								row.component,
								customColumn(statistic.name),
								row.total,
							);
						}
					}
				}
			}
		}
		return values;
	}, [measures, derived, componentType, runId]);
}
