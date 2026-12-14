import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import { getGetWorkflowRunQueryKey } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { getGetWorkflowQueryKey } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useEffect } from "react";
import {
	type DraftSlot,
	historyKey,
	useWorkflowDrafts,
} from "@/features/workflows/use-workflow-drafts";
import { olderRunsQueryKey } from "@/features/workflows/use-workflow-older-runs";
import { useWorkflowRunStarts } from "@/features/workflows/use-workflow-run-starts";
import { workflowRunsQueryOptions } from "@/features/workflows/use-workflow-runs";
import { useWorkflowSaved } from "@/features/workflows/use-workflow-saved";
import { renameCachedRuns } from "@/features/workflows/utils";
import {
	noteFollowedRename,
	subscribeWorkflowRenamed,
} from "@/features/workflows/workflow-renames";
import { removePath } from "@/lib/query-client";
import { toast } from "@/ui/toast";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/**
 * Moves the editor to the new name when another tab or window renames the workflow it
 * shows. The changes there moved with the rename, so leaving the old name does not ask.
 * An edit made here and not yet written did not move, nor did changes the renaming
 * window's browser kept or refused to move, so the editor then stays and says so.
 */
export function useFollowWorkflowRename(
	project: string,
	workflow: string,
	opens: DraftSlot,
): void {
	const { t } = useLingui();
	const navigate = routeApi.useNavigate();
	const queryClient = useQueryClient();
	useEffect(() => {
		// The name the editor is moving to, which a rename heard before it arrives starts from.
		let following = workflow;
		const unsubscribe = subscribeWorkflowRenamed(async (renamed) => {
			if (
				renamed.project !== project ||
				renamed.from !== following ||
				renamed.isDraft !== (opens === "draft")
			)
				return;
			if (
				Object.hasOwn(
					useWorkflowDrafts.getState().unwritten,
					historyKey(project, workflow, opens),
				) ||
				(renamed.moved !== "moved" && renamed.moved !== "none")
			) {
				toast.add({
					title: t`${workflow} was renamed to ${renamed.to} in another window.`,
					description: t`Copy what you need from the changes made here, then discard them.`,
					type: "warning",
				});
				return;
			}
			following = renamed.to;
			// From the name the editor shows, so a rename later in the chain replaces the note.
			noteFollowedRename({ ...renamed, from: workflow });
			const moved = renamed.isDraft
				? []
				: renameCachedRuns(queryClient, project, renamed.from, renamed.to);
			useWorkflowDrafts.getState().endHistory(project, workflow, opens);
			useWorkflowSaved.getState().forgetWorkflow(project, workflow);
			useWorkflowRunStarts.getState().forgetWorkflow(project, workflow);
			let viewed: string | undefined;
			await navigate({
				params: { project, workflow: renamed.to },
				search: ({ run, ...previous }) => {
					// A run the cache has not read yet, or one a read already answered under the
					// new name, is the workflow's; only a run that keeps the old name is not.
					const held =
						run === undefined
							? undefined
							: queryClient.getQueryData<WorkflowRun>(
									getGetWorkflowRunQueryKey(run),
								);
					const isKept =
						renamed.isDraft || held === undefined || held.name === renamed.to;
					viewed = isKept ? run : undefined;
					return isKept ? { ...previous, run } : previous;
				},
				replace: true,
				ignoreBlocker: true,
			});
			if (renamed.isDraft) return;
			// The shell's listener spared the old name's reads while this editor showed them.
			removePath(queryClient, getGetWorkflowQueryKey(project, workflow)[0]);
			queryClient.removeQueries({
				queryKey: workflowRunsQueryOptions(project, workflow).queryKey,
				exact: true,
			});
			queryClient.removeQueries({
				queryKey: olderRunsQueryKey(project, workflow),
				exact: true,
			});
			for (const queryKey of [
				workflowRunsQueryOptions(project, renamed.to).queryKey,
				...moved,
			])
				void queryClient.invalidateQueries({ queryKey, exact: true });
			if (viewed === undefined) return;
			const viewedKey = getGetWorkflowRunQueryKey(viewed);
			// A first read sent under the old name may be in flight or have answered while
			// the editor moved; an invalidation alone would join the one in flight.
			if (queryClient.getQueryData<WorkflowRun>(viewedKey)?.name !== renamed.to)
				void queryClient
					.cancelQueries({ queryKey: viewedKey, exact: true })
					.then(() =>
						queryClient.invalidateQueries({ queryKey: viewedKey, exact: true }),
					);
		});
		return unsubscribe;
	}, [project, workflow, opens, navigate, queryClient, t]);
}
