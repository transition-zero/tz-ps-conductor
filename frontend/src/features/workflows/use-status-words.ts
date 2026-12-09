import { useLingui } from "@lingui/react/macro";
import type { NodeStatus } from "@tz-ps-conductor/sdk/generated/model/nodeStatus";
import type { WorkflowRunStatus } from "@tz-ps-conductor/sdk/generated/model/workflowRunStatus";

/** What a node's or a run's status reads as, in a word or two. */
export function useStatusWords() {
	const { t } = useLingui();
	const words: Record<NodeStatus | WorkflowRunStatus, string> = {
		not_started: t`not started`,
		queued: t`queued`,
		running: t`running`,
		succeeded: t`succeeded`,
		partially_succeeded: t`partly succeeded`,
		infeasible: t`infeasible`,
		not_converged: t`hit its pass limit`,
		failed: t`failed`,
		cancelled: t`cancelled`,
		stopped: t`stopped`,
		reused: t`reused`,
		skipped: t`skipped`,
	};
	return (status: NodeStatus | WorkflowRunStatus) => words[status];
}
