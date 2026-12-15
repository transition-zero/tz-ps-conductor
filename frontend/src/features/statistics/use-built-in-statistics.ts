import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type {
	Network,
	NetworkMeasures,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkConstraintVocabularyQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useMemo } from "react";
import {
	holdsResults,
	isNotSolved,
} from "@/features/statistics/derived-values";
import {
	BY_COMPONENT_TYPE,
	grouping,
	groupKeys,
	isResultsExpired,
	type MeasuresTarget,
	measureLabel,
	measuresQueryOptions,
	offeredKeys,
	type StatisticsFilters,
} from "@/features/statistics/utils";
import { problemOf } from "@/lib/errors";

export interface BuiltInNote {
	text: string;
	retry?: () => void;
}

export type BuiltInView =
	| { kind: "loading" }
	| { kind: "expired"; error: unknown }
	| { kind: "failed"; error: unknown; retry: () => void }
	| { kind: "table"; measures: NetworkMeasures };

export type BuiltInStatistics =
	| { stage: "unsolved" }
	| { stage: "loading" }
	| { stage: "failed"; error: unknown; retry: () => void }
	| { stage: "unavailable"; detail: string }
	| {
			stage: "ready";
			target: MeasuresTarget;
			measureKeys: readonly string[];
			shown: string;
			view: BuiltInView;
			// Another grouping is being read, the table shown being the last one's.
			updating: boolean;
			exportable: boolean;
			notes: BuiltInNote[];
	  };

const NO_FILTERS: StatisticsFilters = {};

export function useBuiltInStatistics(
	network: Network,
	{
		group,
		filters = NO_FILTERS,
		version,
	}: {
		group: string | undefined;
		filters?: StatisticsFilters;
		// An earlier version read from its own page; the one holding the latest results
		// when undefined.
		version?: string;
	},
): BuiltInStatistics {
	const { t, i18n } = useLingui();
	const results = network.results_run_id ?? network.version_id;
	// The shown version, never none: with no version the server answers the newest one
	// that succeeded, which is another version once an edit cleared this one's results.
	const shownVersion = version ?? network.version_id ?? undefined;
	const target = useMemo(
		() => ({
			project: network.project,
			name: network.name,
			version: shownVersion,
			results,
		}),
		[network.project, network.name, shownVersion, results],
	);
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const runMeasures = capabilities.data?.run_measures;
	const available = runMeasures?.is_available === true;
	const vocabulary = useQuery({
		...getGetFrameworkConstraintVocabularyQueryOptions(network.framework),
		enabled: available,
	});
	const held = vocabulary.data?.measure_keys;
	const measureKeys = useMemo(
		() => (held === undefined ? undefined : offeredKeys(held)),
		[held],
	);
	const shown =
		measureKeys === undefined ? undefined : grouping(measureKeys, group);
	const measures = useQuery({
		...measuresQueryOptions(target, {
			group_by: groupKeys(shown ?? BY_COMPONENT_TYPE),
			filters,
		}),
		enabled: available && shown !== undefined,
		placeholderData: keepPreviousData,
	});

	if (runMeasures === undefined)
		return capabilities.error
			? {
					stage: "failed",
					error: capabilities.error,
					retry: () => void capabilities.refetch(),
				}
			: { stage: "loading" };
	// An unsolved version has no statistics to keep, so it says so rather than naming a
	// server that keeps no measures.
	if (!runMeasures.is_available)
		return holdsResults(network)
			? { stage: "unavailable", detail: runMeasures.detail }
			: { stage: "unsolved" };
	if (measureKeys === undefined || shown === undefined)
		return vocabulary.error
			? {
					stage: "failed",
					error: vocabulary.error,
					retry: () => void vocabulary.refetch(),
				}
			: { stage: "loading" };
	// The server decides whether the version holds results, so the read that draws the
	// table is the read that answers it.
	if (isNotSolved(measures.error)) return { stage: "unsolved" };

	const updating = measures.isPlaceholderData;
	const expired = isResultsExpired(measures.error);
	const failedAgain =
		measures.error !== null && !expired && measures.data !== undefined;
	let view: BuiltInView;
	if (expired) view = { kind: "expired", error: measures.error };
	else if (measures.data === undefined)
		view = measures.error
			? {
					kind: "failed",
					error: measures.error,
					retry: () => void measures.refetch(),
				}
			: { kind: "loading" };
	else view = { kind: "table", measures: measures.data };
	const notes: BuiltInNote[] = [
		...(failedAgain
			? [
					{
						text: [
							t`Couldn't read the statistics.`,
							problemOf(measures.error)?.detail,
						]
							.filter(Boolean)
							.join(" "),
						retry: () => void measures.refetch(),
					},
				]
			: []),
		...(measures.data?.measures_computing.length
			? [
					{
						text: t`Still being worked out: ${measures.data.measures_computing
							.map((each) => measureLabel(i18n, each))
							.join(", ")}`,
					},
				]
			: []),
		...(measures.data?.measures_unavailable ?? []).map(({ name, detail }) => ({
			text: t`${measureLabel(i18n, name)}: ${detail}`,
		})),
	];
	return {
		stage: "ready",
		target,
		measureKeys,
		shown,
		view,
		updating,
		exportable: measures.data !== undefined && !updating && !expired,
		notes,
	};
}
