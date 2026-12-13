import { RunStatusDot } from "@/features/runs/run-status-dot";
import { useNow } from "@/features/runs/use-now";
import { useWorkflowNodeRun } from "@/features/workflows/use-workflow-node-run";
import {
	useWorkflowNodeStatusLabels,
	type WorkflowNodeStatusLabel,
} from "@/features/workflows/use-workflow-node-status-labels";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

function WorkflowNodeStatusDot({ label }: { label: WorkflowNodeStatusLabel }) {
	return (
		<Tooltip>
			<TooltipTrigger
				render={<span data-slot="workflow-node-status" />}
				className="inline-flex size-4 items-center justify-center"
			>
				<RunStatusDot
					status={
						label.dot === "warning"
							? "running"
							: label.dot === "faint"
								? "cancelled"
								: label.dot
					}
					partly={label.dot === "warning"}
					variant={label.variant}
				/>
			</TooltipTrigger>
			<TooltipContent>{label.words}</TooltipContent>
		</Tooltip>
	);
}

function WorkflowNodeStatusTicking({ path }: { path: string }) {
	const now = useNow();
	const run = useWorkflowNodeRun(path);
	const labels = useWorkflowNodeStatusLabels();
	if (run?.node === undefined) return null;
	return (
		<WorkflowNodeStatusDot
			label={labels(run.node, run.step, run.isLive, now)}
		/>
	);
}

/** The use's status dot in the shown run, its words in a tooltip, or nothing. */
export function WorkflowNodeStatus({ path }: { path: string }) {
	const run = useWorkflowNodeRun(path);
	const labels = useWorkflowNodeStatusLabels();
	if (run?.node === undefined) return null;
	if (run.node.status === "running")
		return <WorkflowNodeStatusTicking path={path} />;
	return (
		<WorkflowNodeStatusDot label={labels(run.node, run.step, run.isLive)} />
	);
}
