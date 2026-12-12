import { isRunTarget, stepKeyOf } from "@/features/workflows/run-keys";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";

/**
 * What a run to or from the node `id` sends: its step key, and the shown run it reuses
 * for the steps above it, which only an ended run can give.
 */
export function useWorkflowRunTarget(id: string | undefined): {
	key: string | undefined;
	from: { runId: string; stepKey: string } | undefined;
	fromRunId: string | undefined;
} {
	const { form, nodes, shown, isLive } = useWorkflowRunContext();
	const key =
		form === null || id === undefined || !isRunTarget(form, id)
			? undefined
			: stepKeyOf(form, nodes, id)?.key;
	const fromRunId = shown === undefined || isLive ? undefined : shown.id;
	return {
		key,
		from:
			key === undefined || fromRunId === undefined
				? undefined
				: { runId: fromRunId, stepKey: key },
		fromRunId,
	};
}
