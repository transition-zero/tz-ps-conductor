import { useQueryClient } from "@tanstack/react-query";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import {
	getGetWorkflowRunQueryOptions,
	useCancelWorkflowRun,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { toastProblem } from "#/features/forms/problem";
import { pollWhile } from "#/features/runs/run-status";
import {
	isWorkflowRunInFlight,
	WorkflowRunPill,
} from "#/features/workflow-runs/workflow-run-status";
import { Button } from "#/ui/components/button";

/** The run the editor started, polled while it is in flight and left alone once it ends. */
export function editorRunQueryOptions(runId: string | undefined) {
	return getGetWorkflowRunQueryOptions(runId ?? "", {
		query: {
			enabled: runId !== undefined,
			refetchInterval: pollWhile(isWorkflowRunInFlight),
		},
	});
}

export function EditorRunStatus({ run }: { run: WorkflowRun }) {
	const queryClient = useQueryClient();
	const cancel = useCancelWorkflowRun();
	return (
		<div className="flex items-center gap-2">
			<WorkflowRunPill run={run} />
			{isWorkflowRunInFlight(run) && (
				<Button
					variant="destructive"
					size="sm"
					disabled={cancel.isPending}
					onClick={() => {
						cancel
							.mutateAsync({ id: run.id })
							.then(() =>
								queryClient.invalidateQueries({
									queryKey: editorRunQueryOptions(run.id).queryKey,
								}),
							)
							.catch((refused: unknown) =>
								toastProblem(refused, "The run could not be cancelled."),
							);
					}}
				>
					Cancel run
				</Button>
			)}
		</div>
	);
}
