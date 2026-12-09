import { useQuery } from "@tanstack/react-query";
import type { NodeStatus } from "@tz-ps-conductor/sdk/generated/model/nodeStatus";
import { getGetWorkflowRunStepPreviewQueryOptions } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { hasOutput } from "@/features/workflows/statuses";
import { useEditor } from "@/features/workflows/use-editor";

/** The shown run's preview of one step key, read once the step has an output. */
export function useStepPreview(
	stepKey: string,
	status: NodeStatus | undefined,
) {
	const { shown } = useEditor();
	const runId = shown.run?.id;
	return useQuery(
		getGetWorkflowRunStepPreviewQueryOptions(
			runId ?? "",
			{ step: stepKey },
			{
				query: {
					enabled: runId !== undefined && hasOutput(status),
					// A step's output in a run never changes once it has one.
					staleTime: Number.POSITIVE_INFINITY,
					retry: false,
				},
			},
		),
	);
}
