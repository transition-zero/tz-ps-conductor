import { useLingui } from "@lingui/react/macro";
import type { RunStatus } from "@tz-ps-conductor/sdk/generated/model";
import type { WorkflowRunStatus } from "@tz-ps-conductor/sdk/generated/model/workflowRunStatus";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";

export interface WorkflowRunStatusLabel {
	word: string;
	dot: RunStatus;
	partly: boolean;
}

export function useWorkflowRunStatusLabels(): Record<
	WorkflowRunStatus,
	WorkflowRunStatusLabel
> {
	const { t } = useLingui();
	const labels = useRunStatusLabels();
	const plain = (status: RunStatus) => ({
		word: labels[status],
		dot: status,
		partly: false,
	});
	return {
		queued: plain("queued"),
		running: plain("running"),
		succeeded: plain("succeeded"),
		failed: plain("failed"),
		cancelled: plain("cancelled"),
		not_converged: { word: t`Not converged`, dot: "succeeded", partly: true },
		stopped: { word: t`Stopped`, dot: "cancelled", partly: false },
	};
}
