import type { NodeStatus } from "@tz-ps-conductor/sdk/generated/model/nodeStatus";
import type { WorkflowRunStatus } from "@tz-ps-conductor/sdk/generated/model/workflowRunStatus";
import { cn } from "@/lib/utils";

const TONES: Record<NodeStatus | WorkflowRunStatus, string> = {
	not_started: "bg-border-strong",
	queued: "bg-border-strong",
	running: "bg-brand ring-3 ring-brand-soft motion-safe:animate-pulse",
	succeeded: "bg-success",
	partially_succeeded: "bg-success ring-2 ring-warning",
	infeasible: "bg-warning",
	not_converged: "bg-warning",
	failed: "bg-destructive",
	cancelled: "bg-foreground-faint",
	stopped: "bg-foreground-faint",
	reused: "border-2 border-success bg-transparent",
	skipped: "border border-dashed border-border-strong bg-transparent",
};

export function StatusDot({
	status,
	className,
}: {
	status: NodeStatus | WorkflowRunStatus | undefined;
	className?: string;
}) {
	return (
		<span
			aria-hidden
			className={cn(
				"inline-block size-2 shrink-0 rounded-full transition-colors duration-300 motion-reduce:transition-none",
				TONES[status ?? "not_started"],
				className,
			)}
		/>
	);
}
