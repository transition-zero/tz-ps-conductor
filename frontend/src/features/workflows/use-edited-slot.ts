import {
	type DraftSlot,
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import {
	handoverOf,
	useWorkflowSaved,
} from "@/features/workflows/use-workflow-saved";

/**
 * The slot the editor shows and edits: the one it opened, except in a created draft's
 * editor once `markSaved` has dropped the draft, which then holds the stored workflow's
 * until it opens it.
 */
export function useEditedSlot(
	project: string,
	workflow: string,
	opens: DraftSlot,
): DraftSlot {
	const isHandedOver = useWorkflowSaved(
		(state) => handoverOf(state.handovers, project, workflow) !== undefined,
	);
	const hasDraft = useWorkflowDrafts(
		(state) =>
			workflowDraftOf(state.drafts, project, workflow, "draft") !== undefined,
	);
	return opens === "draft" && isHandedOver && !hasDraft ? "stored" : opens;
}
