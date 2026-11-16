import {
	type QueryClient,
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, redirect } from "@tanstack/react-router";
import type { Run } from "@tz-ps-composer/sdk/generated/model/run";
import {
	getGetNetworkQueryKey,
	getNetwork,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { getGetRunSuspenseQueryOptions } from "@tz-ps-composer/sdk/generated/runs/runs";
import { useEffect, useRef } from "react";
import {
	capabilitiesQueryOptions,
	loadCapabilities,
} from "#/features/capabilities/capabilities";
import { invalidateLanded } from "#/features/networks/latest-run";
import { SaveAsNetworkButton } from "#/features/networks/save-as-network-dialog";
import { projectLabel } from "#/features/projects/reserved-project";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import {
	type VersionRef,
	versionBodyQueryOptions,
} from "#/features/versions/version-body";
import { firstHeldType } from "#/features/versions/version-components";
import { VersionName } from "#/features/versions/version-name";
import { fetchFresh } from "#/lib/fetch-fresh";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#/ui/components/tabs";
import { CancelRunButton } from "./cancel-run";
import { CopyButton } from "./copy-button";
import { PowerFlowConvergence } from "./power-flow-convergence";
import { RefreshFailed } from "./refresh-failed";
import { RunCards } from "./run-cards";
import { formatMoment, formatNetworkAsRead, isInFlight } from "./run-format";
import { RunLog } from "./run-log";
import { PreviewedRunPill } from "./run-log-preview";
import { useRunMethod } from "./run-method";
import { pollWhile } from "./run-status";
import { useRunTitle } from "./run-title";
import { formatSolveParam } from "./solve-options";
import {
	currentNetworkQueryOptions,
	isReplacedProblem,
	writtenVersion,
} from "./solved";

const NO_NETWORK: VersionRef = { project: "", network: "", version: "" };

// `results` and `type` are what a link to the removed Results tab carries, and
// `constraints`, `measures` and `derived-values` what one to the other removed tabs
// does; the route redirects each.
type RemovedTab = "results" | "constraints" | "measures" | "derived-values";

export interface RunPageSearch {
	tab?: RemovedTab;
	type?: string;
}

function isRemovedTab(tab: unknown): tab is RemovedTab {
	return (
		tab === "results" ||
		tab === "constraints" ||
		tab === "measures" ||
		tab === "derived-values"
	);
}

export function readRunPageSearch(
	search: Record<string, unknown>,
): RunPageSearch {
	return {
		...(isRemovedTab(search.tab) && { tab: search.tab }),
		...(typeof search.type === "string" && { type: search.type }),
	};
}

function runQueryOptions(id: string) {
	return getGetRunSuspenseQueryOptions(id, {
		query: {
			refetchInterval: pollWhile(isInFlight),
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
	let run: Run;
	try {
		run = await queryClient.ensureQueryData(runQueryOptions(id));
	} catch {
		return;
	}
	const solved = writtenVersion(run);
	if (search.tab === "measures" || search.tab === "derived-values") {
		throw run.network == null
			? redirect({
					to: "/runs/$id",
					params: { id },
					search: {},
					replace: true,
				})
			: redirect({
					to: "/projects/$project/networks/$name/statistics",
					params: { project: run.network.project, name: run.network.name },
					search: { run: id },
					replace: true,
				});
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
	const written = writtenVersion(run);
	if (written !== undefined && !history.is_available) {
		await readCurrentVersion(queryClient, written);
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

export function RunPage({ id }: { id: string }) {
	const runRead = useSuspenseQuery(runQueryOptions(id));
	const run = runRead.data;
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
	const method = useRunMethod(run);
	const title = useRunTitle(run);
	const written = writtenVersion(run);
	const {
		data: { network_history: history },
	} = useSuspenseQuery(capabilitiesQueryOptions());
	const watched = written !== undefined && !history.is_available;
	const current = useQuery({
		...currentNetworkQueryOptions(watched ? written : NO_NETWORK),
		enabled: watched,
	});
	const movedOn =
		current.data !== undefined && current.data.version_id !== written?.version;
	const output = useQuery({
		...versionBodyQueryOptions(watched ? written : NO_NETWORK),
		enabled: watched && !movedOn,
	});
	const replaced = watched && (movedOn || isReplacedProblem(output.error));
	const offered = replaced ? undefined : written;

	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{title}</PageHeaderTitle>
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
						<span aria-hidden>·</span>
						<span className="inline-flex items-center gap-2">
							<span className="select-all font-mono">{run.id}</span>
							<CopyButton text={run.id} failure="Could not copy the run id." />
						</span>
					</PageHeaderSubtitle>
					<PageHeaderSubtitle className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground text-sm">
						<span className="flex items-center gap-2">
							Method
							<span className="text-foreground">
								{method?.label ?? run.method}
							</span>
						</span>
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
			<RefreshFailed reads={[runRead]}>
				The status could not be refreshed. It shows the last answer.
			</RefreshFailed>
			{succeeded && (
				<RunCards
					run={run}
					method={method}
					written={written}
					history={history}
					replaced={replaced}
				/>
			)}
			{succeeded && !replaced && (
				<PowerFlowConvergence run={run} written={written} />
			)}
			<Tabs value="log" className="min-h-0 flex-1 gap-4">
				<TabsList variant="line">
					<TabsTrigger value="log">Log</TabsTrigger>
				</TabsList>
				<TabsContent value="log">
					<RunLog run={run} />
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
