import { useLingui } from "@lingui/react/macro";
import { useIsMutating } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { saveMutationKey } from "@/features/workflows/use-save-workflow";
import {
	type DraftSlot,
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { toast } from "@/ui/toast";

const editsOf = (project: string, workflow: string, slot: DraftSlot) =>
	Math.max(
		workflowDraftOf(
			useWorkflowDrafts.getState().drafts,
			project,
			workflow,
			slot,
		)?.edits ?? 0,
		0,
	);

const opensDraft = (search: object) =>
	"draft" in search && search.draft === true;

/**
 * Asks before the editor is left for another page, or for the other slot of its name,
 * while its draft holds edits; a change of step or tab never asks, and a create opens its
 * stored workflow without asking. Leave stays, and says so, when the browser refuses the
 * draft. Closing the tab does not ask: the draft is written as the page hides, and nor
 * does leaving while a save is in flight, which carries the edits it sent.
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
	const isSaving =
		useIsMutating({ mutationKey: saveMutationKey(project, workflow) }) > 0;
	const edits = useWorkflowDrafts((state) =>
		Math.max(
			workflowDraftOf(state.drafts, project, workflow, slot)?.edits ?? 0,
			0,
		),
	);
	const blocker = useBlocker({
		shouldBlockFn: ({ current, next }) =>
			(current.pathname !== next.pathname ||
				opensDraft(current.search) !== opensDraft(next.search)) &&
			editsOf(project, workflow, slot) > 0,
		withResolver: true,
		enableBeforeUnload: false,
		disabled: edits === 0 || isSaving,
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
