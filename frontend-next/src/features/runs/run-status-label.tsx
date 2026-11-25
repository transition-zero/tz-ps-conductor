import { useLingui } from "@lingui/react/macro";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { useFailureWords } from "@/features/runs/use-failure-words";
import { useNow } from "@/features/runs/use-now";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";
import {
	formatElapsed,
	formatObjective,
	isPartlyConverged,
} from "@/features/runs/utils";

export function RunStatusLabelElapsed({ since }: { since: string }) {
	const { i18n } = useLingui();
	const now = useNow();
	return formatElapsed((now - Date.parse(since)) / 1000, i18n);
}

export function RunStatusLabel({
	run,
	objective = false,
}: {
	run: Run;
	objective?: boolean;
}) {
	const { t, i18n } = useLingui();
	const labels = useRunStatusLabels();
	const failureWords = useFailureWords();
	if (run.status === "running" && run.started_at)
		return (
			<>
				{t`Running`}{" "}
				<span className="text-muted-foreground tabular-nums">
					· <RunStatusLabelElapsed since={run.started_at} />
				</span>
			</>
		);
	if (run.status === "failed" && run.failure_reason != null) {
		const reason = failureWords[run.failure_reason].short;
		return t`Failed · ${reason}`;
	}
	if (isPartlyConverged(run)) return t`Succeeded · partly converged`;
	if (objective && run.status === "succeeded" && run.objective != null) {
		const value = formatObjective(run.objective, i18n);
		return t`Succeeded · ${value}`;
	}
	return labels[run.status];
}
