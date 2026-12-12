import { useLingui } from "@lingui/react/macro";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import { RunStatusLabelElapsed } from "@/features/runs/run-status-label";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";

/** A live run's status on the bar: Queued, Running or Cancelling, with how long it has run. */
export function WorkflowLiveRunStatus({
	run,
	announces = true,
}: {
	run: WorkflowRun;
	// Only one copy is a live region; the time is left out of it, as it ticks each second.
	announces?: boolean;
}) {
	const { t } = useLingui();
	const labels = useRunStatusLabels();
	const isQueued = run.status === "queued";
	return (
		<span
			role={announces ? "status" : undefined}
			className="flex items-center gap-2 text-sm text-foreground-secondary"
		>
			<RunStatusDot status={isQueued ? "queued" : "running"} />
			<span>
				{run.is_cancel_requested
					? t`Cancelling`
					: isQueued
						? labels.queued
						: labels.running}
				{run.started_at !== null && (
					<span aria-hidden className="text-muted-foreground tabular-nums">
						{" "}
						·{" "}
						<span>
							<RunStatusLabelElapsed since={run.started_at} />
						</span>
					</span>
				)}
			</span>
		</span>
	);
}
