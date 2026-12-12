import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { claimAnnouncement } from "@/features/runs/utils";
import { isRunLive } from "@/features/workflows/run-keys";
import { useWorkflowRunStatusLabels } from "@/features/workflows/use-workflow-run-status-labels";
import type { WorkflowRuns } from "@/features/workflows/use-workflow-runs";
import { toast } from "@/ui/toast";

/**
 * Says once when a run this editor saw live has ended. The ending is read from the runs
 * list, whose `note` says why a run that failed before any step did.
 */
export function useWorkflowRunEnded(
	name: string,
	{ runs, shown }: Pick<WorkflowRuns, "runs" | "shown">,
): void {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const labels = useWorkflowRunStatusLabels();
	const watched = useRef(new Set<string>());
	useEffect(() => {
		if (shown !== undefined && isRunLive(shown)) watched.current.add(shown.id);
		for (const run of runs ?? []) {
			if (isRunLive(run)) {
				watched.current.add(run.id);
				continue;
			}
			if (!watched.current.delete(run.id)) continue;
			if (!claimAnnouncement(queryClient, run.id)) continue;
			const word = labels[run.status].word;
			toast.add({
				title: t`${name}: ${word}`,
				...(run.note !== null && { description: run.note }),
			});
		}
	}, [runs, shown, labels, queryClient, name, t]);
}
