import type { RunStatus } from "@tz-ps-conductor/sdk/generated/model";
import { cn } from "@/lib/utils";

export const RUN_STATUS_DOT: Record<RunStatus, string> = {
	queued: "bg-warning/70 motion-safe:animate-pulse",
	running: "bg-warning motion-safe:animate-pulse",
	succeeded: "bg-success",
	failed: "bg-destructive",
	cancelled: "bg-foreground-faint",
};

export function RunStatusDot({
	status,
	partly = false,
}: {
	status: RunStatus;
	partly?: boolean;
}) {
	return (
		<span
			aria-hidden
			className={cn(
				"size-2 shrink-0 rounded-full",
				partly ? "bg-warning" : RUN_STATUS_DOT[status],
			)}
		/>
	);
}
