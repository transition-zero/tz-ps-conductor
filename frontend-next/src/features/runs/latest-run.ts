import {
	type QueryClient,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import type { Run } from "@tz-ps-composer/sdk/generated/model";
import { getListNetworksQueryKey } from "@tz-ps-composer/sdk/generated/networks/networks";
import { getListRunsQueryOptions } from "@tz-ps-composer/sdk/generated/runs/runs";
import { useEffect, useRef } from "react";
import { isNetworkQuery } from "@/features/shell/network-query";

export const RUN_POLL_MS = 5000;

export function isInFlight(run: Run | undefined) {
	return run?.status === "queued" || run?.status === "running";
}

export function latestRunQueryOptions(project: string, network: string) {
	return {
		...getListRunsQueryOptions({ project, network, limit: 1 }),
		refetchInterval: ({
			state,
		}: {
			state: { data?: { items: readonly Run[] } };
		}) => (isInFlight(state.data?.items[0]) ? RUN_POLL_MS : false),
	};
}

// A finished run becomes the network's current version, whatever its outcome, so every
// read of the network is stale once it lands, including ones no page shows.
export function invalidateLanded(
	queryClient: QueryClient,
	project: string,
	network: string,
) {
	return Promise.all([
		queryClient.invalidateQueries({
			predicate: ({ queryKey }) => isNetworkQuery(queryKey, project, network),
			refetchType: "all",
		}),
		queryClient.invalidateQueries({
			queryKey: getListNetworksQueryKey(project),
		}),
	]);
}

export function useLatestRun(project: string, network: string) {
	const queryClient = useQueryClient();
	const { data } = useQuery(latestRunQueryOptions(project, network));
	const run = data?.items[0];
	const watching = useRef(false);
	useEffect(() => {
		if (isInFlight(run)) {
			watching.current = true;
		} else if (watching.current) {
			watching.current = false;
			void invalidateLanded(queryClient, project, network);
		}
	}, [run, queryClient, project, network]);
	return run;
}
