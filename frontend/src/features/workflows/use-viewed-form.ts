import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { useMemo } from "react";
import { withRunValues } from "@/features/workflows/form";
import type { WorkflowView } from "@/features/workflows/use-workflow-view";

/** The form a read-only view shows: an earlier version's, or a run's at the values it started with. */
export function useViewedForm(view: WorkflowView): WorkflowForm | null {
	const stored = view.kind === "version" ? view.stored : undefined;
	const graph = view.kind === "run" ? view.graph : undefined;
	return useMemo(
		() =>
			graph !== undefined
				? withRunValues(graph.workflow, graph.values)
				: (stored?.workflow ?? null),
		[graph, stored],
	);
}
