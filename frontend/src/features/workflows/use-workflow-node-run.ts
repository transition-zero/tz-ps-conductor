import type { WorkflowRunNode } from "@tz-ps-conductor/sdk/generated/model/workflowRunNode";
import type { WorkflowRunStep } from "@tz-ps-conductor/sdk/generated/model/workflowRunStep";
import { findNode } from "@/features/workflows/form";
import { findRunNode, nodePlaceOf } from "@/features/workflows/run-keys";
import { useWorkflowPasses } from "@/features/workflows/use-workflow-passes";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";

/**
 * The node `id`'s entry in the shown run, matched by its id and passes where the run's
 * version held it, which may differ from where the draft holds it.
 */
export function useWorkflowNodeRun(id: string):
	| {
			key: string;
			node: WorkflowRunNode | undefined;
			step: WorkflowRunStep | undefined;
			isLive: boolean;
	  }
	| undefined {
	const { form, ran, nodes, steps, isLive, drawsStatuses, shown } =
		useWorkflowRunContext();
	const picked = useWorkflowPasses((state) =>
		state.runId === shown?.id ? state.picked : undefined,
	);
	if (!drawsStatuses || form === null || nodes === undefined) return undefined;
	const held = ran !== null && findNode(ran, id) !== undefined ? ran : form;
	const place = nodePlaceOf(held, nodes, id, picked);
	if (place === undefined) return undefined;
	return {
		key: place.key,
		node: findRunNode(nodes, id, place.passes),
		step: steps.get(place.key),
		isLive,
	};
}
