import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import { getListRunsQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useEffect } from "react";
import { useNetworkStatusLabels } from "@/features/networks/use-network-status-labels";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { RUN_STATUS_DOT } from "@/features/runs/run-status-dot";
import { isInFlight, refreshAfterRun } from "@/features/runs/utils";
import { isClientError } from "@/lib/errors";
import { cn } from "@/lib/utils";

const DOT = {
	...RUN_STATUS_DOT,
	invalid: "bg-destructive",
	infeasible: "bg-warning",
};

export function LastSolve({ network }: { network: NetworkSummary }) {
	const { t } = useLingui();
	const outcomes = useNetworkStatusLabels();
	const queryClient = useQueryClient();
	const solving = network.unfinished_run_status !== null;
	const { data, isFetching } = useQuery(
		getListRunsQueryOptions(
			{ project: network.project, network: network.name, limit: 1 },
			{
				query: {
					enabled: solving,
					staleTime: 0,
					refetchInterval: ({ state }) =>
						isClientError(state.error) ? false : RUN_POLL_MS,
				},
			},
		),
	);
	const run = solving ? data?.items[0] : undefined;
	const endedRunId =
		run !== undefined && !isFetching && !isInFlight(run) ? run.id : undefined;
	useEffect(() => {
		if (endedRunId) void refreshAfterRun(queryClient);
	}, [endedRunId, queryClient]);

	const shown = isInFlight(run)
		? run.status
		: (network.unfinished_run_status ?? network.status);
	const words: Record<typeof shown, string> = {
		...outcomes,
		queued: t`Queued`,
		running: t`Running`,
	};
	if (shown === "not_run")
		return <span className="text-foreground-faint">{words.not_run}</span>;
	return (
		<span className="inline-flex items-center gap-2 text-foreground-secondary">
			<span
				aria-hidden
				className={cn("size-2 shrink-0 rounded-full", DOT[shown])}
			/>
			{words[shown]}
		</span>
	);
}
