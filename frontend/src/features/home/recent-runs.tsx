import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Run, RunPage } from "@tz-ps-conductor/sdk/generated/model";
import {
	getListRunsQueryOptions,
	listRuns,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";
import {
	hasSettled,
	isInFlight,
	isPartlyConverged,
	isWithoutItsNetwork,
	refreshAfterRun,
} from "@/features/runs/utils";
import { isClientError } from "@/lib/errors";
import { useRelativeTime } from "@/lib/relative-time";
import { Skeleton } from "@/ui/skeleton";
import { READ_RUNS, SHOWN_RUNS } from "./constants";
import {
	HomeSection,
	HomeSectionContent,
	HomeSectionError,
	HomeSectionHeader,
	HomeSectionTitle,
} from "./home-section";

const listShownRuns = (items: Run[] = []) =>
	items.filter((run) => !isWithoutItsNetwork(run)).slice(0, SHOWN_RUNS);

export const recentRunsQueryOptions = () =>
	getListRunsQueryOptions(
		{ limit: READ_RUNS },
		{
			query: {
				queryFn: async ({ client, queryKey, signal }) => {
					const was = client.getQueryData<RunPage>(queryKey)?.items;
					const page = await listRuns({ limit: READ_RUNS }, { signal });
					if (hasSettled(was, page.items)) {
						void refreshAfterRun(client);
					}
					return page;
				},
				retryOnMount: false,
				// Only the runs drawn below, so an unseen queued run does not poll.
				refetchInterval: ({ state }) =>
					listShownRuns(state.data?.items).some(isInFlight) &&
					!isClientError(state.error)
						? RUN_POLL_MS
						: false,
			},
		},
	);

const PLACEHOLDERS = Array.from({ length: SHOWN_RUNS }, (_, i) => `run-${i}`);

export function RecentRuns() {
	const { t } = useLingui();
	const { data, error, refetch } = useQuery(recentRunsQueryOptions());
	const shown = data && listShownRuns(data.items);
	if (shown?.length === 0) return null;
	return (
		<HomeSection>
			<HomeSectionHeader>
				<HomeSectionTitle>{t`Recent runs`}</HomeSectionTitle>
			</HomeSectionHeader>
			{error && !data ? (
				<HomeSectionError error={error} onRetry={() => void refetch()} />
			) : (
				<HomeSectionContent className="grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
					{shown
						? shown.map((run) => <RunCard key={run.id} run={run} />)
						: PLACEHOLDERS.map((key) => (
								<Skeleton key={key} className="min-h-24 rounded-xl" />
							))}
				</HomeSectionContent>
			)}
		</HomeSection>
	);
}

function RunCard({ run }: { run: Run }) {
	const { t } = useLingui();
	const relative = useRelativeTime();
	const words = useRunStatusLabels();
	const body = (
		<>
			<span className="truncate text-sm font-medium">
				{run.network?.name ?? t`Workflow run`}
			</span>
			<span className="flex items-center justify-between gap-3 text-xs">
				<span className="flex min-w-0 items-center gap-1.5 text-foreground-secondary">
					<RunStatusDot status={run.status} partly={isPartlyConverged(run)} />
					<span className="truncate">
						{isPartlyConverged(run)
							? t`Succeeded · partly converged`
							: words[run.status]}
					</span>
				</span>
				<span className="shrink-0 text-foreground-faint">
					{relative(run.started_at ?? run.submitted_at)}
				</span>
			</span>
		</>
	);

	// A network the server no longer holds has no solve page, so its run links nowhere, as
	// a handover run does not. Only a run still solving reaches here with one.
	if (!run.network || run.is_network_absent)
		return (
			<div className="flex min-h-24 flex-col justify-between gap-3 rounded-xl border border-transparent bg-card p-4 text-start">
				{body}
			</div>
		);
	return (
		<Link
			to="/projects/$project/networks/$name/solve"
			params={{ project: run.network.project, name: run.network.name }}
			search={{ run: run.id }}
			className="flex min-h-24 flex-col justify-between gap-3 rounded-xl border border-transparent bg-card p-4 text-start transition-colors hover:bg-accent"
		>
			{body}
		</Link>
	);
}
