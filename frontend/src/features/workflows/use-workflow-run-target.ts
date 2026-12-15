import { isRunTarget, stepKeyOf } from "@/features/workflows/run-keys";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";

/**
 * What a run to or from the node `id` sends: its step key, and the shown run it reuses
 * for the steps above it, which only an ended run can give. Until the shown run's nodes
 * are read, a key inside a loop names no pass, and the run gives none.
 */
export function useWorkflowRunTarget(id: string | undefined): {
	key: string | undefined;
	from: { runId: string; stepKey: string } | undefined;
	fromRunId: string | undefined;
} {
	const { form, nodes, shown, isLive } = useWorkflowRunContext();
	const isPending = shown !== undefined && nodes === undefined;
	const place =
		form === null || id === undefined || !isRunTarget(form, id)
			? undefined
			: stepKeyOf(form, nodes, id);
	const key =
		place === undefined || (isPending && place.passes.length > 0)
			? undefined
			: place.key;
	const fromRunId =
		shown === undefined || isLive || isPending ? undefined : shown.id;
	return {
		key,
		from:
			key === undefined || fromRunId === undefined
				? undefined
				: { runId: fromRunId, stepKey: key },
		fromRunId,
	};
}
