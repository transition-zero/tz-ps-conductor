import { useWorkflowNodeRun } from "@/features/workflows/use-workflow-node-run";
import {
	useWorkflowNodeStatusLabels,
	type WorkflowNodeStatusLabel,
} from "@/features/workflows/use-workflow-node-status-labels";

/** The use `path`'s status in the shown run, as a pill or frame draws it. */
export function useWorkflowNodeStatus(path: string):
	| (WorkflowNodeStatusLabel & {
			isQueued: boolean;
			isRunning: boolean;
	  })
	| undefined {
	const run = useWorkflowNodeRun(path);
	const labels = useWorkflowNodeStatusLabels();
	if (run?.node === undefined) return undefined;
	return {
		// A name read out again each second would be noise, so it leaves out the time.
		...labels(run.node, run.step, run.isLive, null),
		isQueued: run.isLive && run.node.status === "not_started",
		isRunning: run.node.status === "running",
	};
}
