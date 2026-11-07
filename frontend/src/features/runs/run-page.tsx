import {
	type QueryClient,
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import {
	capabilitiesQueryOptions,
	loadCapabilities,
} from "#/features/capabilities/capabilities";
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
import { firstHeldType } from "#/features/versions/version-components";
import { VersionName } from "#/features/versions/version-name";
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
import { RunCards } from "./run-cards";
import { RunDerivedValues } from "./run-derived-values";
import { formatMoment, formatNetworkAsRead, isInFlight } from "./run-format";
import { RunLog } from "./run-log";
import { PreviewedRunPill } from "./run-log-preview";
import { RunMeasures } from "./run-measures";
import { RUN_POLL_MS } from "./run-status";
import { formatSolveParam } from "./solve-options";
import {
	currentNetworkQueryOptions,
	isReplacedProblem,
	solvedFrom,
} from "./solved";

const RESULT_TABS = [
	{ value: "measures", label: "Measures" },
	{ value: "derived-values", label: "Derived values" },
] as const satisfies readonly { value: ResultsTab; label: string }[];

type RunTab = ResultsTab;

const NO_NETWORK: VersionRef = { project: "", network: "", version: "" };

// `results` and `type` are what a link to the removed Results tab carries, and
// `constraints` what one to the removed Constraints tab does; the route redirects both.
type RemovedTab = "results" | "constraints";

export interface RunPageSearch {
	tab?: RunTab | RemovedTab;
	type?: string;
}

function isRemovedTab(tab: unknown): tab is RemovedTab {
	return tab === "results" || tab === "constraints";
}

export function readRunPageSearch(
	search: Record<string, unknown>,
): RunPageSearch {
	return {
		...((isRemovedTab(search.tab) ||
			RESULTS_TABS.some((tab) => tab === search.tab)) && {
			tab: search.tab as RunTab | RemovedTab,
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

export async function redirectRemovedTab(
	queryClient: QueryClient,
	id: string,
	search: RunPageSearch,
): Promise<void> {
	if (!isRemovedTab(search.tab)) {
		return;
	}
	let solved: VersionRef | undefined;
	try {
		solved = solvedFrom(await queryClient.ensureQueryData(runQueryOptions(id)));
	} catch {
		return;
	}
	if (search.tab === "constraints") {
		return redirectConstraintsTab(queryClient, id, solved);
	}
	const type =
		solved === undefined
			? undefined
			: (search.type ??
				(await firstHeldType(queryClient, solved).catch(() => undefined)));
	if (solved === undefined || type === undefined) {
		throw redirect({
			to: "/runs/$id",
			params: { id },
			search: {},
			replace: true,
		});
	}
	throw redirect({
		to: "/projects/$project/networks/$name/components/$type",
		params: { project: solved.project, name: solved.network, type },
		search: { version: solved.version },
		replace: true,
	});
}

// The same targets as the Output version card's Constraints link.
async function redirectConstraintsTab(
	queryClient: QueryClient,
	id: string,
	solved: VersionRef | undefined,
): Promise<void> {
	if (solved === undefined) {
		throw redirect({
			to: "/runs/$id",
			params: { id },
			search: {},
			replace: true,
		});
	}
	const { network_history: history } = await loadCapabilities(queryClient);
	if (!history.is_available) {
		throw redirect({
			to: "/projects/$project/networks/$name",
			params: { project: solved.project, name: solved.network },
			replace: true,
		});
	}
	throw redirect({
		to: "/projects/$project/networks/$name/versions/$version",
		params: {
			project: solved.project,
			name: solved.network,
			version: solved.version,
		},
		replace: true,
	});
}

export async function loadRunPage(
	queryClient: QueryClient,
	id: string,
): Promise<void> {
	let run: Run;
	try {
		run = await queryClient.ensureQueryData(runQueryOptions(id));
	} catch (error) {
		throw notFoundFrom(error, { run: id });
	}
	const { network_history: history } = await loadCapabilities(queryClient);
	const solved = solvedFrom(run);
	if (solved !== undefined && !history.is_available) {
		await readCurrentVersion(queryClient, solved);
	}
}

// A failed read is left for the page, which reports it.
async function readCurrentVersion(
	queryClient: QueryClient,
	solved: VersionRef,
): Promise<void> {
	await fetchFresh(
		queryClient,
		getGetNetworkQueryKey(solved.project, solved.network),
		() => getNetwork(solved.project, solved.network),
	).catch(() => undefined);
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
	const tab: RunTab =
		succeeded && search.tab !== undefined && !isRemovedTab(search.tab)
			? search.tab
			: "log";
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
						</PageHeaderActions>
					)
				)}
			</PageHeader>
			{succeeded && (
				<RunCards
					run={run}
					solved={solved}
					history={history}
					replaced={replaced}
				/>
			)}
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
				<TabsContent value="measures">
					{succeeded && <RunMeasures id={run.id} solved={offered} />}
				</TabsContent>
				<TabsContent value="derived-values">
					{succeeded && <RunDerivedValues run={run} />}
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
