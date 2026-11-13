import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Run } from "@tz-ps-composer/sdk/generated/model/run";
import type { RunStatus } from "@tz-ps-composer/sdk/generated/model/runStatus";
import { getListProjectsQueryKey } from "@tz-ps-composer/sdk/generated/projects/projects";
import { getListRunsQueryOptions } from "@tz-ps-composer/sdk/generated/runs/runs";
import { useEffect, useRef } from "react";
import { isClientError } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";
import { useRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/ui/skeleton";
import {
	HomeSection,
	HomeSectionContent,
	HomeSectionError,
	HomeSectionHeader,
	HomeSectionTitle,
} from "./home-section";

const RUN_POLL_MS = 5_000;

const inFlight = (run: Run) =>
	run.status === "queued" || run.status === "running";

export const recentRunsQueryOptions = () =>
	getListRunsQueryOptions(
		{ limit: 4 },
		{
			query: {
				retryOnMount: false,
				refetchInterval: ({ state }) =>
					state.data?.items.some(inFlight) && !isClientError(state.error)
						? RUN_POLL_MS
						: false,
			},
		},
	);

const DOT: Record<RunStatus, string> = {
	queued: "bg-foreground-faint motion-safe:animate-pulse",
	running: "bg-info motion-safe:animate-pulse",
	succeeded: "bg-success",
	failed: "bg-destructive",
	cancelled: "bg-foreground-faint",
};

const PLACEHOLDERS = Array.from({ length: 4 }, (_, i) => `run-${i}`);

export function RecentRuns() {
	const { t } = useLingui();
	const { data, error } = useQuery(recentRunsQueryOptions());
	useInvalidateOnSettle(data?.items);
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

function useInvalidateOnSettle(runs: Run[] | undefined) {
	const queryClient = useQueryClient();
	const inFlightIds = useRef(new Set<string>());
	useEffect(() => {
		if (!runs) return;
		const now = new Set(runs.filter(inFlight).map((run) => run.id));
		const landed = [...inFlightIds.current].some((id) => !now.has(id));
		inFlightIds.current = now;
		if (landed) void invalidatePath(queryClient, getListProjectsQueryKey()[0]);
	}, [runs, queryClient]);
}

function RunCard({ run }: { run: Run }) {
	const { t } = useLingui();
	const relative = useRelativeTime();
	const words: Record<RunStatus, string> = {
		queued: t`Queued`,
		running: t`Running`,
		succeeded: t`Succeeded`,
		failed: t`Failed`,
		cancelled: t`Cancelled`,
	};
	const body = (
		<>
			<span className="truncate text-sm font-medium">
				{run.network?.name ?? t`Workflow run`}
			</span>
			<span className="flex items-center justify-between gap-3 text-xs">
				<span className="flex min-w-0 items-center gap-1.5 text-foreground-secondary">
					<span
						aria-hidden
						className={cn("size-2 shrink-0 rounded-full", DOT[run.status])}
					/>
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
