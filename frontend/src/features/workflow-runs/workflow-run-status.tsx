import type { WorkflowRun } from "@tz-ps-composer/sdk/generated/model/workflowRun";
import type { WorkflowRunStatus } from "@tz-ps-composer/sdk/generated/model/workflowRunStatus";
import { StatusPill, type Tone } from "#/ui/components/status";

const TONE: Record<WorkflowRunStatus, Tone> = {
	queued: "neutral",
	running: "active",
	succeeded: "success",
	not_converged: "warning",
	failed: "danger",
	cancelled: "neutral",
};

const WORDS: Record<WorkflowRunStatus, string> = {
	queued: "Queued",
	running: "Running",
	succeeded: "Succeeded",
	not_converged: "Not converged",
	failed: "Failed",
	cancelled: "Cancelled",
};

export function workflowRunName(run: Pick<WorkflowRun, "name">): string {
	return run.name ?? "Unnamed run";
}

function isWorkflowRunInFlight(run: WorkflowRun): boolean {
	return run.status === "queued" || run.status === "running";
}

export function WorkflowRunPill({ run }: { run: WorkflowRun }) {
	return (
		<StatusPill tone={TONE[run.status]} pulse={isWorkflowRunInFlight(run)}>
			{WORDS[run.status]}
		</StatusPill>
	);
}
