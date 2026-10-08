import { cn } from "cn";
import type { NetworkStatus as Status } from "#/sdk/generated/model/networkStatus";

const DOT: Record<Status, string> = {
	not_run: "bg-muted-foreground",
	succeeded: "bg-success",
	failed: "bg-destructive",
	invalid: "bg-destructive",
	infeasible: "bg-warning",
};

export function statusLabel(status: Status = "not_run"): string {
	return status.replaceAll("_", " ");
}

export function NetworkStatus({ status = "not_run" }: { status?: Status }) {
	return (
		<span className="inline-flex h-6 items-center gap-1.5 rounded-full border bg-background px-2 text-xs">
			<span className={cn("size-2.5 rounded-full", DOT[status])} />
			{statusLabel(status)}
		</span>
	);
}

export function StatusDot({ status = "not_run" }: { status?: Status }) {
	const label = `Status: ${statusLabel(status)}`;
	return (
		<span
			role="img"
			aria-label={label}
			title={label}
			className={cn("size-2 shrink-0 rounded-full", DOT[status])}
		/>
	);
}
