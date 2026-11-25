import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect, useState } from "react";
import { isInFlight } from "@/features/runs/utils";
import { keepsNetworkHistory } from "@/features/shell/keeps-history";

// Storage that keeps no history holds only the current version, so a run's results
// are gone once another version replaces the one it wrote. Only a network read after
// the run settled can say so: one read before still holds the version the run solved.
// Both times are the browser's; the server's `finished_at` is on another clock.
export function useResultsReplaced(
	run: Run | undefined,
	project: string,
	name: string,
) {
	const queryClient = useQueryClient();
	const keepsHistory = keepsNetworkHistory(
		useQuery(getGetCapabilitiesQueryOptions()).data,
	);
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	const [settled, setSettled] = useState<{ id: string; at: number }>();
	const id = run?.id;
	const asks =
		!keepsHistory &&
		run !== undefined &&
		!isInFlight(run) &&
		run.output_version_id != null;
	const settledAt =
		settled !== undefined && settled.id === id ? settled.at : undefined;

	useEffect(() => {
		if (!asks || id === undefined || settledAt !== undefined) return;
		setSettled({ id, at: Date.now() });
		// Cancels a read already under way: it may have been sent before the run wrote
		// its version, and would answer after `settledAt` as though read after it.
		void queryClient.refetchQueries({
			queryKey: getGetNetworkQueryKey(project, name),
			exact: true,
		});
	}, [asks, settledAt, id, queryClient, project, name]);

	const current = network.data?.version_id;
	return (
		asks &&
		settledAt !== undefined &&
		current !== undefined &&
		current !== run?.output_version_id &&
		network.dataUpdatedAt > settledAt
	);
}
