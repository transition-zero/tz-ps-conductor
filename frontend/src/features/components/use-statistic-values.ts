import { useLingui } from "@lingui/react/macro";
import {
	queryOptions,
	type UseQueryResult,
	useQueries,
	useQuery,
} from "@tanstack/react-query";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkDerivedValueResultsQueryKey,
	getNetworkDerivedValueResults,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getQueryRunMeasuresMutationKey,
	queryRunMeasures,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	customColumn,
	measureColumn,
	type OutputValues,
	signatureOf,
	statisticKind,
	statisticOf,
} from "@/features/components/utils";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { isClientError, problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

type ByComponent = Record<string, Record<string, number>>;

type MeasureRead = Awaited<ReturnType<typeof queryRunMeasures>>;

// A run's results may still wait on the measures backfill, which answers no rows of a
// measure until it is worked out. `measures_computing` names each one still waiting;
// `only` narrows it to one measure, and without it any waiting measure counts.
const computingIn = (
	data: MeasureRead | undefined,
	error: unknown,
	only?: string,
) =>
	data !== undefined &&
	!isClientError(error) &&
	(only === undefined
		? data.measures_computing.length > 0
		: data.measures_computing.includes(only));

// One measure a query, so ticking another reads it alone.
function measureQueryOptions(
	id: string,
	componentType: string,
	name: string,
	wholeRun: boolean,
) {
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
		// The whole run's read keeps watching through a server error, never a refusal.
		refetchInterval: ({ state }) =>
			computingIn(state.data, state.error, wholeRun ? undefined : name) ||
			(wholeRun && state.error !== null && !isClientError(state.error))
				? RUN_POLL_MS
				: false,
	});
}

// Module-level, so the combined result keeps its identity while no read changes. A
// refused read keeps the answer it had before, which the refusal takes back.
function combine(results: UseQueryResult<MeasureRead>[]) {
	return {
		data: results.map((each) =>
			isClientError(each.error) ? undefined : each.data,
		),
		errors: results.map((each) => each.error),
		loading: results.some((each) => each.isLoading),
		updatedAt: results.map((each) => each.dataUpdatedAt),
	};
}

const labelOf = (fields: readonly FieldDescription[], column: string) =>
	fields.find((each) => each.name === column)?.display_name ?? column;

function put(
	values: ByComponent,
	component: string,
	column: string,
	total: unknown,
) {
	if (typeof total === "number") {
		values[component] ??= {};
		values[component][column] = total;
	}
}

// When a custom read started, and whether the backfill was still unknown then.
interface Attempt {
	startedAt: number;
	provisional: boolean;
}

// Each failed custom read's attempt, which its error is stamped with when it ends.
const failedFrom = new WeakMap<object, Attempt>();

export interface StatisticReads {
	// The run that wrote the rows' version's results; undefined when it holds none.
	runId: string | undefined;
	// Whether the rows' version holds a solve, which its custom statistics need.
	solved: boolean;
	// Failed reads of what the statistics are read against, told as theirs.
	sourceErrors: readonly unknown[];
	versionId: string | undefined;
	network: { project: string; name: string };
	componentType: string;
	fields: readonly FieldDescription[];
	// Whether `fields` lists every built-in measure the server offers.
	measuresKnown: boolean;
	// A measure to read the run's backfill by where the type is offered none.
	probe: string | undefined;
	shown: ReadonlySet<string>;
}

export interface StatisticValues {
	values: OutputValues;
	loading: boolean;
}

// Only the statistics a column shows are read.
export function useStatisticValues({
	runId,
	solved,
	sourceErrors,
	versionId,
	network,
	componentType,
	fields,
	measuresKnown,
	probe: anyMeasure,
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
		solved && versionId !== undefined && shownCustom.size > 0;
	// A version's custom statistics say nothing of the backfill, which the run's
	// measures do, though not which measures an expression reads: one read waits on
	// every measure still computing, the first shown one or else a probe.
	const watching = customWanted && runId !== undefined;
	const probe =
		watching && shownMeasures.length === 0
			? (offered[0] ?? anyMeasure)
			: undefined;
	const queried = probe === undefined ? shownMeasures : [probe];
	const measured = useQueries({
		queries: queried.map((name, at) => ({
			...measureQueryOptions(
				runId ?? "",
				componentType,
				name,
				watching && at === 0,
			),
			enabled: runId !== undefined,
		})),
		combine,
	});
	const shownComputing =
		probe === undefined &&
		queried.some((name, at) =>
			computingIn(measured.data[at], measured.errors[at], name),
		);
	// The backfill state comes from the watched read alone, which polls the whole run.
	// `doneAt` is its first answer of "none computing" for the run, moved on only by a
	// later one after it saw computing again; an answer from before `doneAt` is history.
	// Custom statistics are not read, nor shown, while it computes. A read before
	// `doneAt` is read again once for that `doneAt`, and never retried, when it was
	// provisional or this mount saw the backfill compute before `doneAt`.
	const watched = watching && queried.length > 0 ? 0 : undefined;
	const statusKnown =
		!watching ||
		(measuresKnown &&
			(watched === undefined ||
				measured.data[watched] !== undefined ||
				measured.errors[watched] !== null));
	const watchedAt =
		watched !== undefined && measured.data[watched] !== undefined
			? measured.updatedAt[watched]
			: undefined;
	const [backfill, setBackfill] = useState<{
		run: string;
		doneAt: number | undefined;
		sawComputing: boolean;
		endSeen: boolean;
	}>();
	const mineNow = backfill !== undefined && backfill.run === runId;
	const doneAt = mineNow ? backfill.doneAt : undefined;
	const endSeen = mineNow && backfill.endSeen;
	// While its latest attempt failed, the backfill is unknown: custom statistics are
	// read provisionally and the watched read keeps polling.
	const watchedFailed =
		watched !== undefined && measured.errors[watched] !== null;
	const runComputing =
		watched !== undefined &&
		!watchedFailed &&
		computingIn(measured.data[watched], measured.errors[watched]) &&
		!(doneAt !== undefined && watchedAt !== undefined && watchedAt <= doneAt);
	useEffect(() => {
		if (runId === undefined || watchedAt === undefined || watchedFailed) return;
		setBackfill((was) => {
			const mine =
				was?.run === runId
					? was
					: {
							run: runId,
							doneAt: undefined,
							sawComputing: false,
							endSeen: false,
						};
			if (runComputing)
				return mine.sawComputing ? mine : { ...mine, sawComputing: true };
			if (mine.doneAt === undefined || mine.sawComputing)
				return {
					run: runId,
					doneAt: watchedAt,
					sawComputing: false,
					endSeen: mine.sawComputing,
				};
			return mine;
		});
	}, [runId, runComputing, watchedAt, watchedFailed]);
	const settled =
		watching &&
		watched !== undefined &&
		measured.data[watched] !== undefined &&
		!watchedFailed &&
		!runComputing;
	const versionParams = { version: versionId };
	const custom = useQuery({
		queryKey: [
			...getGetNetworkDerivedValueResultsQueryKey(
				network.project,
				network.name,
				versionParams,
			),
			"stamped",
		],
		queryFn: async ({ signal }) => {
			const attempt: Attempt = {
				startedAt: Date.now(),
				provisional: !settled,
			};
			try {
				const read = await getNetworkDerivedValueResults(
					network.project,
					network.name,
					versionParams,
					{ signal },
				);
				return { ...attempt, read };
			} catch (error) {
				if (typeof error === "object" && error !== null)
					failedFrom.set(error, attempt);
				throw error;
			}
		},
		enabled: customWanted && statusKnown && !runComputing,
		retry: false,
	});
	const outdated = (attempt: Attempt | undefined) =>
		attempt !== undefined &&
		doneAt !== undefined &&
		attempt.startedAt < doneAt &&
		(endSeen || attempt.provisional);
	const failedAttempt =
		custom.error !== null
			? (failedFrom.get(custom.error) ?? {
					startedAt: custom.errorUpdatedAt,
					provisional: true,
				})
			: undefined;
	const customStale =
		customWanted && (outdated(custom.data) || outdated(failedAttempt));
	// Due while the version's latest attempt is outdated; a failed re-read leaves the
	// data read before it beside its error.
	const rereadDue = customStale && outdated(failedAttempt ?? custom.data);
	const { refetch, isFetching } = custom;
	useEffect(() => {
		if (rereadDue && !isFetching) void refetch();
	}, [rereadDue, isFetching, refetch]);
	const rereading = customStale && (rereadDue || isFetching);
	const loading =
		measured.loading ||
		shownComputing ||
		(customWanted &&
			(!statusKnown || custom.isLoading || rereading || runComputing));
	const failures: { signature: string; detail: string | undefined }[] = [];
	queried.forEach((name, at) => {
		const error = measured.errors[at];
		if (error !== null && error !== undefined)
			failures.push({
				signature: signatureOf(error),
				detail: problemOf(error)?.detail ?? undefined,
			});
		if (probe === undefined)
			for (const missing of measured.data[at]?.measures_unavailable ?? []) {
				if (missing.name !== name) continue;
				const label = labelOf(fields, measureColumn(name));
				failures.push({
					signature: JSON.stringify(["unavailable", name, missing.detail]),
					detail: t`${label}: ${missing.detail}`,
				});
			}
	});
	if (customWanted && custom.error !== null)
		failures.push({
			signature: signatureOf(custom.error),
			detail: problemOf(custom.error)?.detail ?? undefined,
		});
	const customData =
		customWanted &&
		!customStale &&
		!runComputing &&
		!isClientError(custom.error)
			? custom.data?.read
			: undefined;
	for (const statistic of customData?.derived_values ?? []) {
		if (statistic.problem === null || !shownCustom.has(statistic.name))
			continue;
		failures.push({
			signature: JSON.stringify([
				"problem",
				statistic.name,
				statistic.problem.message,
			]),
			detail: t`${statistic.name}: ${statistic.problem.message}`,
		});
	}
	for (const error of sourceErrors)
		if (error !== null && error !== undefined)
			failures.push({
				signature: signatureOf(error),
				detail: problemOf(error)?.detail ?? undefined,
			});
	// Each run, or each version with no run, keeps what it told, so a save that keeps
	// the solve does not tell it again.
	const told = runId ?? versionId ?? "";
	const toasted = useRef(new Map<string, Set<string>>());
	useEffect(() => {
		let seen = toasted.current.get(told);
		if (seen === undefined) {
			seen = new Set();
			toasted.current.set(told, seen);
		}
		for (const { signature, detail } of failures) {
			if (seen.has(signature)) continue;
			seen.add(signature);
			toast.add({
				title: t`Couldn't read the statistics.`,
				description: detail,
				type: "error",
			});
		}
	});
	const measureData = probe === undefined ? measured.data : undefined;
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
