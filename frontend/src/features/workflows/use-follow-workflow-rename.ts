import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { useEffect } from "react";
import {
	type DraftSlot,
	historyKey,
	useWorkflowDrafts,
} from "@/features/workflows/use-workflow-drafts";
import { renameCachedRuns } from "@/features/workflows/use-workflow-rename";
import { useWorkflowRunStarts } from "@/features/workflows/use-workflow-run-starts";
import { useWorkflowSaved } from "@/features/workflows/use-workflow-saved";
import { subscribeWorkflowRenamed } from "@/features/workflows/workflow-renames";
import { toast } from "@/ui/toast";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/**
 * Moves the editor to the new name when another tab or window renames the workflow it
 * shows. The changes there moved with the rename, so leaving the old name does not ask.
 * An edit made here and not yet written did not move, so the editor then stays and says so.
 */
export function useFollowWorkflowRename(
	project: string,
	workflow: string,
	opens: DraftSlot,
): void {
	const { t } = useLingui();
	const navigate = routeApi.useNavigate();
	const queryClient = useQueryClient();
	useEffect(
		() =>
			subscribeWorkflowRenamed((renamed) => {
				if (
					renamed.project !== project ||
					renamed.from !== workflow ||
					renamed.isDraft !== (opens === "draft")
				)
					return;
				const { unwritten } = useWorkflowDrafts.getState();
				if (Object.hasOwn(unwritten, historyKey(project, workflow, opens))) {
					toast.add({
						title: t`${workflow} was renamed to ${renamed.to} in another window.`,
						description: t`Save or discard the changes made here.`,
						type: "warning",
					});
					return;
				}
				for (const queryKey of renameCachedRuns(
					queryClient,
					project,
					workflow,
					renamed.to,
				))
					void queryClient.invalidateQueries({ queryKey });
				useWorkflowSaved.getState().forgetWorkflow(project, workflow);
				useWorkflowRunStarts.getState().forgetWorkflow(project, workflow);
				void navigate({
					params: { project, workflow: renamed.to },
					search: (previous) => previous,
					replace: true,
					ignoreBlocker: true,
				});
			}),
		[project, workflow, opens, navigate, queryClient, t],
	);
}
