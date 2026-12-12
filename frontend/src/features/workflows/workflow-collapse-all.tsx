import { useLingui } from "@lingui/react/macro";
import { getRouteApi } from "@tanstack/react-router";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { findNode, listIds } from "@/features/workflows/form";
import {
	isFoldedIn,
	useWorkflowFolds,
} from "@/features/workflows/use-workflow-folds";
import { Button } from "@/ui/button";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/** Folds every frame of the workflow, or unfolds them all once every one is folded. */
export function WorkflowCollapseAll({ form }: { form: WorkflowForm }) {
	const { t } = useLingui();
	const { project, workflow } = routeApi.useParams();
	const frames = listIds(form).filter(
		(id) => findNode(form, id)?.kind !== "step",
	);
	const isAllFolded = useWorkflowFolds(
		(state) =>
			frames.length > 0 &&
			frames.every((id) => isFoldedIn(state.folds, project, workflow, id)),
	);
	return (
		<Button
			variant="ghost"
			disabled={frames.length === 0}
			onClick={() =>
				useWorkflowFolds
					.getState()
					.setFolded(project, workflow, frames, !isAllFolded)
			}
		>
			{isAllFolded ? t`Expand all` : t`Collapse all`}
		</Button>
	);
}
