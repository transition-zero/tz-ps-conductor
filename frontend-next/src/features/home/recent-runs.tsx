import { useLingui } from "@lingui/react/macro";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Run, RunPage } from "@tz-ps-composer/sdk/generated/model";
import {
	getListRunsQueryKey,
	listRuns,
} from "@tz-ps-composer/sdk/generated/runs/runs";
import {
	HomeSection,
	HomeSectionContent,
	HomeSectionError,
	HomeSectionHeader,
	HomeSectionTitle,
} from "@/features/home/home-section";
import { isInFlight } from "@/features/runs/is-in-flight";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";
import { isClientError } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";
import { useRelativeTime } from "@/lib/relative-time";
import { Skeleton } from "@/ui/skeleton";

const RUN_POLL_MS = 5_000;

export const recentRunsQueryOptions = () => {
	const params = { limit: 4 };
	return queryOptions({
		queryKey: getListRunsQueryKey(params),
		queryFn: async ({ client, queryKey, signal }) => {
			const was = new Set(
				client
					.getQueryData<RunPage>(queryKey)
					?.items.filter(isInFlight)
					.map((run) => run.id),
			);
			const page = await listRuns(params, { signal });
			if (page.items.some((run) => was.has(run.id) && !isInFlight(run))) {
				void invalidatePath(client, "/projects");
			}
			return page;
		},
		refetchInterval: ({ state }) =>
			state.data?.items.some(isInFlight) && !isClientError(state.error)
				? RUN_POLL_MS
				: false,
	});
};

const PLACEHOLDERS = Array.from({ length: 4 }, (_, i) => `run-${i}`);

export function RecentRuns() {
	const { t } = useLingui();
	const { data, error } = useQuery(recentRunsQueryOptions());
	if (data?.items.length === 0) return null;
	return (
		<HomeSection>
			<HomeSectionHeader>
				<HomeSectionTitle>{t`Recent runs`}</HomeSectionTitle>
			</HomeSectionHeader>
			{error && !data ? (
				<HomeSectionError error={error} />
			) : (
				<HomeSectionContent className="grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
					{data
						? data.items.map((run) => <RunCard key={run.id} run={run} />)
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
					<RunStatusDot status={run.status} />
					<span className="truncate">{words[run.status]}</span>
				</span>
				<span className="shrink-0 text-foreground-faint">
					{relative(run.started_at ?? run.submitted_at)}
				</span>
			</span>
		</>
	);

	if (!run.network)
		return (
			<div className="flex min-h-24 flex-col justify-between gap-3 rounded-xl border bg-card p-4 text-start">
				{body}
			</div>
		);
	return (
		<Link
			to="/projects/$project/networks/$name"
			params={{ project: run.network.project, name: run.network.name }}
			className="flex min-h-24 flex-col justify-between gap-3 rounded-xl border bg-card p-4 text-start transition-colors hover:border-border-strong hover:bg-accent"
		>
			{body}
		</Link>
	);
}
