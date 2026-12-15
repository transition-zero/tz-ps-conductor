import { useLingui } from "@lingui/react/macro";
import { useStartWorkflowRun } from "@/features/workflows/use-start-workflow-run";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";
import { WorkflowRunActions } from "@/features/workflows/workflow-run-actions";
import { WorkflowRunsList } from "@/features/workflows/workflow-runs-list";
import { Button } from "@/ui/button";
import { PlayIcon } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

/**
 * The dock's Runs tab: the ways to run at its top, then the earlier runs, or Save and run
 * when there are no runs. An earlier version lists the runs alone.
 */
export function WorkflowRunsTab({ showsActions }: { showsActions: boolean }) {
	const { t } = useLingui();
	const { runs, live, isListPending, isListError, refetchList } =
		useWorkflowRunContext();
	const { start, isBusy } = useStartWorkflowRun();
	if (runs === undefined && isListPending)
		return (
			<div className="m-4 grid gap-3 rounded-xl border p-4">
				<Skeleton className="h-3 w-2/3" />
				<Skeleton className="h-3 w-4/5" />
				<Skeleton className="h-3 w-1/2" />
			</div>
		);
	if (runs === undefined && isListError)
		return (
			<div className="m-4 grid justify-items-center gap-3 rounded-xl border border-dashed p-8">
				<p className="font-medium">{t`Could not load the runs. Try again.`}</p>
				<Button variant="outline" onClick={refetchList}>
					{t`Try again`}
				</Button>
			</div>
		);
	if (runs === undefined || runs.length === 0)
		return (
			<div className="m-4 grid justify-items-center gap-3 rounded-xl border border-dashed p-8">
				<p className="font-medium">{t`No runs yet`}</p>
				{showsActions && (
					<Button disabled={isBusy} onClick={() => start({})}>
						<PlayIcon />
						{t`Save and run`}
					</Button>
				)}
			</div>
		);
	return (
		<div className="grid gap-5 p-4">
			{showsActions && (
				<WorkflowRunActions as="list" disabled={live !== undefined || isBusy} />
			)}
			<WorkflowRunsList />
		</div>
	);
}
