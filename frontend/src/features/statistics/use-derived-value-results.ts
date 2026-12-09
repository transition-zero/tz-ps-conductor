import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useMemo, useRef, useState } from "react";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { derivedValuesQueryOptions } from "@/features/statistics/derived-values";
import {
	BY_COMPONENT_TYPE,
	measuresComputing,
	measuresQueryOptions,
} from "@/features/statistics/utils";
import { isClientError } from "@/lib/errors";

// Kept identical to a query the built-in table makes, so the two share one cache entry.
const COMPUTING_PROBE = { group_by: [BY_COMPONENT_TYPE], filters: {} };

interface ProbeState {
	data: unknown;
	error: unknown;
	errorUpdateCount: number;
}

// A read that has only failed so far loses its error while it reads again, so the count
// of its failures says the read is still failing.
const hasFailed = ({ data, error, errorUpdateCount }: ProbeState) =>
	!isClientError(error) &&
	(error !== null || (data === undefined && errorUpdateCount > 0));

/**
 * The network's derived values worked out from its version's own results, and whether
 * the version's measures are still being worked out. The version read does not report
 * that, so a read of the version's measures does.
 *
 * `shownVersion` is the earlier version the page shows. The current page names none and
 * the network's own version answers instead, so no read falls back to the newest version
 * that succeeded.
 *
 * The values wait on its first answer. They are polled while it says computing or has
 * failed, and a refused read means none is computing. A measure still being worked out
 * answers no rows, not a problem, so they are read afresh, replacing any read in flight,
 * once it says done after computing or failing, when it first answers after values read
 * without it, and on mount when the cached answer is older than the probe's; `refreshing`
 * is true from then until a read succeeds, and `probeFailed` while the probe has only failed.
 */
export function useDerivedValueResults(
	network: Network,
	shownVersion?: string,
) {
	const queryClient = useQueryClient();
	const { project, name, version_id: version } = network;
	const runId = network.results_run_id ?? undefined;
	const target = useMemo(
		() => ({
			project,
			name,
			// The shown version, never none: with no version the server answers the newest
			// one that succeeded, which is another version once an edit cleared this
			// one's results.
			version: shownVersion ?? version ?? undefined,
			results: runId ?? version,
		}),
		[project, name, shownVersion, runId, version],
	);
	const reading = (network.derived_values ?? []).length > 0;
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const probed =
		reading && capabilities.data?.run_measures.is_available === true;
	const probe = useQuery({
		...measuresQueryOptions(target, COMPUTING_PROBE),
		refetchInterval: ({ state }) =>
			measuresComputing(state.data, state.error) || hasFailed(state)
				? RUN_POLL_MS
				: false,
		enabled: probed,
	});
	const computing = measuresComputing(probe.data, probe.error);
	const probeFailed = hasFailed(probe);
	const known =
		(capabilities.data !== undefined || capabilities.error !== null) &&
		(!probed || probe.data !== undefined || probe.errorUpdateCount > 0);
	const queryKey = useMemo(
		() =>
			derivedValuesQueryOptions(project, name, version, runId, {
				computing: false,
				probeFailed: false,
			}).queryKey,
		[project, name, version, runId],
	);
	const results = useQuery({
		...derivedValuesQueryOptions(project, name, version, runId, {
			computing,
			probeFailed,
		}),
		enabled: reading && known,
	});
	const { refetch } = results;
	const predatesProbe =
		results.data !== undefined && results.dataUpdatedAt <= probe.dataUpdatedAt;
	const inDoubt = useRef(false);
	const checked = useRef(false);
	const unprobed = useRef(false);
	const [refreshing, setRefreshing] = useState(false);
	const freshAfter = useRef<number | null>(null);
	useEffect(() => {
		if (computing || probeFailed) {
			inDoubt.current = true;
			return;
		}
		if (!known) return;
		if (!probed && reading) unprobed.current = true;
		const first = !checked.current;
		checked.current = true;
		const again =
			inDoubt.current ||
			(first && predatesProbe) ||
			(probed && unprobed.current);
		inDoubt.current = false;
		if (probed) unprobed.current = false;
		if (!again) return;
		// A cancel first, as a refetch joins a read in flight that holds no data yet.
		freshAfter.current =
			queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0;
		setRefreshing(true);
		void queryClient
			.cancelQueries({ queryKey, exact: true })
			.then(() => refetch());
	}, [
		computing,
		probeFailed,
		known,
		probed,
		reading,
		predatesProbe,
		queryKey,
		queryClient,
		refetch,
	]);
	const answered = results.dataUpdatedAt;
	useEffect(() => {
		const from = freshAfter.current;
		if (from === null || answered === 0) return;
		if ((queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0) <= from)
			return;
		freshAfter.current = null;
		setRefreshing(false);
	}, [answered, queryClient, queryKey]);
	return { results, computing, refreshing, probeFailed };
}
