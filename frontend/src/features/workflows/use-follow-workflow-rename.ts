import { getRouteApi } from "@tanstack/react-router";
import { useEffect } from "react";
import type { DraftSlot } from "@/features/workflows/use-workflow-drafts";
import { useWorkflowRunStarts } from "@/features/workflows/use-workflow-run-starts";
import { useWorkflowSaved } from "@/features/workflows/use-workflow-saved";
import { subscribeWorkflowRenamed } from "@/features/workflows/workflow-renames";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/**
 * Moves the editor to the new name when another tab or window renames the workflow it
 * shows. The changes there moved with the rename, so leaving the old name does not ask.
 */
export function useFollowWorkflowRename(
	project: string,
	workflow: string,
	opens: DraftSlot,
): void {
	const navigate = routeApi.useNavigate();
	useEffect(
		() =>
			subscribeWorkflowRenamed((renamed) => {
				if (
					renamed.project !== project ||
					renamed.from !== workflow ||
					renamed.isDraft !== (opens === "draft")
				)
					return;
				useWorkflowSaved.getState().forgetWorkflow(project, workflow);
				useWorkflowRunStarts.getState().forgetWorkflow(project, workflow);
				void navigate({
					params: { project, workflow: renamed.to },
					search: (previous) => previous,
					replace: true,
					ignoreBlocker: true,
				});
			}),
		[project, workflow, opens, navigate],
	);
}
