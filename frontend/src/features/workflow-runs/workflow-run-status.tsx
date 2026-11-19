import type { NodeStatus } from "@tz-ps-conductor/sdk/generated/model/nodeStatus";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunStatus } from "@tz-ps-conductor/sdk/generated/model/workflowRunStatus";
import type { FlowStatus } from "#/lib/flow/flow-layout";
import { StatusPill, type Tone } from "#/ui/components/status";

type Status = WorkflowRunStatus | NodeStatus;

const TONE: Record<Status, Tone> = {
	queued: "neutral",
	not_started: "muted",
	running: "active",
	succeeded: "success",
	// Some branches did not succeed, which is a warning and not a failure.
	partially_succeeded: "warning",
	infeasible: "warning",
	not_converged: "warning",
	failed: "danger",
	cancelled: "neutral",
	stopped: "halted",
	reused: "info",
	skipped: "muted",
};

const WORDS: Record<Status, string> = {
	queued: "Queued",
	not_started: "Not started",
	running: "Running",
	succeeded: "Succeeded",
	partially_succeeded: "Partly succeeded",
	infeasible: "Infeasible",
	not_converged: "Not converged",
	failed: "Failed",
	cancelled: "Cancelled",
	stopped: "Stopped",
	reused: "Reused",
	skipped: "Skipped",
};

export function workflowRunName(run: Pick<WorkflowRun, "name">): string {
	return run.name ?? "Unnamed run";
}

export function isWorkflowRunInFlight(
	run: { status: WorkflowRunStatus } | undefined,
): boolean {
	return run?.status === "queued" || run?.status === "running";
}

export function secondsTaken(
	run: Pick<WorkflowRun, "started_at" | "finished_at">,
): number | undefined {
	if (run.started_at === null || run.finished_at === null) {
		return undefined;
	}
	return (Date.parse(run.finished_at) - Date.parse(run.started_at)) / 1_000;
}

export function describeNodeStatus(status: NodeStatus): FlowStatus {
	return {
		tone: TONE[status],
		text: WORDS[status],
		isPulsing: status === "running",
	};
}

export function WorkflowRunPill({ run }: { run: WorkflowRun }) {
	return (
		<StatusPill tone={TONE[run.status]} pulse={isWorkflowRunInFlight(run)}>
			{WORDS[run.status]}
		</StatusPill>
	);
}

export function NodeStatusPill({ status }: { status: NodeStatus }) {
	const { tone, text, isPulsing } = describeNodeStatus(status);
	return (
		<StatusPill tone={tone} pulse={isPulsing}>
			{text}
		</StatusPill>
	);
}
