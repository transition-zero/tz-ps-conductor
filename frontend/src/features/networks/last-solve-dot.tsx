import type {
	NetworkSummaryStatus,
	RunStatus,
} from "@tz-ps-conductor/sdk/generated/model";
import { RUN_STATUS_DOT } from "@/features/runs/run-status-dot";
import { cn } from "@/lib/utils";

const DOT = {
	...RUN_STATUS_DOT,
	invalid: "bg-destructive",
	infeasible: "bg-warning",
};

export function LastSolveDot({
	status,
}: {
	status: RunStatus | NetworkSummaryStatus;
}) {
	if (status === "not_run") return null;
	return (
		<span
			aria-hidden
			data-slot="last-solve-dot"
			className={cn("size-2 shrink-0 rounded-full", DOT[status])}
		/>
	);
}
