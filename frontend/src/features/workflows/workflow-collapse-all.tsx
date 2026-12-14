import { useLingui } from "@lingui/react/macro";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { readFunctions } from "@/features/workflows/functions";
import {
	buildColumn,
	buildFunctionColumn,
	listFoldable,
} from "@/features/workflows/layout";
import {
	isFoldedIn,
	useFoldScope,
	useWorkflowFolds,
} from "@/features/workflows/use-workflow-folds";
import { Button } from "@/ui/button";

/**
 * Folds every frame and shuts every call of the workflow and of its functions' own
 * frames, or unfolds and opens them all once every one is folded.
 */
export function WorkflowCollapseAll({ form }: { form: WorkflowForm }) {
	const { t } = useLingui();
	const scope = useFoldScope();
	const foldable = [
		...listFoldable(buildColumn(form)),
		...readFunctions(form).flatMap((fn) =>
			listFoldable(buildFunctionColumn(form, fn.name).items),
		),
	];
	const frames = foldable
		.filter((each) => !each.isCall)
		.map((each) => each.path);
	const calls = foldable.filter((each) => each.isCall).map((each) => each.path);
	const isAllFolded = useWorkflowFolds(
		(state) =>
			foldable.length > 0 &&
			foldable.every((each) =>
				isFoldedIn(
					state.folds,
					scope,
					each.path,
					each.isCall ? "call" : "frame",
				),
			),
	);
	return (
		<Button
			variant="ghost"
			disabled={foldable.length === 0}
			onClick={() => {
				const { setFolded, setOpen } = useWorkflowFolds.getState();
				setFolded(scope, frames, !isAllFolded);
				setOpen(scope, calls, isAllFolded);
			}}
		>
			{isAllFolded ? t`Expand all` : t`Collapse all`}
		</Button>
	);
}
