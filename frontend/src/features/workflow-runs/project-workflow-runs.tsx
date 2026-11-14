import { TreeStructureIcon } from "@phosphor-icons/react";
import {
	keepPreviousData,
	type QueryClient,
	type UseQueryResult,
	useQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { WorkflowRun } from "@tz-ps-composer/sdk/generated/model/workflowRun";
import type { WorkflowRunPage } from "@tz-ps-composer/sdk/generated/model/workflowRunPage";
import { getListWorkflowRunsQueryOptions } from "@tz-ps-composer/sdk/generated/workflow-runs/workflow-runs";
import { useState } from "react";
import {
	capabilitiesQueryOptions,
	keepsRunHistory,
} from "#/features/capabilities/capabilities";
import { formatMoment, formatSolveTime } from "#/features/runs/run-format";
import { formatCount } from "#/lib/format-number";
import { PageSection } from "#/ui/components/page-header";
import { Pager } from "#/ui/components/pager";
import { Skeleton } from "#/ui/components/skeleton";
import { KeptUntil } from "./kept-until";
import {
	secondsTaken,
	WorkflowRunPill,
	workflowRunName,
} from "./workflow-run-status";

const PAGE_SIZE = 10;

function workflowRunsQueryOptions(project: string, page: number) {
	return getListWorkflowRunsQueryOptions(
		project,
		{ limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE },
		{ query: { placeholderData: keepPreviousData } },
	);
}

export function prefetchProjectWorkflowRuns(
	queryClient: QueryClient,
	project: string,
): void {
	void queryClient.prefetchQuery(workflowRunsQueryOptions(project, 1));
}

export function ProjectWorkflowRuns({ project }: { project: string }) {
	const [page, setPage] = useState(1);
	const runs = useQuery(workflowRunsQueryOptions(project, page));
	return (
		<PageSection title="Workflow runs" className="shrink-0">
			<RunList runs={runs} />
			{hasPages(page, runs.data) && (
				<RunPager page={page} runs={runs.data} onPage={setPage} />
			)}
			<PlanNote />
		</PageSection>
	);
}

function PlanNote() {
	const capabilities = useQuery(capabilitiesQueryOptions()).data;
	if (keepsRunHistory(capabilities)) {
		return null;
	}
	return <Remark>{capabilities?.run_history.detail ?? ""}</Remark>;
}

function hasPages(page: number, runs: WorkflowRunPage | undefined): boolean {
	return page > 1 || (runs !== undefined && runs.total > PAGE_SIZE);
}

function RunList({ runs }: { runs: UseQueryResult<WorkflowRunPage> }) {
	if (runs.data === undefined) {
		return runs.isError ? (
			<Remark>The workflow runs could not be read.</Remark>
		) : (
			<Skeleton className="h-24 w-full" />
		);
	}
	if (runs.data.items.length === 0) {
		return <Remark>No workflow runs yet.</Remark>;
	}
	return (
		<ul className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-3 rounded-md border bg-background text-sm">
			{runs.data.items.map((run) => (
				<RunRow key={run.id} run={run} />
			))}
		</ul>
	);
}

function Remark({ children }: { children: string }) {
	return <p className="text-muted-foreground text-sm">{children}</p>;
}

function RunRow({ run }: { run: WorkflowRun }) {
	return (
		<li className="col-span-full grid grid-cols-subgrid items-center justify-items-start border-b px-3 py-2 last:border-b-0">
			<TreeStructureIcon
				role="img"
				aria-label="Workflow run"
				className="size-4 text-muted-foreground"
			/>
			<Link
				to="/workflow-runs/$id"
				params={{ id: run.id }}
				className="max-w-full truncate font-medium hover:underline"
			>
				{workflowRunName(run)}
			</Link>
			<WorkflowRunPill run={run} />
			<RunTimes run={run} />
		</li>
	);
}

function RunTimes({ run }: { run: WorkflowRun }) {
	const start = run.started_at ?? run.submitted_at;
	const seconds = secondsTaken(run);
	return (
		<span className="text-muted-foreground tabular-nums">
			<time dateTime={start}>{formatMoment(start)}</time>
			{seconds !== undefined && ` · took ${formatSolveTime(seconds)}`}
			<KeptUntil run={run} separator=" · " />
		</span>
	);
}

function RunPager({
	page,
	runs,
	onPage,
}: {
	page: number;
	runs: WorkflowRunPage | undefined;
	onPage: (page: number) => void;
}) {
	return (
		<Pager
			label="Pages of workflow runs"
			page={page}
			pages={runs === undefined ? undefined : Math.ceil(runs.total / PAGE_SIZE)}
			summary={runs === undefined ? undefined : rangeOf(runs)}
			onPage={onPage}
		/>
	);
}

function rangeOf(runs: WorkflowRunPage): string {
	return `${formatCount(runs.offset + 1)} to ${formatCount(runs.offset + runs.items.length)} of ${formatCount(runs.total)}`;
}
