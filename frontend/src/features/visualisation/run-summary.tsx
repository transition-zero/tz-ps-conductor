import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { getGetRunQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useDuration } from "@/components/elapsed";
import { ReadFailed } from "@/features/networks/read-failed";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";
import { useRelativeTime } from "@/lib/relative-time";
import { Badge } from "@/ui/badge";

export function RunSummary({
	network,
	runId,
}: {
	network: Network;
	// The run whose results the version holds.
	runId: string;
}) {
	const { t } = useLingui();
	const statuses = useRunStatusLabels();
	const relative = useRelativeTime();
	const duration = useDuration();
	const read = useQuery(getGetRunQueryOptions(runId));
	const run = read.data;
	const solver = run?.solve_params.solver;
	const seconds = run?.solve_seconds;
	const snapshots = network.timesteps?.length ?? 0;
	return (
		<section aria-label={t`Run summary`} className="flex flex-col gap-3">
			{read.isError && (
				<ReadFailed error={read.error} onRetry={() => void read.refetch()} />
			)}
			<div className="flex flex-wrap gap-1.5">
				{run && (
					<>
						<Badge
							variant={run.status === "succeeded" ? "secondary" : "outline"}
							className={
								run.status === "succeeded"
									? "bg-success/12 text-success"
									: undefined
							}
						>
							{statuses[run.status]}
						</Badge>
						{typeof solver === "string" && (
							<Badge variant="outline">{solver}</Badge>
						)}
						{run.finished_at && (
							<Badge variant="outline">
								{t`Solved ${relative(run.finished_at)}`}
							</Badge>
						)}
						{seconds != null && (
							<Badge variant="outline">
								{t`Solve time ${duration(seconds)}`}
							</Badge>
						)}
						<Badge variant="outline">
							{plural(snapshots, {
								one: "# snapshot",
								other: "# snapshots",
							})}
						</Badge>
					</>
				)}
			</div>
		</section>
	);
}
