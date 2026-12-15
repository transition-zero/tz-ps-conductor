import type { RunStatus } from "@tz-ps-conductor/sdk/generated/model";
import { cn } from "@/lib/utils";

export const RUN_STATUS_DOT: Record<RunStatus, string> = {
	queued: "bg-warning/70 motion-safe:animate-pulse",
	running: "bg-warning motion-safe:animate-pulse",
	succeeded: "bg-success",
	failed: "bg-destructive",
	cancelled: "bg-foreground-faint",
};

const HOLLOW_DOT: Record<RunStatus, string> = {
	queued: "border-warning/70",
	running: "border-warning",
	succeeded: "border-success",
	failed: "border-destructive",
	cancelled: "border-foreground-faint",
};

export function RunStatusDot({
	status,
	partly = false,
	variant = "solid",
}: {
	status: RunStatus;
	partly?: boolean;
	variant?: "solid" | "hollow";
}) {
	return (
		<span
			aria-hidden
			className={cn(
				"size-2 shrink-0 rounded-full",
				variant === "hollow"
					? cn("border-2", partly ? "border-warning" : HOLLOW_DOT[status])
					: partly
						? "bg-warning"
						: RUN_STATUS_DOT[status],
			)}
		/>
	);
}
