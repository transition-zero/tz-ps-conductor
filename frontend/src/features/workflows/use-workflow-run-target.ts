import {
	findRunTarget,
	isRunTarget,
	type TargetLoop,
} from "@/features/workflows/run-keys";
import { useWorkflowPasses } from "@/features/workflows/use-workflow-passes";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";

/**
 * What a run to or from the use `path` sends: its step key in the shown pass, and the shown run it reuses
 * for the steps above it, which only an ended run can give. Until the shown run's nodes
 * are read, a key inside a loop names no pass, and the run gives none.
 */
export function useWorkflowRunTarget(path: string | undefined): {
	key: string | undefined;
	loops: TargetLoop[];
	from: { runId: string; stepKey: string } | undefined;
	fromRunId: string | undefined;
	// The shown run has no stored version, which a run from it needs.
	isUnstored: boolean;
} {
	const { form, nodes, shown, isLive } = useWorkflowRunContext();
	const picked = useWorkflowPasses((state) =>
		state.runId === shown?.id ? state.picked : undefined,
	);
	const isPending = shown !== undefined && nodes === undefined;
	const place =
		form === null || path === undefined || !isRunTarget(form, path)
			? undefined
			: findRunTarget(form, nodes, path, picked);
	const key =
		place === undefined || (isPending && place.loops.length > 0)
			? undefined
			: place.key;
	const fromRunId =
		shown === undefined || isLive || isPending ? undefined : shown.id;
	const isUnstored =
		fromRunId !== undefined && shown?.workflow_version_id === null;
	return {
		key,
		loops: key === undefined ? [] : (place?.loops ?? []),
		from:
			key === undefined || fromRunId === undefined || isUnstored
				? undefined
				: { runId: fromRunId, stepKey: key },
		fromRunId,
		isUnstored,
	};
}
