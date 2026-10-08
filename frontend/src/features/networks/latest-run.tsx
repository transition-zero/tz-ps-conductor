import type { QueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
	failureWords,
	formatElapsed,
	formatObjective,
	fullObjective,
	isInFlight,
} from "#/features/runs/run-format";
import type { Run } from "#/sdk/generated/model/run";
import type { RunStatus } from "#/sdk/generated/model/runStatus";
import {
	getGetNetworkQueryKey,
	getListNetworksQueryKey,
} from "#/sdk/generated/networks/networks";
import { getListRunsQueryOptions } from "#/sdk/generated/runs/runs";

const POLL_MS = 5_000;

export function latestRunQueryOptions(project: string, network: string) {
	return {
		...getListRunsQueryOptions({ project, network, limit: 1 }),
		refetchInterval: ({
			state,
		}: {
			state: { data?: { items: readonly Run[] } };
		}) => (isInFlight(state.data?.items[0]) ? POLL_MS : false),
	};
}

const DOT: Record<RunStatus, string> = {
	queued: "bg-muted-foreground motion-safe:animate-pulse",
	running: "bg-primary motion-safe:animate-pulse",
	succeeded: "bg-success",
	failed: "bg-destructive",
	cancelled: "bg-muted-foreground",
};

const PILL =
	"inline-flex h-6 items-center gap-1.5 rounded-full border bg-background px-2 text-foreground text-xs";

export function Elapsed({ since }: { since: string }) {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 1_000);
		return () => clearInterval(timer);
	}, []);
	return formatElapsed((now - Date.parse(since)) / 1_000);
}

function describe(run: Run) {
	switch (run.status) {
		case "queued":
			return "Queued";
		case "running":
			return (
				<>
					Running · <Elapsed since={run.started_at ?? run.submitted_at} />
				</>
			);
		case "succeeded":
			return run.objective == null
				? "Succeeded"
				: `Succeeded · objective ${formatObjective(run.objective)}`;
		case "failed":
			return run.failure_reason == null
				? "Failed"
				: `Failed · ${failureWords(run.failure_reason)}`;
		case "cancelled":
			return "Cancelled";
	}
}

const objectiveTitle = (run: Run) =>
	run.status === "succeeded" && run.objective != null
		? `Objective ${fullObjective(run.objective)}`
		: undefined;

export function RunPill({ run }: { run: Run }) {
	return (
		<span className={PILL} title={objectiveTitle(run)}>
			<span className={cn("size-2 rounded-full", DOT[run.status])} />
			{describe(run)}
		</span>
	);
}

export function RunStatusUnavailablePill() {
	return (
		<span className={PILL}>
			<span className="size-2 rounded-full bg-muted-foreground/50" />
			Run status unavailable
		</span>
	);
}

// A finished run is another version's once the network has moved on: it wrote its
// results onto a version, or was submitted for one, that is no longer current.
export function ranOnAnotherVersion(
	run: Run,
	versionId: string | null | undefined,
): boolean {
	if (isInFlight(run)) {
		return false;
	}
	const ran = run.output_version_id ?? run.network?.version_id;
	return ran != null && ran !== versionId;
}

export function LatestRunPill({
	run,
	changed = false,
}: {
	run: Run | undefined;
	changed?: boolean;
}) {
	if (run !== undefined && changed && !isInFlight(run)) {
		return (
			<Link
				to="/runs/$id"
				params={{ id: run.id }}
				className={cn(PILL, "hover:bg-muted")}
			>
				<span className="size-2 rounded-full bg-muted-foreground/50" />
				Changed since the last run
			</Link>
		);
	}
	if (run === undefined) {
		return (
			<span className={PILL}>
				<span className="size-2 rounded-full bg-muted-foreground/50" />
				Not run yet
			</span>
		);
	}
	return (
		<Link
			to="/runs/$id"
			params={{ id: run.id }}
			className={cn(PILL, "hover:bg-muted")}
			title={objectiveTitle(run)}
		>
			<span className={cn("size-2 rounded-full", DOT[run.status])} />
			{describe(run)}
		</Link>
	);
}

// A finished run becomes the network's current version, whatever its outcome, so
// everything read from the network is stale once it lands.
export function invalidateLanded(
	queryClient: QueryClient,
	project: string,
	network: string,
): Promise<unknown> {
	const [root] = getGetNetworkQueryKey(project, network);
	return Promise.all([
		queryClient.invalidateQueries({
			predicate: ({ queryKey: [key] }) =>
				key === root || (typeof key === "string" && key.startsWith(`${root}/`)),
		}),
		queryClient.invalidateQueries({
			queryKey: getListNetworksQueryKey(project),
		}),
	]);
}

export function announceLanding(
	queryClient: QueryClient,
	openRun: (id: string) => void,
	project: string,
	network: string,
	run: Run,
) {
	void invalidateLanded(queryClient, project, network);
	const action = { label: "Open run", onClick: () => openRun(run.id) };
	if (run.status === "succeeded") {
		toast.success(
			run.objective == null
				? "Run finished."
				: `Run finished · objective ${formatObjective(run.objective)}.`,
			{ action },
		);
	} else if (run.status === "failed") {
		toast.error(
			run.failure_reason == null
				? "Run failed."
				: `Run failed · ${failureWords(run.failure_reason)}.`,
			{ action },
		);
	} else {
		toast(`Run ${run.status}.`, { action });
	}
}
