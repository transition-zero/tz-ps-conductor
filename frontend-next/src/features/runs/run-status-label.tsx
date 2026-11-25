import { useLingui } from "@lingui/react/macro";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { useNow } from "@/features/runs/use-now";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";
import { formatElapsed } from "@/features/runs/utils";

export function RunStatusLabelElapsed({ since }: { since: string }) {
	const { i18n } = useLingui();
	const now = useNow();
	return formatElapsed((now - Date.parse(since)) / 1000, i18n);
}

export function RunStatusLabel({ run }: { run: Run }) {
	const { t } = useLingui();
	const labels = useRunStatusLabels();
	return run.status === "running" && run.started_at ? (
		<>
			{t`Running`}{" "}
			<span className="text-muted-foreground tabular-nums">
				· <RunStatusLabelElapsed since={run.started_at} />
			</span>
		</>
	) : (
		labels[run.status]
	);
}
