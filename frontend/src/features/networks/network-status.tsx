import type { NetworkStatus as Status } from "@tz-ps-conductor/sdk/generated/model/networkStatus";
import { StatusDot, StatusPill, type Tone } from "#/ui/components/status";

const TONE: Record<Status, Tone> = {
	not_run: "neutral",
	succeeded: "success",
	failed: "danger",
	invalid: "danger",
	infeasible: "warning",
};

export function statusLabel(status: Status = "not_run"): string {
	return status.replaceAll("_", " ");
}

export function NetworkStatus({ status = "not_run" }: { status?: Status }) {
	return <StatusPill tone={TONE[status]}>{statusLabel(status)}</StatusPill>;
}

export function NetworkStatusDot({ status = "not_run" }: { status?: Status }) {
	const label = `Status: ${statusLabel(status)}`;
	return (
		<StatusDot
			tone={TONE[status]}
			role="img"
			aria-label={label}
			title={label}
		/>
	);
}
