import { useLingui } from "@lingui/react/macro";
import { queryOptions, useQuery } from "@tanstack/react-query";
import type {
	FieldDescription,
	MeasureQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkDerivedValueResultsQueryKey,
	getGetNetworkDerivedValueResultsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetRunDerivedValuesQueryKey,
	getGetRunDerivedValuesQueryOptions,
	getQueryRunMeasuresMutationKey,
	queryRunMeasures,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useEffect, useMemo } from "react";
import {
	customColumn,
	measureColumn,
	type OutputValues,
	statisticKind,
} from "@/features/components/utils";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { isClientError, problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

type ByComponent = Record<string, Record<string, number>>;

const isComputing = (data: { measures_computing: string[] } | undefined) =>
	(data?.measures_computing.length ?? 0) > 0;

// A run's results may still wait on the measures backfill, which answers no rows until
// it ends.
const whileComputing = ({
	state,
}: {
	state: { data: { measures_computing: string[] } | undefined; error: unknown };
}) =>
	isComputing(state.data) && !isClientError(state.error) ? RUN_POLL_MS : false;

function measuresQueryOptions(
	id: string,
	query: MeasureQuery,
	enabled: boolean,
) {
	return queryOptions({
		queryKey: [...getQueryRunMeasuresMutationKey(), id, query],
		queryFn: ({ signal }) => queryRunMeasures(id, query, { signal }),
		enabled,
		refetchInterval: whileComputing,
	});
}

function put(
	values: ByComponent,
	component: string,
	column: string,
	total: unknown,
) {
	if (typeof total === "number") {
		values[component] = { ...values[component], [column]: total };
	}
}

export interface StatisticReads {
	// The run that wrote the shown version's results; undefined when it holds none.
	runId: string | undefined;
	// The version the grid's rows are of.
	versionId: string | undefined;
	// Given, the custom statistics are those of `versionId`, not the network's current.
	network: { project: string; name: string } | undefined;
	componentType: string;
	fields: readonly FieldDescription[];
	shown: ReadonlySet<string>;
}

export interface StatisticValues {
	values: OutputValues;
	// While true, a shown statistic's cells are not all read yet.
	loading: boolean;
}

// Only the statistics a column shows are read.
export function useStatisticValues({
	runId,
	versionId,
	network,
	componentType,
	fields,
	shown,
}: StatisticReads): StatisticValues {
	const { t } = useLingui();
	const measureFields = fields.filter(
		(each) => statisticKind(each.name) === "measure",
	);
	const shownMeasures = measureFields
		.filter((each) => shown.has(each.name))
		.map((each) => each.display_name)
		.sort();
	const shownCustom = fields.filter(
		(each) => statisticKind(each.name) === "custom" && shown.has(each.name),
	);
	const customWanted = runId !== undefined && shownCustom.length > 0;
	// A version's own custom statistics say nothing of the backfill, so one measure of
	// the run is read for its `measures_computing`.
	const probe =
		network !== undefined && customWanted && shownMeasures.length === 0
			? measureFields[0]?.display_name
			: undefined;
	const measured = useQuery(
		measuresQueryOptions(
			runId ?? "",
			probe === undefined
				? {
						measures: shownMeasures,
						group_by: ["component_type", "component"],
						filters: { component_type: [componentType] },
					}
				: { measures: [probe], group_by: [] },
			runId !== undefined && (shownMeasures.length > 0 || probe !== undefined),
		),
	);
	const computing = isComputing(measured.data);
	const statusKnown =
		measured.data !== undefined ||
		measured.error !== null ||
		(shownMeasures.length === 0 && probe === undefined);
	const ofRun = useQuery({
		...getGetRunDerivedValuesQueryOptions(runId ?? "", {
			query: {
				queryKey: [...getGetRunDerivedValuesQueryKey(runId ?? ""), versionId],
				refetchInterval: whileComputing,
			},
		}),
		enabled: customWanted && network === undefined,
	});
	const versionParams = { version: versionId };
	const ofVersion = useQuery({
		...getGetNetworkDerivedValueResultsQueryOptions(
			network?.project ?? "",
			network?.name ?? "",
			versionParams,
			{
				query: {
					// Read again once the backfill ends.
					queryKey: [
						...getGetNetworkDerivedValueResultsQueryKey(
							network?.project ?? "",
							network?.name ?? "",
							versionParams,
						),
						computing,
					],
				},
			},
		),
		enabled: customWanted && network !== undefined && statusKnown,
	});
	const derived = network === undefined ? ofRun : ofVersion;
	const reads = [measured, derived];
	const loading =
		reads.some((each) => each.isLoading) ||
		(customWanted && network !== undefined && !statusKnown) ||
		computing ||
		isComputing(ofRun.data);
	const failure = reads.find((each) => each.error !== null)?.error;
	useEffect(() => {
		if (failure)
			toast.add({
				title: t`Couldn't read the statistics.`,
				description: problemOf(failure)?.detail,
				type: "error",
			});
	}, [failure, t]);
	const customNames = shownCustom.map((each) => each.display_name).join("\n");
	const measureNames = shownMeasures.join("\n");
	const measures = probe === undefined ? measured.data : undefined;
	const custom = runId === undefined ? undefined : derived.data;
	const values = useMemo(() => {
		const wantedMeasures = new Set(measureNames.split("\n"));
		const wantedCustom = new Set(customNames.split("\n"));
		// A component may be named `__proto__`.
		const values: ByComponent = Object.create(null);
		for (const measure of measures?.measures ?? []) {
			if (!wantedMeasures.has(measure.name)) continue;
			for (const row of measure.rows) {
				const component = row.group.component;
				if (row.group.component_type === componentType && component) {
					put(values, component, measureColumn(measure.name), row.total);
				}
			}
		}
		for (const statistic of custom?.derived_values ?? []) {
			if (
				!wantedCustom.has(statistic.name) ||
				!statistic.value?.dimensions.includes("components")
			)
				continue;
			for (const row of statistic.value.rows) {
				if (row.component_type === componentType && row.component !== null) {
					put(values, row.component, customColumn(statistic.name), row.total);
				}
			}
		}
		return values;
	}, [measures, custom, componentType, measureNames, customNames]);
	return { values, loading };
}
