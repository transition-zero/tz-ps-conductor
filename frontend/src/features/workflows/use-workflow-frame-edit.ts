import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import {
	type Blocked,
	findFrameEditBreak,
	stepListQueryOptions,
} from "@/features/workflows/steps";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { toast } from "@/ui/toast";

/**
 * Edits a frame's own values, refusing a change that breaks a frame the server's check
 * keeps (`findFrameEditBreak`), with a toast naming it.
 */
export function useWorkflowFrameEdit() {
	const { t } = useLingui();
	const { edit } = useWorkflowEditing();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	return (change: (form: WorkflowForm) => WorkflowForm, coalesce?: string) => {
		let blocked: Blocked | undefined;
		edit((current) => {
			const next = change(current);
			blocked =
				steps === undefined
					? undefined
					: findFrameEditBreak(current, next, steps);
			return blocked === undefined ? next : current;
		}, coalesce);
		if (blocked === undefined) return;
		const frame = blocked.blockedBy;
		const reasons: Record<Blocked["reason"], string> = {
			reads: t`That change is refused: the first step of ${frame} would read what it does not take.`,
			carries: t`That change is refused: ${frame} would start from what its passes do not give.`,
			branches: t`That change is refused: the branches of ${frame} would give different types.`,
		};
		toast.add({ title: reasons[blocked.reason], type: "error" });
	};
}
