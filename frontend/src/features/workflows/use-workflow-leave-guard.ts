import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { saveMutationKey } from "@/features/workflows/use-save-workflow";
import {
	type DraftSlot,
	type SentDraft,
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { toast } from "@/ui/toast";

const opensDraft = (search: object) =>
	"draft" in search && search.draft === true;

/**
 * Asks before the editor is left for another page, or for the other slot of its name,
 * while its draft holds edits; a change of step or tab never asks, and a create opens its
 * stored workflow without asking. Leave stays, and says so, when the browser refuses the
 * draft. Closing the tab does not ask: the draft is written as the page hides. Nor does
 * leaving while a save in flight carries every edit the draft holds, unless the browser
 * has refused the drafts.
 */
export function useWorkflowLeaveGuard(
	project: string,
	workflow: string,
	slot: DraftSlot,
): {
	isAsking: boolean;
	edits: number;
	stay: () => void;
	leave: () => Promise<void>;
} {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const edits = useWorkflowDrafts((state) =>
		Math.max(
			workflowDraftOf(state.drafts, project, workflow, slot)?.edits ?? 0,
			0,
		),
	);
	const blocker = useBlocker({
		shouldBlockFn: ({ current, next }) => {
			if (
				current.pathname === next.pathname &&
				opensDraft(current.search) === opensDraft(next.search)
			)
				return false;
			const { drafts, refused } = useWorkflowDrafts.getState();
			const draft = workflowDraftOf(drafts, project, workflow, slot);
			if (draft === undefined || draft.edits <= 0) return false;
			const text = JSON.stringify(draft.form);
			const isSent = queryClient
				.getMutationCache()
				.findAll({
					mutationKey: saveMutationKey(project, workflow),
					status: "pending",
				})
				.some(
					(saving) =>
						(saving.state.variables as SentDraft | undefined)?.text === text,
				);
			return refused || !isSent;
		},
		withResolver: true,
		enableBeforeUnload: false,
		disabled: edits === 0,
	});
	const isAsking = blocker.status === "blocked";
	return {
		isAsking,
		edits,
		stay: () => {
			if (blocker.status === "blocked") blocker.reset();
		},
		leave: async () => {
			if (blocker.status !== "blocked") return;
			if (await useWorkflowDrafts.getState().flush()) blocker.proceed();
			else
				toast.add({
					title: t`Could not keep your changes in this browser. Save or discard them before you leave.`,
					type: "error",
				});
		},
	};
}
