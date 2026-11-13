import type { RunStatus } from "@tz-ps-composer/sdk/generated/model/runStatus";

export const RUN_POLL_MS = 5_000;

export const RUN_STATUS_DOT: Record<RunStatus, string> = {
	queued: "bg-foreground-faint motion-safe:animate-pulse",
	running: "bg-info motion-safe:animate-pulse",
	succeeded: "bg-success",
	failed: "bg-destructive",
	cancelled: "bg-foreground-faint",
};
