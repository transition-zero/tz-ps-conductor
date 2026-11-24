import { getListWorkflowRunNodesQueryOptions } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { pollWhile } from "#/features/runs/run-status";
import { isWorkflowRunInFlight } from "#/features/workflow-runs/workflow-run-status";

/** The poll stops when the run ends, because the body carries the run's own status. */
export function runNodesQueryOptions(runId: string | undefined) {
	return getListWorkflowRunNodesQueryOptions(runId ?? "", {
		query: {
			enabled: runId !== undefined,
			refetchInterval: pollWhile(isWorkflowRunInFlight),
		},
	});
}
