import type { NodeStatus } from "@tz-ps-composer/sdk/generated/model/nodeStatus";
import type { WorkflowRun } from "@tz-ps-composer/sdk/generated/model/workflowRun";
import type { WorkflowRunStatus } from "@tz-ps-composer/sdk/generated/model/workflowRunStatus";
import { StatusPill, type Tone } from "#/ui/components/status";

type Status = WorkflowRunStatus | NodeStatus;

const TONE: Record<Status, Tone> = {
	queued: "neutral",
	not_started: "muted",
	running: "active",
	succeeded: "success",
	infeasible: "warning",
	not_converged: "warning",
	failed: "danger",
	cancelled: "neutral",
	skipped: "muted",
};

const WORDS: Record<Status, string> = {
	queued: "Queued",
	not_started: "Not started",
	running: "Running",
	succeeded: "Succeeded",
	infeasible: "Infeasible",
	not_converged: "Not converged",
	failed: "Failed",
	cancelled: "Cancelled",
	skipped: "Skipped",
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

export function NodeStatusPill({ status }: { status: NodeStatus }) {
	return (
		<StatusPill tone={TONE[status]} pulse={status === "running"}>
			{WORDS[status]}
		</StatusPill>
	);
}
