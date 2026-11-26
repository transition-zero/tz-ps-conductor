import { useLingui } from "@lingui/react/macro";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { Elapsed } from "@/components/elapsed";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";

export function RunStatusLabel({ run }: { run: Run }) {
	const { t } = useLingui();
	const labels = useRunStatusLabels();
	return run.status === "running" && run.started_at ? (
		<>
			{t`Running`}{" "}
			<span className="text-muted-foreground tabular-nums">
				· <Elapsed since={run.started_at} />
			</span>
		</>
	) : (
		labels[run.status]
	);
}
