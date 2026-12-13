import type { UseQueryResult } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import type { ErrorType } from "@tz-ps-conductor/sdk/client";
import type { Error as Problem } from "@tz-ps-conductor/sdk/generated/model";
import type { StepPreview } from "@tz-ps-conductor/sdk/generated/model/stepPreview";
import type { WorkflowRunNode } from "@tz-ps-conductor/sdk/generated/model/workflowRunNode";
import { getGetWorkflowRunStepPreviewQueryOptions } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { findNode } from "@/features/workflows/form";
import { hasOutput } from "@/features/workflows/run-keys";
import { useWorkflowNodeRun } from "@/features/workflows/use-workflow-node-run";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";
import { isClientError } from "@/lib/errors";

/**
 * The shown run's preview of the step `id` in its shown pass, read once the step has
 * ended with an output. Undefined for a node that is not a step, or where no run is shown.
 */
export function useWorkflowStepPreview(id: string):
	| {
			key: string;
			node: WorkflowRunNode | undefined;
			runId: string;
			query: UseQueryResult<StepPreview, ErrorType<Problem>>;
	  }
	| undefined {
	const { form, shown } = useWorkflowRunContext();
	const run = useWorkflowNodeRun(id);
	const isStep = form !== null && findNode(form, id)?.kind === "step";
	const runId = shown?.id ?? "";
	const key = run?.key ?? "";
	const query = useQuery(
		getGetWorkflowRunStepPreviewQueryOptions(
			runId,
			{ step: key },
			{
				query: {
					// A refusal stands: an observer, or a pass picked again, never reads it again.
					enabled: (held) =>
						isStep &&
						run !== undefined &&
						hasOutput(run.node?.status, "step") &&
						!isClientError(held.state.error),
					// A step's output in a run never changes once it has ended, so it is kept.
					staleTime: Number.POSITIVE_INFINITY,
					gcTime: Number.POSITIVE_INFINITY,
				},
			},
		),
	);
	if (!isStep || run === undefined || shown === undefined) return undefined;
	return { key: run.key, node: run.node, runId: shown.id, query };
}
