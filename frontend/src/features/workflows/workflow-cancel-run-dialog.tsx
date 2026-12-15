import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunPage } from "@tz-ps-conductor/sdk/generated/model/workflowRunPage";
import {
	cancelWorkflowRun,
	getCancelWorkflowRunMutationKey,
	getListWorkflowRunNodesQueryKey,
	getListWorkflowRunStepsQueryKey,
	getListWorkflowRunsQueryKey,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { getGetWorkflowQueryOptions } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useRef } from "react";
import {
	workflowRunQueryOptions,
	workflowRunsQueryOptions,
} from "@/features/workflows/use-workflow-runs";
import { storedWorkflowQueryOptions } from "@/features/workflows/utils";
import { WorkflowLiveRunStatus } from "@/features/workflows/workflow-live-run-status";
import { problemOf } from "@/lib/errors";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { toast } from "@/ui/toast";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/** Asks before cancelling a live run of the editor's workflow. */
export function WorkflowCancelRunDialog({
	run,
	open,
	onOpenChange,
}: {
	run: WorkflowRun;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const { t, i18n } = useLingui();
	const { project, workflow } = routeApi.useParams();
	const queryClient = useQueryClient();
	const keep = useRef<HTMLButtonElement>(null);
	const head = useQuery({
		...storedWorkflowQueryOptions(project, workflow),
		staleTime: "static",
	}).data;
	const versionId = run.workflow_version_id ?? undefined;
	const isHead = head?.version.version_id === versionId;
	const version = useQuery({
		...getGetWorkflowQueryOptions(project, workflow, { version: versionId }),
		staleTime: "static",
		enabled: open && versionId !== undefined && head !== undefined && !isHead,
	}).data;
	const number = (isHead ? head : version)?.version.version_number;
	const cancel = useMutation({
		mutationKey: [...getCancelWorkflowRunMutationKey(), run.id],
		mutationFn: () => cancelWorkflowRun(run.id),
		onSuccess: (cancelled) => {
			queryClient.setQueryData<WorkflowRunPage>(
				workflowRunsQueryOptions(project, workflow).queryKey,
				(held) =>
					held && {
						...held,
						items: held.items.map((each) =>
							each.id === cancelled.id ? cancelled : each,
						),
					},
			);
			queryClient.setQueryData<WorkflowRun>(
				workflowRunQueryOptions(cancelled.id).queryKey,
				(held) => held && cancelled,
			);
			onOpenChange(false);
		},
		onError: (error) => {
			const detail = problemOf(error)?.detail;
			toast.add({
				title: t`Could not cancel the run`,
				description: typeof detail === "string" ? detail : t`Try again.`,
				type: "error",
			});
		},
		onSettled: () =>
			Promise.all([
				queryClient.invalidateQueries({
					queryKey: getListWorkflowRunsQueryKey(project),
				}),
				queryClient.invalidateQueries({
					queryKey: getListWorkflowRunNodesQueryKey(run.id),
				}),
				// An answer that the run has ended stops its polls before they see the end.
				queryClient
					.cancelQueries({
						queryKey: getListWorkflowRunStepsQueryKey(run.id),
						exact: true,
					})
					.then(() =>
						queryClient.invalidateQueries({
							queryKey: getListWorkflowRunStepsQueryKey(run.id),
						}),
					),
			]),
	});
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next && !cancel.isPending) onOpenChange(false);
			}}
		>
			<DialogContent initialFocus={keep}>
				<DialogHeader>
					<DialogTitle>{t`Cancel run`}</DialogTitle>
				</DialogHeader>
				<div className="flex items-center justify-between gap-4 rounded-md bg-muted px-4 py-3">
					<span className="min-w-0 truncate">
						{workflow}
						{number !== undefined && (
							<span className="text-muted-foreground">
								{" "}
								· {t`v${i18n.number(number)}`}
							</span>
						)}
					</span>
					<WorkflowLiveRunStatus run={run} />
				</div>
				<DialogFooter>
					<Button
						variant="destructive"
						className="me-auto"
						disabled={cancel.isPending}
						onClick={() => cancel.mutate()}
					>
						{t`Cancel run`}
					</Button>
					<Button
						ref={keep}
						disabled={cancel.isPending}
						onClick={() => onOpenChange(false)}
					>
						{t`Keep running`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
