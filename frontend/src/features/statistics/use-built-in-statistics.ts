import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type {
	Network,
	RunMeasures,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkConstraintVocabularyQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	BY_COMPONENT_TYPE,
	grouping,
	groupKeys,
	isResultsExpired,
	measureLabel,
	measuresQueryOptions,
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
	| { kind: "table"; measures: RunMeasures };

export type BuiltInStatistics =
	| { stage: "unsolved" }
	| { stage: "loading" }
	| { stage: "failed"; error: unknown; retry: () => void }
	| { stage: "unavailable"; detail: string }
	| {
			stage: "ready";
			runId: string;
			measureKeys: readonly string[];
			shown: string;
			view: BuiltInView;
			// Another grouping is being read, the table shown being the last one's.
			updating: boolean;
			// False while another grouping is read, and once the results have expired.
			exportable: boolean;
			// What the table has to say; empty when nothing.
			notes: BuiltInNote[];
	  };

const NO_FILTERS: StatisticsFilters = {};

/**
 * The built-in statistics of a network's version, from what the server can do to the
 * grouped table: each stage the Statistics tab and the Overview's card draw.
 */
export function useBuiltInStatistics(
	network: Network,
	{
		group,
		filters = NO_FILTERS,
	}: { group: string | undefined; filters?: StatisticsFilters },
): BuiltInStatistics {
	const { t, i18n } = useLingui();
	const runId = network.results_run_id ?? undefined;
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const runMeasures = capabilities.data?.run_measures;
	const available = runId !== undefined && runMeasures?.is_available === true;
	const vocabulary = useQuery({
		...getGetFrameworkConstraintVocabularyQueryOptions(network.framework),
		enabled: available,
	});
	const measureKeys = vocabulary.data?.measure_keys;
	const shown =
		measureKeys === undefined ? undefined : grouping(measureKeys, group);
	const measures = useQuery({
		...measuresQueryOptions(runId ?? "", {
			group_by: groupKeys(shown ?? BY_COMPONENT_TYPE),
			filters,
		}),
		enabled: available && shown !== undefined,
		placeholderData: keepPreviousData,
	});

	if (runId === undefined) return { stage: "unsolved" };
	if (runMeasures === undefined)
		return capabilities.error
			? {
					stage: "failed",
					error: capabilities.error,
					retry: () => void capabilities.refetch(),
				}
			: { stage: "loading" };
	if (!runMeasures.is_available)
		return { stage: "unavailable", detail: runMeasures.detail };
	if (measureKeys === undefined || shown === undefined)
		return vocabulary.error
			? {
					stage: "failed",
					error: vocabulary.error,
					retry: () => void vocabulary.refetch(),
				}
			: { stage: "loading" };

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
		...(updating ? [{ text: t`Updating the table…` }] : []),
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
						text: t`Still being worked out from the solve: ${measures.data.measures_computing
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
		runId,
		measureKeys,
		shown,
		view,
		updating,
		exportable: measures.data !== undefined && !updating && !expired,
		notes,
	};
}
