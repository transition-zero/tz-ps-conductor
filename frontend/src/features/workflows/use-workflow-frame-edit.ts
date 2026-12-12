import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import {
	type FrameEditBlocked,
	findFrameEditBreak,
	stepListQueryOptions,
} from "@/features/workflows/steps";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { toast } from "@/ui/toast";

/**
 * Edits a frame's own values, refusing a change that breaks a frame the server's check
 * keeps, a loop's stop test or an If's condition (`findFrameEditBreak`), with a toast naming it.
 */
export function useWorkflowFrameEdit() {
	const { t } = useLingui();
	const { edit } = useWorkflowEditing();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	return (change: (form: WorkflowForm) => WorkflowForm, coalesce?: string) => {
		if (steps === undefined) {
			toast.add({
				title: t`That change is refused: the step catalog has not loaded.`,
				type: "error",
			});
			return;
		}
		let blocked: FrameEditBlocked | undefined;
		edit((current) => {
			const next = change(current);
			blocked = findFrameEditBreak(current, next, steps);
			return blocked === undefined ? next : current;
		}, coalesce);
		if (blocked === undefined) return;
		const frame = blocked.blockedBy;
		const reasons: Record<FrameEditBlocked["reason"], string> = {
			reads: t`That change is refused: the first step of ${frame} would read what it does not take.`,
			carries: t`That change is refused: ${frame} would start from what its passes do not give.`,
			branches: t`That change is refused: the branches of ${frame} would give different types.`,
			follows: t`That change is refused: the step after ${frame} would read what it no longer gives.`,
			tests: t`That change is refused: the stop test of ${frame} would read what it no longer can.`,
			condition: t`That change is refused: the condition of ${frame} would read what it no longer can.`,
		};
		toast.add({ title: reasons[blocked.reason], type: "error" });
	};
}
