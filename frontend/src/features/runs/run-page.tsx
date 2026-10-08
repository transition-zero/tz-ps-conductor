import {
	type QueryClient,
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, notFound, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { readProblem } from "#/features/forms/problem";
import { invalidateLanded, RunPill } from "#/features/networks/latest-run";
import { projectLabel } from "#/features/projects/reserved-project";
import type { MissingRecord } from "#/features/shell/shell-not-found";
import { shortId } from "#/lib/short-id";
import type { Run } from "#/sdk/generated/model/run";
import type { RunNetwork } from "#/sdk/generated/model/runNetwork";
import { getListNetworkVersionsQueryOptions } from "#/sdk/generated/networks/networks";
import { getGetRunSuspenseQueryOptions } from "#/sdk/generated/runs/runs";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#/ui/components/tabs";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "#/ui/components/tooltip";
import { formatMoment, isInFlight } from "./run-format";
import { RunLog } from "./run-log";
import {
	DownloadResults,
	prefetchRunResults,
	RunResults,
	solvedFrom,
} from "./run-results";

type RunTab = "log" | "results";

// With no tab, the page opens on the tab the run's status suggests.
export interface RunPageSearch {
	tab?: RunTab;
	type?: string;
}

export function readRunPageSearch(
	search: Record<string, unknown>,
): RunPageSearch {
	return {
		...((search.tab === "log" || search.tab === "results") && {
			tab: search.tab,
		}),
		...(typeof search.type === "string" && { type: search.type }),
	};
}

const POLL_MS = 5_000;

function runQueryOptions(id: string) {
	return getGetRunSuspenseQueryOptions(id, {
		query: {
			refetchInterval: ({ state }) =>
				isInFlight(state.data) ? POLL_MS : false,
		},
	});
}

export async function loadRunPage(
	queryClient: QueryClient,
	id: string,
	search: RunPageSearch,
): Promise<void> {
	let run: Run;
	try {
		run = await queryClient.ensureQueryData(runQueryOptions(id));
	} catch (error) {
		if (readProblem(error)?.status === 404) {
			throw notFound({
				data: { kind: "run", name: id } satisfies MissingRecord,
			});
		}
		throw error;
	}
	const solved = solvedFrom(run);
	if (solved !== undefined && search.tab !== "log") {
		// A read that fails here is left for the results pane, which reports it.
		await prefetchRunResults(queryClient, solved, search.type).catch(
			() => undefined,
		);
	}
}

function SolvedVersion({ network }: { network: RunNetwork }) {
	const versions = useQuery({
		...getListNetworkVersionsQueryOptions(network.project, network.name),
		enabled: network.version_id != null,
	});
	if (network.version_id == null) {
		return null;
	}
	if (versions.isPending) {
		return <Skeleton className="h-4 w-32" />;
	}
	const version = versions.data?.items.find(
		(item) => item.version_id === network.version_id,
	);
	if (version === undefined) {
		return <span className="font-mono">{network.version_id}</span>;
	}
	return (
		<span>
			<span>v{version.version_number}</span>{" "}
			<span className="text-foreground">{version.title}</span>
		</span>
	);
}

export function RunPage({ id, search }: { id: string; search: RunPageSearch }) {
	const { data: run } = useSuspenseQuery(runQueryOptions(id));
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const seen = useRef<Run>(run);
	useEffect(() => {
		const before = seen.current;
		seen.current = run;
		if (run.network != null && isInFlight(before) && !isInFlight(run)) {
			void invalidateLanded(queryClient, run.network.project, run.network.name);
		}
	}, [run, queryClient]);

	const succeeded = run.status === "succeeded";
	const tab: RunTab = succeeded ? (search.tab ?? "results") : "log";
	const solved = solvedFrom(run);

	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>
						Run{" "}
						<span className="select-all font-mono" title={run.id}>
							{shortId(run.id)}
						</span>
					</PageHeaderTitle>
					<PageHeaderSubtitle className="flex flex-wrap items-center gap-2">
						<RunPill run={run} />
						{run.network != null && (
							<>
								<span aria-hidden>·</span>
								<Link
									to="/projects/$project/networks/$name"
									params={{
										project: run.network.project,
										name: run.network.name,
									}}
									className="text-primary hover:underline dark:text-foreground"
								>
									{projectLabel(run.network.project)} / {run.network.name}
								</Link>
								<SolvedVersion network={run.network} />
							</>
						)}
						<span aria-hidden>·</span>
						<span>submitted {formatMoment(run.submitted_at)}</span>
					</PageHeaderSubtitle>
				</PageHeaderHeading>
				{solved !== undefined && (
					<PageHeaderActions>
						<DownloadResults run={run} solved={solved} />
					</PageHeaderActions>
				)}
			</PageHeader>
			<Tabs
				value={tab}
				onValueChange={(value: RunTab) =>
					void navigate({
						to: "/runs/$id",
						params: { id },
						search: (previous) => ({ ...previous, tab: value }),
					})
				}
				className="min-h-0 flex-1 gap-4"
			>
				<TabsList variant="line">
					<TabsTrigger value="log">Log</TabsTrigger>
					{succeeded ? (
						<TabsTrigger value="results">Results</TabsTrigger>
					) : (
						<Tooltip>
							<TooltipTrigger render={<span />}>
								<TabsTrigger value="results" disabled>
									Results
								</TabsTrigger>
							</TooltipTrigger>
							<TooltipContent>
								Results are ready once the run succeeds.
							</TooltipContent>
						</Tooltip>
					)}
				</TabsList>
				<TabsContent value="log">
					<RunLog run={run} />
				</TabsContent>
				<TabsContent value="results" className="flex min-h-0 flex-col gap-4">
					{succeeded && (
						<RunResults run={run} solved={solved} type={search.type} />
					)}
				</TabsContent>
			</Tabs>
		</PageBody>
	);
}
