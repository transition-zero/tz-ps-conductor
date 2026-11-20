import { useLingui } from "@lingui/react/macro";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useState } from "react";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";

function Elapsed({ since }: { since: string }) {
	const { t, i18n } = useLingui();
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const id = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(id);
	}, []);
	const whole = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
	const h = i18n.number(Math.floor(whole / 3600));
	const m = i18n.number(Math.floor((whole % 3600) / 60));
	const s = i18n.number(whole % 60);
	return whole >= 3600
		? t`${h}h ${m}m`
		: whole >= 60
			? t`${m}m ${s}s`
			: t`${s}s`;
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
