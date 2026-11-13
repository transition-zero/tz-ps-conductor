import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { NetworkSummary } from "@tz-ps-composer/sdk/generated/model/networkSummary";
import type { NetworkSummaryStatus } from "@tz-ps-composer/sdk/generated/model/networkSummaryStatus";
import { getListAllNetworksQueryKey } from "@tz-ps-composer/sdk/generated/networks/networks";
import { getListRunsQueryOptions } from "@tz-ps-composer/sdk/generated/runs/runs";
import { useEffect } from "react";
import { RUN_POLL_MS, RUN_STATUS_DOT } from "@/features/runs/constants";
import { isUnfinished } from "@/features/runs/utils";
import { isClientError } from "@/lib/errors";
import { cn } from "@/lib/utils";

const DOT: Record<
	Exclude<NetworkSummaryStatus, "not_run"> | "queued" | "running",
	string
> = {
	queued: RUN_STATUS_DOT.queued,
	running: RUN_STATUS_DOT.running,
	succeeded: "bg-success",
	failed: "bg-destructive",
	invalid: "bg-destructive",
	infeasible: "bg-warning",
};

export function LastSolve({ network }: { network: NetworkSummary }) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const solving = network.unfinished_run_status !== null;
	const { data, dataUpdatedAt, isFetching } = useQuery(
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
	const endedAt =
		run !== undefined && !isFetching && !isUnfinished(run) ? dataUpdatedAt : 0;
	useEffect(() => {
		if (endedAt)
			void queryClient.invalidateQueries(
				{ queryKey: [getListAllNetworksQueryKey()[0]] },
				{ cancelRefetch: false },
			);
	}, [endedAt, queryClient]);

	const shown =
		run && isUnfinished(run)
			? run.status
			: (network.unfinished_run_status ?? network.status);
	const words: Record<typeof shown, string> = {
		queued: t`Queued`,
		running: t`Running`,
		succeeded: t`Succeeded`,
		failed: t`Failed`,
		invalid: t`Invalid`,
		infeasible: t`Infeasible`,
		not_run: t`Not run`,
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
