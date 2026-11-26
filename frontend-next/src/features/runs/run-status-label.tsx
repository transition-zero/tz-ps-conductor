import { useLingui } from "@lingui/react/macro";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useState } from "react";
import { useDuration } from "@/features/runs/use-duration";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";

function Elapsed({ since }: { since: string }) {
	const duration = useDuration();
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const id = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(id);
	}, []);
	return duration(Math.floor((now - Date.parse(since)) / 1000));
}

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
