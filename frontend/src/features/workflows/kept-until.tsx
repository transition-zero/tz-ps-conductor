import { useLingui } from "@lingui/react/macro";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";

// A run that has not ended has no expiry, because a live run never ages.
export function KeptUntil({ run }: { run: Pick<WorkflowRun, "expires_at"> }) {
	const { t, i18n } = useLingui();
	if (run.expires_at === null) return null;
	const date = i18n.date(run.expires_at, { dateStyle: "medium" });
	return (
		<p className="mx-2 mb-1.5 text-xs text-foreground-faint">
			{t`Kept until`} <time dateTime={run.expires_at}>{date}</time>
		</p>
	);
}
