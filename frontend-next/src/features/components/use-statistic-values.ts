import { useLingui } from "@lingui/react/macro";
import {
	queryOptions,
	type UseQueryResult,
	useQueries,
	useQuery,
} from "@tanstack/react-query";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkDerivedValueResultsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getQueryRunMeasuresMutationKey,
	queryRunMeasures,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useEffect, useMemo, useRef } from "react";
import {
	customColumn,
	measureColumn,
	type OutputValues,
	statisticKind,
	statisticOf,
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

// One measure a query, so ticking another reads it alone.
function measureQueryOptions(id: string, componentType: string, name: string) {
	return queryOptions({
		queryKey: [...getQueryRunMeasuresMutationKey(), id, componentType, name],
		queryFn: ({ signal }) =>
			queryRunMeasures(
				id,
				{
					measures: [name],
					group_by: ["component_type", "component"],
					filters: { component_type: [componentType] },
				},
				{ signal },
			),
		refetchInterval: whileComputing,
	});
}

type MeasureResult = UseQueryResult<
	Awaited<ReturnType<typeof queryRunMeasures>>
>;

// Module-level, so the combined result keeps its identity while no read changes.
function combine(results: MeasureResult[]) {
	return {
		data: results.map((each) => each.data),
		errors: results.map((each) => each.error),
		loading: results.some((each) => each.isLoading),
		computing: results.some(
			(each) => each.error === null && isComputing(each.data),
		),
		answered: results.some(
			(each) => each.data !== undefined || each.error !== null,
		),
	};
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

const signatureOf = (error: unknown) => {
	const problem = problemOf(error);
	return JSON.stringify([
		problem?.type ?? null,
		problem?.status ?? null,
		problem?.detail ?? (error instanceof Error ? error.message : null),
	]);
};

export interface StatisticReads {
	// The run that wrote the rows' version's results; undefined when it holds none.
	runId: string | undefined;
	// The version the grid's rows are of.
	versionId: string | undefined;
	network: { project: string; name: string };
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
	const { offered, shownMeasures, shownCustom } = useMemo(() => {
		const ofKind = (kind: "measure" | "custom") =>
			fields
				.filter((each) => statisticKind(each.name) === kind)
				.map((each) => each.name);
		const measures = ofKind("measure");
		return {
			offered: measures.map(statisticOf),
			shownMeasures: measures
				.filter((each) => shown.has(each))
				.map(statisticOf),
			shownCustom: new Set(
				ofKind("custom")
					.filter((each) => shown.has(each))
					.map(statisticOf),
			),
		};
	}, [fields, shown]);
	const customWanted =
		runId !== undefined && versionId !== undefined && shownCustom.size > 0;
	// A version's custom statistics say nothing of the backfill, which the run's
	// measures do.
	const probe =
		customWanted && shownMeasures.length === 0 ? offered[0] : undefined;
	const queried = probe === undefined ? shownMeasures : [probe];
	const measured = useQueries({
		queries: queried.map((name) => ({
			...measureQueryOptions(runId ?? "", componentType, name),
			enabled: runId !== undefined,
		})),
		combine,
	});
	const computing = measured.computing;
	const statusKnown = queried.length === 0 || measured.answered;
	const custom = useQuery({
		...getGetNetworkDerivedValueResultsQueryOptions(
			network.project,
			network.name,
			{ version: versionId },
		),
		enabled: customWanted && statusKnown,
	});
	const wasComputing = useRef(computing);
	const { refetch } = custom;
	useEffect(() => {
		if (wasComputing.current && !computing && customWanted) void refetch();
		wasComputing.current = computing;
	}, [computing, customWanted, refetch]);
	const loading =
		measured.loading ||
		computing ||
		(customWanted && (!statusKnown || custom.isLoading));
	const failures = [
		...measured.errors,
		customWanted ? custom.error : null,
	].filter((each) => each !== null);
	const failure = failures[0];
	const signature = failure === undefined ? undefined : signatureOf(failure);
	const toasted = useRef<{ run: string | undefined; seen: Set<string> }>({
		run: runId,
		seen: new Set(),
	});
	useEffect(() => {
		if (toasted.current.run !== runId)
			toasted.current = { run: runId, seen: new Set() };
		if (signature === undefined || toasted.current.seen.has(signature)) return;
		toasted.current.seen.add(signature);
		toast.add({
			title: t`Couldn't read the statistics.`,
			description: problemOf(failure)?.detail,
			type: "error",
		});
	}, [signature, failure, runId, t]);
	const measureData = probe === undefined ? measured.data : undefined;
	const customData = customWanted ? custom.data : undefined;
	const values = useMemo(() => {
		// A component may be named `__proto__`.
		const values: ByComponent = Object.create(null);
		for (const read of measureData ?? []) {
			for (const measure of read?.measures ?? []) {
				for (const row of measure.rows) {
					const component = row.group.component;
					if (row.group.component_type === componentType && component) {
						put(values, component, measureColumn(measure.name), row.total);
					}
				}
			}
		}
		for (const statistic of customData?.derived_values ?? []) {
			if (
				!shownCustom.has(statistic.name) ||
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
	}, [measureData, customData, componentType, shownCustom]);
	return { values, loading };
}
