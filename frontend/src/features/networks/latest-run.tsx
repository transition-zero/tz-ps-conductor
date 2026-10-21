import type { QueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { runToastId } from "#/features/runs/cancel-run";
import {
	failureWords,
	formatObjective,
	isInFlight,
} from "#/features/runs/run-format";
import { PreviewedRunPill } from "#/features/runs/run-log-preview";
import { RUN_POLL_MS } from "#/features/runs/run-status";
import type { Run } from "#/sdk/generated/model/run";
import { getListNetworksQueryKey } from "#/sdk/generated/networks/networks";
import { getListRunsQueryOptions } from "#/sdk/generated/runs/runs";
import { StatusPill } from "#/ui/components/status";
import { isNetworkQuery } from "./network-query";

export function latestRunQueryOptions(project: string, network: string) {
	return {
		...getListRunsQueryOptions({ project, network, limit: 1 }),
		refetchInterval: ({
			state,
		}: {
			state: { data?: { items: readonly Run[] } };
		}) => (isInFlight(state.data?.items[0]) ? RUN_POLL_MS : false),
	};
}

export function recordStartedRun(
	queryClient: QueryClient,
	project: string,
	network: string,
	run: Run,
) {
	queryClient.setQueryData(
		latestRunQueryOptions(project, network).queryKey,
		(page) => ({
			items: [run],
			total: (page?.total ?? 0) + 1,
			limit: page?.limit ?? 1,
			offset: 0,
		}),
	);
}

export function RunStatusUnavailablePill() {
	return <StatusPill tone="muted">Run status unavailable</StatusPill>;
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
	if (run === undefined) {
		return <StatusPill tone="muted">Not run yet</StatusPill>;
	}
	const link = <Link to="/runs/$id" params={{ id: run.id }} />;
	if (changed && !isInFlight(run)) {
		return (
			<StatusPill tone="muted" className="hover:bg-muted" render={link}>
				Changed since the last run
			</StatusPill>
		);
	}
	return (
		<PreviewedRunPill run={run} className="hover:bg-muted" render={link} />
	);
}

// A finished run becomes the network's current version, whatever its outcome, so
// everything read from the network is stale once it lands.
export function invalidateLanded(
	queryClient: QueryClient,
	project: string,
	network: string,
): Promise<unknown> {
	return Promise.all([
		queryClient.invalidateQueries({
			predicate: ({ queryKey }) => isNetworkQuery(queryKey, project, network),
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
	const options = {
		id: runToastId(run.id),
		action: { label: "Open run", onClick: () => openRun(run.id) },
	};
	if (run.status === "succeeded") {
		toast.success(
			run.objective == null
				? "Run finished."
				: `Run finished · objective ${formatObjective(run.objective)}.`,
			options,
		);
	} else if (run.status === "failed") {
		toast.error(
			run.failure_reason == null
				? "Run failed."
				: `Run failed · ${failureWords(run.failure_reason)}.`,
			options,
		);
	} else {
		toast(`Run ${run.status}.`, options);
	}
}
