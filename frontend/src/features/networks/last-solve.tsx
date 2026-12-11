import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import { getListRunsQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useEffect } from "react";
import { LastSolveDot } from "@/features/networks/last-solve-dot";
import { useLastSolveWords } from "@/features/networks/use-last-solve-words";
import { readLastSolve } from "@/features/networks/utils";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { isInFlight, refreshAfterRun } from "@/features/runs/utils";
import { isClientError } from "@/lib/errors";

export function LastSolve({ network }: { network: NetworkSummary }) {
	const queryClient = useQueryClient();
	const solving =
		network.latest_run_status === "queued" ||
		network.latest_run_status === "running";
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

	const shown = isInFlight(run) ? run.status : readLastSolve(network);
	const words = useLastSolveWords();
	if (shown === "not_run")
		return <span className="text-foreground-faint">{words.not_run}</span>;
	return (
		<span className="inline-flex items-center gap-2 text-foreground-secondary">
			<LastSolveDot status={shown} />
			{words[shown]}
		</span>
	);
}
