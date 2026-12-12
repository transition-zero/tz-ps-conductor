import { useLingui } from "@lingui/react/macro";
import { useStartWorkflowRun } from "@/features/workflows/use-start-workflow-run";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";
import { WorkflowRunActions } from "@/features/workflows/workflow-run-actions";
import { Button } from "@/ui/button";
import { PlayIcon } from "@/ui/icons";

/** The dock's Runs tab: the ways to run at its top, or Save and run when there are no runs. */
export function WorkflowRunsTab({ isReadOnly }: { isReadOnly: boolean }) {
	const { t } = useLingui();
	const { runs, isLive } = useWorkflowRunContext();
	const { start, isStarting } = useStartWorkflowRun();
	if (runs === undefined || runs.length === 0)
		return (
			<div className="m-4 grid justify-items-center gap-3 rounded-xl border border-dashed p-8">
				<p className="font-medium">{t`No runs yet`}</p>
				{!isReadOnly && (
					<Button disabled={isStarting} onClick={() => start({})}>
						<PlayIcon />
						{t`Save and run`}
					</Button>
				)}
			</div>
		);
	if (isReadOnly) return null;
	return (
		<div className="p-4">
			<WorkflowRunActions as="list" disabled={isLive || isStarting} />
		</div>
	);
}
