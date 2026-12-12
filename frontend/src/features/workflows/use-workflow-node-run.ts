import type { WorkflowRunNode } from "@tz-ps-conductor/sdk/generated/model/workflowRunNode";
import type { WorkflowRunStep } from "@tz-ps-conductor/sdk/generated/model/workflowRunStep";
import { findRunNode, nodePlaceOf } from "@/features/workflows/run-keys";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";

/** The node `id`'s entry in the shown run, matched by its id and passes. */
export function useWorkflowNodeRun(id: string):
	| {
			key: string;
			node: WorkflowRunNode | undefined;
			step: WorkflowRunStep | undefined;
			isLive: boolean;
	  }
	| undefined {
	const { form, nodes, steps, isLive, drawsStatuses } = useWorkflowRunContext();
	if (!drawsStatuses || form === null || nodes === undefined) return undefined;
	const place = nodePlaceOf(form, nodes, id);
	if (place === undefined) return undefined;
	return {
		key: place.key,
		node: findRunNode(nodes, id, place.passes),
		step: steps.get(place.key),
		isLive,
	};
}
