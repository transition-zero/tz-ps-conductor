import { useLingui } from "@lingui/react/macro";
import type { RunStatus } from "@tz-ps-conductor/sdk/generated/model";
import type { WorkflowRunNode } from "@tz-ps-conductor/sdk/generated/model/workflowRunNode";
import type { WorkflowRunStep } from "@tz-ps-conductor/sdk/generated/model/workflowRunStep";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";
import { formatElapsed, shortId } from "@/features/runs/utils";

export interface WorkflowNodeStatusLabel {
	words: string;
	dot: RunStatus | "warning" | "faint";
	variant: "solid" | "hollow";
}

/**
 * The words and dot of a node's status in a run. A running node's time is counted to
 * `now`, which the caller ticks, and left out when `now` is null.
 */
export function useWorkflowNodeStatusLabels(): (
	node: WorkflowRunNode,
	step: WorkflowRunStep | undefined,
	isLive: boolean,
	now?: number | null,
) => WorkflowNodeStatusLabel {
	const { t, i18n } = useLingui();
	const labels = useRunStatusLabels();
	return (node, step, isLive, now = Date.now()) => {
		const solid = (dot: WorkflowNodeStatusLabel["dot"], words: string) => ({
			words,
			dot,
			variant: "solid" as const,
		});
		const timed = (word: string) => {
			if (step === undefined) return word;
			const end =
				step.finished_at === null ? now : Date.parse(step.finished_at);
			if (end === null) return word;
			const elapsed = formatElapsed(
				(end - Date.parse(step.started_at)) / 1000,
				i18n,
			);
			return t`${word} · ${elapsed}`;
		};
		const detail = node.detail ?? step?.detail ?? null;
		switch (node.status) {
			case "not_started":
				return isLive
					? solid("queued", labels.queued)
					: solid("faint", t`Not run`);
			case "running":
				return solid("running", timed(labels.running));
			case "succeeded":
				return solid("succeeded", timed(labels.succeeded));
			case "reused": {
				const source = step?.reused_from_run_id;
				return {
					words:
						source == null ? t`Reused` : t`Reused from run ${shortId(source)}`,
					dot: "succeeded",
					variant: "hollow",
				};
			}
			case "failed":
				return solid(
					"failed",
					detail === null ? labels.failed : t`Failed · ${detail}`,
				);
			case "infeasible":
				return solid(
					"warning",
					detail === null ? t`Infeasible` : t`Infeasible · ${detail}`,
				);
			case "not_converged":
				return solid("warning", t`Not converged`);
			case "stopped":
				return solid("warning", t`Stopped`);
			case "cancelled":
				return solid("cancelled", labels.cancelled);
			case "skipped":
				return { words: t`Skipped`, dot: "faint", variant: "hollow" };
		}
	};
}
