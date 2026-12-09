import { useQuery } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type {
	MeasureQuery,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";
import { measuresQueryOptions } from "@/features/statistics/utils";

export const TOTALS: MeasureQuery = { group_by: [] };

/**
 * One version's measures, and whether this server keeps any.
 *
 * The read is the one answer to whether the version holds results: the server refuses a
 * version that holds none. Every caller of one `query` shares one cache entry, so the
 * card's state and its rows cost one request.
 */
export function useNetworkMeasures(
	network: Network,
	earlier: boolean,
	query: MeasureQuery,
) {
	const { project, name, version_id: current } = network;
	const runId = network.results_run_id ?? undefined;
	const target = useMemo(
		() => ({
			project,
			name,
			version: earlier ? (current ?? undefined) : undefined,
			results: runId ?? current,
		}),
		[project, name, earlier, current, runId],
	);
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const runMeasures = capabilities.data?.run_measures;
	const measures = useQuery({
		...measuresQueryOptions(target, query),
		enabled: runMeasures?.is_available === true,
	});
	return { capabilities, runMeasures, measures };
}
