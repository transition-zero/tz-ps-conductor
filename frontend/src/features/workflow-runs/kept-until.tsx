import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import { formatDate } from "#/lib/format-date";

// A run that has not ended has no expiry, because a live run never ages.
export function KeptUntil({
	run,
	separator = "",
}: {
	run: Pick<WorkflowRun, "expires_at">;
	separator?: string;
}) {
	if (run.expires_at === null) {
		return null;
	}
	return (
		<>
			{separator}kept until{" "}
			<time dateTime={run.expires_at}>{formatDate(run.expires_at)}</time>
		</>
	);
}
