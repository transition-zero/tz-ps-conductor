import { useBlocker } from "@tanstack/react-router";
import {
	type DraftSlot,
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";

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

/**
 * Asks before the editor is left for another page while its draft holds edits; a change
 * of step or tab never asks. Closing the tab does not ask: the draft is written as the
 * page hides.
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
	const edits = useWorkflowDrafts((state) =>
		Math.max(
			workflowDraftOf(state.drafts, project, workflow, slot)?.edits ?? 0,
			0,
		),
	);
	const blocker = useBlocker({
		shouldBlockFn: ({ current, next }) =>
			current.pathname !== next.pathname &&
			editsOf(project, workflow, slot) > 0,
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
			await useWorkflowDrafts.getState().flush();
			blocker.proceed();
		},
	};
}
