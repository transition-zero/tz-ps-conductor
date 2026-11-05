import { TreeStructureIcon } from "@phosphor-icons/react";
import {
	keepPreviousData,
	type QueryClient,
	type UseQueryResult,
	useQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { formatMoment, formatSolveTime } from "#/features/runs/run-format";
import { formatCount } from "#/lib/format-number";
import type { WorkflowRun } from "#/sdk/generated/model/workflowRun";
import type { WorkflowRunPage } from "#/sdk/generated/model/workflowRunPage";
import { getListWorkflowRunsQueryOptions } from "#/sdk/generated/workflow-runs/workflow-runs";
import { Button } from "#/ui/components/button";
import { PageSection } from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";
import { WorkflowRunPill } from "./workflow-run-status";

const PAGE_SIZE = 10;

function workflowRunsQueryOptions(project: string, page: number) {
	return getListWorkflowRunsQueryOptions(
		project,
		{ limit: PAGE_SIZE, offset: page * PAGE_SIZE },
		{ query: { placeholderData: keepPreviousData } },
	);
}

export function prefetchProjectWorkflowRuns(
	queryClient: QueryClient,
	project: string,
): void {
	void queryClient.prefetchQuery(workflowRunsQueryOptions(project, 0));
}

export function ProjectWorkflowRuns({ project }: { project: string }) {
	const [page, setPage] = useState(0);
	const runs = useQuery(workflowRunsQueryOptions(project, page));
	return (
		<PageSection title="Workflow runs" className="shrink-0">
			<RunList runs={runs} />
			{hasPages(page, runs.data) && (
				<RunPager page={page} runs={runs.data} onPage={setPage} />
			)}
		</PageSection>
	);
}

function hasPages(page: number, runs: WorkflowRunPage | undefined): boolean {
	return page > 0 || (runs !== undefined && runs.total > PAGE_SIZE);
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
				{run.name ?? "Unnamed run"}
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
		</span>
	);
}

function secondsTaken(run: WorkflowRun): number | undefined {
	if (run.started_at === null || run.finished_at === null) {
		return undefined;
	}
	return (Date.parse(run.finished_at) - Date.parse(run.started_at)) / 1_000;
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
	const isLast = runs === undefined || (page + 1) * PAGE_SIZE >= runs.total;
	return (
		<nav
			aria-label="Pages of workflow runs"
			className="flex items-center justify-between gap-2 text-sm"
		>
			<span className="text-muted-foreground">
				{runs !== undefined && (
					<>
						{formatCount(runs.offset + 1)} to{" "}
						{formatCount(runs.offset + runs.items.length)} of{" "}
						{formatCount(runs.total)}
					</>
				)}
			</span>
			<div className="flex items-center gap-1.5">
				<Button
					variant="outline"
					size="sm"
					disabled={page === 0}
					onClick={() => onPage(page - 1)}
				>
					Previous
				</Button>
				<Button
					variant="outline"
					size="sm"
					disabled={isLast}
					onClick={() => onPage(page + 1)}
				>
					Next
				</Button>
			</div>
		</nav>
	);
}
