import {
	type QueryClient,
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import {
	capabilitiesQueryOptions,
	loadCapabilities,
} from "#/features/capabilities/capabilities";
import { HistoryNote } from "#/features/capabilities/history-note";
import { invalidateLanded } from "#/features/networks/latest-run";
import { SaveAsNetworkButton } from "#/features/networks/save-as-network-dialog";
import { RESULTS_TABS, type ResultsTab } from "#/features/product-tips/events";
import { track } from "#/features/product-tips/track";
import { projectLabel } from "#/features/projects/reserved-project";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import {
	type VersionRef,
	versionBodyQueryOptions,
} from "#/features/versions/version-body";
import { VersionName } from "#/features/versions/version-name";
import { prefetchVersionGrid } from "#/features/versions/version-type-rail";
import { fetchFresh } from "#/lib/fetch-fresh";
import { shortId } from "#/lib/short-id";
import type { Run } from "#/sdk/generated/model/run";
import {
	getGetNetworkQueryKey,
	getNetwork,
} from "#/sdk/generated/networks/networks";
import { getGetRunSuspenseQueryOptions } from "#/sdk/generated/runs/runs";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#/ui/components/tabs";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "#/ui/components/tooltip";
import { CancelRunButton } from "./cancel-run";
import { DownloadResults } from "./download-results";
import { RunConstraints } from "./run-constraints";
import { RunDerivedValues } from "./run-derived-values";
import { formatMoment, formatNetworkAsRead, isInFlight } from "./run-format";
import { RunLog } from "./run-log";
import { PreviewedRunPill } from "./run-log-preview";
import { RunMeasures } from "./run-measures";
import { RunResults } from "./run-results";
import { RUN_POLL_MS } from "./run-status";
import { formatSolveParam } from "./solve-options";
import {
	currentNetworkQueryOptions,
	isReplacedProblem,
	REPLACED_NOTE,
	solvedFrom,
} from "./solved";

const RESULT_TABS = [
	{ value: "results", label: "Results" },
	{ value: "measures", label: "Measures" },
	{ value: "derived-values", label: "Derived values" },
	{ value: "constraints", label: "Constraints" },
] as const satisfies readonly { value: ResultsTab; label: string }[];

type RunTab = ResultsTab;

const NO_NETWORK: VersionRef = { project: "", network: "", version: "" };

// With no tab, the page opens on the tab the run's status suggests.
export interface RunPageSearch {
	tab?: RunTab;
	type?: string;
}

export function readRunPageSearch(
	search: Record<string, unknown>,
): RunPageSearch {
	return {
		...(RESULTS_TABS.some((tab) => tab === search.tab) && {
			tab: search.tab as RunTab,
		}),
		...(typeof search.type === "string" && { type: search.type }),
	};
}

function runQueryOptions(id: string) {
	return getGetRunSuspenseQueryOptions(id, {
		query: {
			refetchInterval: ({ state }) =>
				isInFlight(state.data) ? RUN_POLL_MS : false,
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
		throw notFoundFrom(error, { run: id });
	}
	const { network_history: history } = await loadCapabilities(queryClient);
	const solved = solvedFrom(run);
	if (
		solved !== undefined &&
		!history.is_available &&
		(await isReplacedOnLoad(queryClient, solved))
	) {
		return;
	}
	if (solved !== undefined && (search.tab ?? "results") === "results") {
		// A read that fails here is left for the results pane, which reports it.
		await prefetchVersionGrid(queryClient, solved, search.type).catch(
			() => undefined,
		);
	}
}

async function isReplacedOnLoad(
	queryClient: QueryClient,
	solved: VersionRef,
): Promise<boolean> {
	try {
		const current = await fetchFresh(
			queryClient,
			getGetNetworkQueryKey(solved.project, solved.network),
			() => getNetwork(solved.project, solved.network),
		);
		return current.version_id !== solved.version;
	} catch {
		return false;
	}
}

export function RunPage({ id, search }: { id: string; search: RunPageSearch }) {
	const { data: run } = useSuspenseQuery(runQueryOptions(id));
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const seen = useRef<Run>(run);
	useEffect(() => {
		const before = seen.current;
		seen.current = run;
		const ended =
			before.id === run.id && isInFlight(before) && !isInFlight(run);
		if (run.network != null && ended) {
			void invalidateLanded(queryClient, run.network.project, run.network.name);
		}
	}, [run, queryClient]);

	const succeeded = run.status === "succeeded";
	const tab: RunTab = succeeded ? (search.tab ?? "results") : "log";
	const solved = solvedFrom(run);
	const {
		data: { network_history: history },
	} = useSuspenseQuery(capabilitiesQueryOptions());
	const watched = solved !== undefined && !history.is_available;
	const current = useQuery({
		...currentNetworkQueryOptions(solved ?? NO_NETWORK),
		enabled: watched,
	});
	const movedOn =
		current.data !== undefined && current.data.version_id !== solved?.version;
	const output = useQuery({
		...versionBodyQueryOptions(solved ?? NO_NETWORK),
		enabled: watched && !movedOn,
	});
	const replaced = watched && (movedOn || isReplacedProblem(output.error));
	const offered = replaced ? undefined : solved;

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
						<PreviewedRunPill run={run} />
						{run.network != null && (
							<>
								<span aria-hidden>·</span>
								<Link
									to="/projects/$project/networks/$name"
									params={{
										project: run.network.project,
										name: run.network.name,
									}}
									className="text-link"
								>
									{projectLabel(run.network.project)} / {run.network.name}
								</Link>
								{history.is_available ? (
									<VersionName network={run.network} link="version" />
								) : (
									<span>{formatNetworkAsRead(run)}</span>
								)}
							</>
						)}
						<span aria-hidden>·</span>
						<span>submitted {formatMoment(run.submitted_at)}</span>
					</PageHeaderSubtitle>
					<PageHeaderSubtitle>
						<SolveParams params={run.solve_params} />
					</PageHeaderSubtitle>
				</PageHeaderHeading>
				{isInFlight(run) ? (
					<PageHeaderActions>
						<CancelRunButton run={run} />
					</PageHeaderActions>
				) : (
					offered !== undefined && (
						<PageHeaderActions>
							<SaveAsNetworkButton
								project={offered.project}
								name={offered.network}
								versionId={offered.version}
							>
								Save as new network…
							</SaveAsNetworkButton>
							<DownloadResults run={run} solved={offered} history={history} />
						</PageHeaderActions>
					)
				)}
			</PageHeader>
			<Tabs
				value={tab}
				onValueChange={(value: RunTab) => {
					track("results_tab_opened", { tab: value });
					void navigate({
						to: "/runs/$id",
						params: { id },
						search: (previous) => ({ ...previous, tab: value }),
					});
				}}
				className="min-h-0 flex-1 gap-4"
			>
				<TabsList variant="line">
					<TabsTrigger value="log">Log</TabsTrigger>
					{RESULT_TABS.map(({ value, label }) =>
						succeeded ? (
							<TabsTrigger key={value} value={value}>
								{label}
							</TabsTrigger>
						) : (
							<Tooltip key={value}>
								<TooltipTrigger render={<span />}>
									<TabsTrigger value={value} disabled>
										{label}
									</TabsTrigger>
								</TooltipTrigger>
								<TooltipContent>
									Results are ready once the run succeeds.
								</TooltipContent>
							</Tooltip>
						),
					)}
				</TabsList>
				<TabsContent value="log">
					<RunLog run={run} />
				</TabsContent>
				<TabsContent value="results" className="flex min-h-0 flex-col gap-4">
					{succeeded && (
						<RunResults
							run={run}
							solved={solved}
							type={search.type}
							history={history}
							replaced={replaced}
						/>
					)}
				</TabsContent>
				<TabsContent value="measures">
					{succeeded && <RunMeasures id={run.id} solved={offered} />}
				</TabsContent>
				<TabsContent value="derived-values">
					{succeeded && <RunDerivedValues run={run} />}
				</TabsContent>
				<TabsContent value="constraints">
					{succeeded &&
						(replaced ? (
							<HistoryNote history={history}>{REPLACED_NOTE}</HistoryNote>
						) : (
							solved !== undefined && (
								<RunConstraints runId={run.id} solved={solved} />
							)
						))}
				</TabsContent>
			</Tabs>
		</PageBody>
	);
}

function SolveParams({ params }: { params: Run["solve_params"] }) {
	const chosen = Object.entries(params);
	return (
		<div className="flex flex-wrap items-center gap-2 text-muted-foreground text-sm">
			<span>Solve options</span>
			{chosen.length === 0 ? (
				<span className="text-foreground">Defaults</span>
			) : (
				<ul aria-label="Solve options" className="flex flex-wrap gap-1.5">
					{chosen.map(([name, value]) => (
						<li
							key={name}
							className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-foreground text-xs"
						>
							{name} {formatSolveParam(value)}
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
