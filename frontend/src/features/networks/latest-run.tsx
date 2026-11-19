import { ArrowRightIcon } from "@phosphor-icons/react";
import type { QueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import type { RunMethod } from "@tz-ps-conductor/sdk/generated/model/runMethod";
import { getListNetworksQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListRunsQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { toast } from "sonner";
import { runToastId } from "#/features/runs/cancel-run";
import { ALL_RUNS } from "#/features/runs/repeated-run";
import {
	failureWords,
	formatObjective,
	formatSolveTime,
	isInFlight,
	isPartlyConverged,
	PARTLY_CONVERGED,
} from "#/features/runs/run-format";
import { PreviewedRunPill } from "#/features/runs/run-log-preview";
import { useRunMethod, writesResults } from "#/features/runs/run-method";
import { RUN_POLL_MS } from "#/features/runs/run-status";
import { RunResultsLink } from "#/features/versions/version-components";
import { formatDate } from "#/lib/format-date";
import { StatusPill } from "#/ui/components/status";
import { isNetworkQuery, isNetworkRunsQuery } from "./network-query";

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

export const SHOWN_IN_HISTORY = 8;

export function runHistoryQueryOptions(project: string, network: string) {
	return getListRunsQueryOptions({
		project,
		network,
		limit: SHOWN_IN_HISTORY,
	});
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
	void queryClient.invalidateQueries({
		queryKey: runHistoryQueryOptions(project, network).queryKey,
	});
}

export function RunStatusUnavailablePill() {
	return <StatusPill tone="muted">Run status unavailable</StatusPill>;
}

// A run still in flight has not landed, so nothing has changed since it. Otherwise a
// draft is a change. A network holding the run's results has not changed, whatever
// saved since (a derived-values save keeps them). Without them, a finished run is
// another version's once the network has moved on.
export function changedSinceRun(
	run: Run | undefined,
	network: Pick<Network, "version_id" | "results_run_id">,
	hasDraft: boolean,
): boolean {
	if (run !== undefined && isInFlight(run)) {
		return false;
	}
	if (hasDraft) {
		return true;
	}
	if (run === undefined || network.results_run_id === run.id) {
		return false;
	}
	const ran = run.output_version_id ?? run.network?.version_id;
	return ran != null && ran !== network.version_id;
}

export function RunLink({ run }: { run: Run }) {
	const method = useRunMethod(run);
	const succeeded = run.status === "succeeded";
	const hasResults = succeeded && writesResults(method);
	const label = hasResults
		? "View results"
		: succeeded
			? "View run"
			: "View log";
	const className = "inline-flex items-center gap-1 font-medium text-link";
	const content = (
		<>
			{label}
			<ArrowRightIcon aria-hidden className="size-3.5" />
		</>
	);
	return hasResults ? (
		<RunResultsLink run={run} className={className}>
			{content}
		</RunResultsLink>
	) : (
		<Link to="/runs/$id" params={{ id: run.id }} className={className}>
			{content}
		</Link>
	);
}

export function runFacts(run: Run): string {
	const when = formatDate(
		run.finished_at ?? run.started_at ?? run.submitted_at,
	);
	return run.solve_seconds == null
		? when
		: `${when} · solved in ${formatSolveTime(run.solve_seconds)}`;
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
	if (changed) {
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
// everything read from the network is stale once it lands. A read no page shows is
// refetched too: a loader serves a cached read at once, so the network page would open,
// and the Run dialog pin, the version before the run. Never remove one instead: a page
// that unmounts while its observers fetch a read with no data fails the loader waiting
// on that fetch with a CancelledError.
export function invalidateLanded(
	queryClient: QueryClient,
	project: string,
	network: string,
): Promise<unknown> {
	return Promise.all([
		queryClient.invalidateQueries({
			predicate: ({ queryKey }) => isNetworkQuery(queryKey, project, network),
			refetchType: "all",
		}),
		queryClient.invalidateQueries({
			queryKey: getListNetworksQueryKey(project),
		}),
		queryClient.invalidateQueries({
			predicate: ({ queryKey }) =>
				isNetworkRunsQuery(queryKey, project, network) &&
				queryKey[2] !== ALL_RUNS,
			refetchType: "all",
		}),
	]);
}

export function announceLanding(
	queryClient: QueryClient,
	openRun: (id: string) => void,
	project: string,
	network: string,
	run: Run,
	method: RunMethod | undefined,
) {
	void invalidateLanded(queryClient, project, network);
	const options = {
		id: runToastId(run.id),
		action: { label: "Open run", onClick: () => openRun(run.id) },
	};
	if (run.status === "succeeded") {
		const ran = method?.has_objective === false ? method.label : "Run";
		if (isPartlyConverged(run)) {
			toast.warning(`${ran} finished · ${PARTLY_CONVERGED}.`, options);
		} else {
			toast.success(
				run.objective == null
					? `${ran} finished.`
					: `${ran} finished · objective ${formatObjective(run.objective)}.`,
				options,
			);
		}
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
