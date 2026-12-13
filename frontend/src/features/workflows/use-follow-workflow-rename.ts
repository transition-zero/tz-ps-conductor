import { useLingui } from "@lingui/react/macro";
import { hashKey, useQueryClient } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import {
	getGetWorkflowRunQueryKey,
	getListWorkflowRunsQueryKey,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { getGetWorkflowQueryKey } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useEffect } from "react";
import {
	type DraftSlot,
	historyKey,
	useWorkflowDrafts,
} from "@/features/workflows/use-workflow-drafts";
import { useWorkflowRunStarts } from "@/features/workflows/use-workflow-run-starts";
import { workflowRunsQueryOptions } from "@/features/workflows/use-workflow-runs";
import { useWorkflowSaved } from "@/features/workflows/use-workflow-saved";
import { movedRunKeys } from "@/features/workflows/utils";
import {
	forgetFollowedRename,
	noteFollowedRename,
	subscribeWorkflowRenamed,
} from "@/features/workflows/workflow-renames";
import { removePath } from "@/lib/query-client";
import { toast } from "@/ui/toast";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/**
 * Moves the editor to the new name when another tab or window renames the workflow it
 * shows. The changes there moved with the rename, so leaving the old name does not ask.
 * An edit made here and not yet written, or made since the rename was heard, did not move,
 * nor did changes the renaming window's browser kept or refused to move, so the editor
 * then stays and says so.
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
		let isListening = true;
		// The name the editor is moving to, which a rename heard during a read starts from.
		let following = workflow;
		// Taken when the first rename of a chain is heard, so an edit made between two
		// renames of the chain is not taken for the state before them.
		let chainRevision: number | undefined;
		// Set when a later rename of the chain must stay, so an earlier read's continuation
		// does not move the editor to a name that rename left.
		let isChainStopped = false;
		// The single-run reads of the runs the chain moves, so a viewed run that stays under
		// the old name is not kept in the URL.
		let movedRuns = new Set<string>();
		const unsubscribe = subscribeWorkflowRenamed(async (renamed) => {
			if (
				renamed.project !== project ||
				renamed.from !== following ||
				renamed.isDraft !== (opens === "draft")
			)
				return;
			const key = historyKey(project, workflow, opens);
			const isUnwritten = () =>
				Object.hasOwn(useWorkflowDrafts.getState().unwritten, key);
			const lastRevision = () => {
				const { revisions } = useWorkflowDrafts.getState();
				return Object.hasOwn(revisions, key) ? revisions[key]?.last : undefined;
			};
			const stay = () =>
				toast.add({
					title: t`${workflow} was renamed to ${renamed.to} in another window.`,
					description: t`Copy what you need from the changes made here, then discard them.`,
					type: "warning",
				});
			if (
				isUnwritten() ||
				(renamed.moved !== "moved" && renamed.moved !== "none")
			) {
				if (following !== workflow) isChainStopped = true;
				return stay();
			}
			if (following === workflow) {
				chainRevision = lastRevision();
				isChainStopped = false;
				movedRuns = new Set();
			}
			following = renamed.to;
			// From the name the editor shows, so a rename later in the chain replaces the note.
			const chained = { ...renamed, from: workflow };
			// Noted before the read, so a run it reads under the new name is still this one's.
			noteFollowedRename(chained);
			// Read again before following, so the run shown is not taken for another
			// workflow's while it is read. The old name's list would read empty, so it is
			// left as it is and the new name's is read in its place.
			if (!renamed.isDraft) {
				const left = hashKey(
					workflowRunsQueryOptions(project, workflow).queryKey,
				);
				// A run an earlier read of the chain gave the middle name moves too.
				const moved = [...new Set([workflow, renamed.from])].flatMap((name) =>
					movedRunKeys(queryClient, project, name),
				);
				for (const queryKey of moved) movedRuns.add(hashKey(queryKey));
				await Promise.all([
					queryClient.invalidateQueries({
						queryKey: getListWorkflowRunsQueryKey(project),
						predicate: ({ queryHash }) => queryHash !== left,
					}),
					queryClient.prefetchQuery(
						workflowRunsQueryOptions(project, renamed.to),
					),
					...moved.map((queryKey) =>
						queryClient.invalidateQueries({ queryKey }),
					),
				]);
			}
			if (following !== renamed.to) return;
			if (isChainStopped) {
				forgetFollowedRename(chained);
				return;
			}
			// An edit made during the read did not move either, written since or not.
			const edited = lastRevision();
			if (
				!isListening ||
				isUnwritten() ||
				(edited !== undefined && edited !== chainRevision)
			) {
				forgetFollowedRename(chained);
				if (isListening) stay();
				return;
			}
			useWorkflowDrafts.getState().endHistory(project, workflow, opens);
			useWorkflowSaved.getState().forgetWorkflow(project, workflow);
			useWorkflowRunStarts.getState().forgetWorkflow(project, workflow);
			await navigate({
				params: { project, workflow: renamed.to },
				search: ({ run, ...previous }) =>
					run === undefined ||
					renamed.isDraft ||
					movedRuns.has(hashKey(getGetWorkflowRunQueryKey(run)))
						? { ...previous, run }
						: previous,
				replace: true,
				ignoreBlocker: true,
			});
			// The shell's listener spared the old name's reads while this editor showed them.
			if (!renamed.isDraft) {
				removePath(queryClient, getGetWorkflowQueryKey(project, workflow)[0]);
				queryClient.removeQueries({
					queryKey: workflowRunsQueryOptions(project, workflow).queryKey,
					exact: true,
				});
			}
		});
		return () => {
			isListening = false;
			unsubscribe();
		};
	}, [project, workflow, opens, navigate, queryClient, t]);
}
