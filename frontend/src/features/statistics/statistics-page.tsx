import {
	type QueryClient,
	useQuery,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { Run } from "@tz-ps-composer/sdk/generated/model/run";
import {
	getGetNetworkQueryKey,
	getGetNetworkSuspenseQueryOptions,
	getNetwork,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import {
	getListRunsQueryKey,
	listRuns,
} from "@tz-ps-composer/sdk/generated/runs/runs";
import { useEffect } from "react";
import { loadCapabilities } from "#/features/capabilities/capabilities";
import { track } from "#/features/product-tips/track";
import { projectLabel } from "#/features/projects/reserved-project";
import { formatMoment } from "#/features/runs/run-format";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { fetchFresh } from "#/lib/fetch-fresh";
import { shortId } from "#/lib/short-id";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
	PageSection,
} from "#/ui/components/page-header";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import { BuiltInStatistics } from "./built-in-statistics";
import { CustomStatistics } from "./custom-statistics";

const LISTED_RUNS = 50;
const MAX_RUN_PAGES = 20;

// The runs API has no status filter, so page until enough runs have succeeded.
async function listSucceededRuns(project: string, network: string) {
	const succeeded: Run[] = [];
	for (let page = 0; page < MAX_RUN_PAGES; page++) {
		const { items, total } = await listRuns({
			project,
			network,
			limit: LISTED_RUNS,
			offset: page * LISTED_RUNS,
		});
		succeeded.push(...items.filter(({ status }) => status === "succeeded"));
		if (succeeded.length >= LISTED_RUNS || (page + 1) * LISTED_RUNS >= total) {
			break;
		}
	}
	return succeeded.slice(0, LISTED_RUNS);
}

export interface StatisticsSearch {
	run?: string;
}

export function readStatisticsSearch(
	search: Record<string, unknown>,
): StatisticsSearch {
	return typeof search.run === "string" && search.run !== ""
		? { run: search.run }
		: {};
}

export async function loadStatisticsPage(
	queryClient: QueryClient,
	project: string,
	name: string,
): Promise<void> {
	try {
		await Promise.all([
			fetchFresh(queryClient, getGetNetworkQueryKey(project, name), () =>
				getNetwork(project, name),
			),
			loadCapabilities(queryClient),
		]);
	} catch (error) {
		throw notFoundFrom(error, { project, network: name });
	}
}

function runLabel(run: Pick<Run, "id" | "finished_at" | "submitted_at">) {
	return `Run ${shortId(run.id)} · ${formatMoment(run.finished_at ?? run.submitted_at)}`;
}

export function StatisticsPage({
	project,
	name,
	search,
}: {
	project: string;
	name: string;
	search: StatisticsSearch;
}) {
	const { data: network } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, name),
	);
	const navigate = useNavigate();
	useEffect(() => track("statistics_opened"), []);
	const runs = useQuery({
		queryKey: [...getListRunsQueryKey({ project, network: name }), "succeeded"],
		queryFn: () => listSucceededRuns(project, name),
	});
	const chosen = search.run ?? network.results_run_id ?? undefined;
	const items = (runs.data ?? []).map((run) => ({
		value: run.id,
		label: runLabel(run),
	}));
	if (chosen !== undefined && !items.some(({ value }) => value === chosen)) {
		items.push({ value: chosen, label: `Run ${shortId(chosen)}` });
	}

	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>Statistics</PageHeaderTitle>
					<PageHeaderSubtitle>
						<Link
							to="/projects/$project/networks/$name"
							params={{ project, name }}
							className="text-link"
						>
							{projectLabel(project)} / {name}
						</Link>
					</PageHeaderSubtitle>
				</PageHeaderHeading>
				{items.length > 0 && (
					<PageHeaderActions>
						<Select
							value={chosen ?? null}
							items={items}
							onValueChange={(run) =>
								run !== null &&
								void navigate({
									to: "/projects/$project/networks/$name/statistics",
									params: { project, name },
									search: { run },
								})
							}
						>
							<SelectTrigger aria-label="Run" className="min-w-64">
								<SelectValue placeholder="Choose a run" />
							</SelectTrigger>
							<SelectContent>
								{items.map(({ value, label }) => (
									<SelectItem key={value} value={value}>
										{label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</PageHeaderActions>
				)}
			</PageHeader>
			<CustomStatistics network={network} runId={chosen} />
			<PageSection title="Built-in statistics">
				{chosen === undefined ? (
					<p className="text-muted-foreground text-sm">Network not solved.</p>
				) : (
					<BuiltInStatistics id={chosen} framework={network.framework} />
				)}
			</PageSection>
		</PageBody>
	);
}
