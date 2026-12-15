import { useLingui } from "@lingui/react/macro";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { findNode, listIds } from "@/features/workflows/form";
import {
	isFoldedIn,
	useFoldScope,
	useWorkflowFolds,
} from "@/features/workflows/use-workflow-folds";
import { Button } from "@/ui/button";

/** Folds every frame of the workflow, or unfolds them all once every one is folded. */
export function WorkflowCollapseAll({ form }: { form: WorkflowForm }) {
	const { t } = useLingui();
	const scope = useFoldScope();
	const frames = listIds(form).filter(
		(id) => findNode(form, id)?.kind !== "step",
	);
	const isAllFolded = useWorkflowFolds(
		(state) =>
			frames.length > 0 &&
			frames.every((id) => isFoldedIn(state.folds, scope, id)),
	);
	return (
		<Button
			variant="ghost"
			disabled={frames.length === 0}
			onClick={() =>
				useWorkflowFolds.getState().setFolded(scope, frames, !isAllFolded)
			}
		>
			{isAllFolded ? t`Expand all` : t`Collapse all`}
		</Button>
	);
}
