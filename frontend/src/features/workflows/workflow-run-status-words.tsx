import { useLingui } from "@lingui/react/macro";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { ReactNode } from "react";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import { RunStatusLabelElapsed } from "@/features/runs/run-status-label";
import { formatElapsed } from "@/features/runs/utils";
import { useWorkflowRunStatusLabels } from "@/features/workflows/use-workflow-run-status-labels";

/**
 * A run's dot and status word, then how long it ran, ticking while it runs. A failed or
 * stopped run's note, which says why or where, takes the elapsed time's place.
 */
export function WorkflowRunStatusWords({
	run,
	hasDot = true,
}: {
	run: WorkflowRun;
	// A list that draws the dot first, before the run's id, leaves it out here.
	hasDot?: boolean;
}) {
	const { i18n } = useLingui();
	const labels = useWorkflowRunStatusLabels();
	const { word, dot, partly } = labels[run.status];
	let after: ReactNode = null;
	if ((run.status === "failed" || run.status === "stopped") && run.note)
		after = run.note;
	else if (run.status === "running" && run.started_at)
		after = <RunStatusLabelElapsed since={run.started_at} />;
	else if (run.started_at && run.finished_at)
		after = formatElapsed(
			(Date.parse(run.finished_at) - Date.parse(run.started_at)) / 1000,
			i18n,
		);
	return (
		<span className="inline-flex min-w-0 items-center gap-2 text-foreground-secondary">
			{hasDot && <RunStatusDot status={dot} partly={partly} />}
			<span className="min-w-0 truncate">
				{word}
				{after !== null && (
					<span className="text-muted-foreground tabular-nums"> · {after}</span>
				)}
			</span>
		</span>
	);
}

/** A run's status dot alone, for a list that draws it before the run's id. */
export function WorkflowRunStatusWordsDot({ run }: { run: WorkflowRun }) {
	const labels = useWorkflowRunStatusLabels();
	const { dot, partly } = labels[run.status];
	return <RunStatusDot status={dot} partly={partly} />;
}
