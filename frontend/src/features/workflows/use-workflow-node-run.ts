import type { WorkflowRunNode } from "@tz-ps-conductor/sdk/generated/model/workflowRunNode";
import type { WorkflowRunStep } from "@tz-ps-conductor/sdk/generated/model/workflowRunStep";
import {
	findRunNode,
	holdsStoppedLoop,
	nodePlaceOf,
	placingForm,
} from "@/features/workflows/run-keys";
import { useWorkflowPasses } from "@/features/workflows/use-workflow-passes";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";

/**
 * The use `path`'s entry in the shown run, at its key where the run's version held it,
 * which may differ from where the draft holds it.
 */
export function useWorkflowNodeRun(path: string):
	| {
			key: string;
			node: WorkflowRunNode | undefined;
			step: WorkflowRunStep | undefined;
			isLive: boolean;
			isStopped: boolean;
	  }
	| undefined {
	const { form, ran, nodes, steps, isLive, drawsStatuses, shown } =
		useWorkflowRunContext();
	const picked = useWorkflowPasses((state) =>
		state.runId === shown?.id ? state.picked : undefined,
	);
	if (!drawsStatuses || form === null || nodes === undefined) return undefined;
	const placing = placingForm(form, ran, path);
	const place = nodePlaceOf(placing, nodes, path, picked);
	if (place === undefined) return undefined;
	const node = findRunNode(nodes, place.key);
	return {
		key: place.key,
		node,
		step: steps.get(place.key),
		isLive,
		isStopped:
			node?.status === "not_converged" &&
			holdsStoppedLoop(placing, nodes, path, place.key),
	};
}
