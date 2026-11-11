import {
	keepPreviousData,
	type QueryClient,
	useQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { Run } from "@tz-ps-composer/sdk/generated/model/run";
import type { RunMethod } from "@tz-ps-composer/sdk/generated/model/runMethod";
import { getListRunsQueryOptions } from "@tz-ps-composer/sdk/generated/runs/runs";
import { createContext, use, useState } from "react";
import { RunLink, runFacts } from "#/features/networks/latest-run";
import { projectLabel } from "#/features/projects/reserved-project";
import type { DataGridCellProps, DataGridColumn } from "#/lib/data-grid";
import { formatCount } from "#/lib/format-number";
import { shortId } from "#/lib/short-id";
import { Button } from "#/ui/components/button";
import { Checkbox } from "#/ui/components/checkbox";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { ValuesGrid, valueColumn } from "./cells";
import { runComparisonSearch } from "./run-comparison";
import { formatObjective } from "./run-format";
import { useRunMethods, writesResults } from "./run-method";
import { RunPill } from "./run-status";

const PAGE_SIZE = 50;
const MAX_COMPARED = 10;

const RunsContext = createContext<{
	isChosen: (run: Run) => boolean;
	toggle: (run: Run, checked: boolean) => void;
	full: boolean;
	methodOf: (run: Run) => RunMethod | undefined;
}>({
	isChosen: () => false,
	toggle: () => {},
	full: false,
	methodOf: () => undefined,
});

function ChooseCell({ data: run }: DataGridCellProps<Run>) {
	const { isChosen, toggle, full, methodOf } = use(RunsContext);
	return run?.status === "succeeded" && writesResults(methodOf(run)) ? (
		<span className="flex h-full items-center">
			<Checkbox
				aria-label={`Choose run ${shortId(run.id)}`}
				checked={isChosen(run)}
				disabled={!isChosen(run) && full}
				onCheckedChange={(checked) => toggle(run, checked === true)}
			/>
		</span>
	) : null;
}

function MethodCell({ data: run }: DataGridCellProps<Run>) {
	const { methodOf } = use(RunsContext);
	return run === undefined ? null : (methodOf(run)?.label ?? run.method);
}

function NetworkCell({ data: run }: DataGridCellProps<Run>) {
	if (run === undefined) {
		return null;
	}
	return run.network == null ? (
		shortId(run.id)
	) : (
		<Link
			to="/projects/$project/networks/$name"
			params={{ project: run.network.project, name: run.network.name }}
			className="text-link"
		>
			{run.network.name}
		</Link>
	);
}

const COLUMNS: DataGridColumn<Run>[] = [
	{
		colId: "choose",
		headerName: "Choose",
		cellRenderer: ChooseCell,
		sortable: false,
		exported: false,
		width: 90,
	},
	{
		colId: "status",
		headerName: "Status",
		valueGetter: ({ data }) => data?.status,
		cellRenderer: ({ data }: DataGridCellProps<Run>) =>
			data ? <RunPill run={data} /> : null,
		width: 270,
	},
	{
		colId: "method",
		headerName: "Method",
		valueGetter: ({ data }) => data?.method,
		cellRenderer: MethodCell,
		width: 190,
	},
	{
		colId: "network",
		headerName: "Network",
		valueGetter: ({ data }) =>
			data && (data.network == null ? shortId(data.id) : data.network.name),
		cellRenderer: NetworkCell,
		cellClass: "font-mono",
		flex: 1,
		minWidth: 120,
	},
	{
		colId: "project",
		headerName: "Project",
		valueGetter: ({ data }) =>
			data?.network == null ? "—" : projectLabel(data.network.project),
		flex: 1,
		minWidth: 110,
	},
	{
		colId: "when",
		headerName: "When",
		valueGetter: ({ data }) =>
			data && (data.finished_at ?? data.started_at ?? data.submitted_at),
		valueFormatter: ({ data }) => (data ? runFacts(data) : ""),
		cellClass: "text-muted-foreground",
		flex: 1,
		minWidth: 200,
	},
	valueColumn<Run>({
		colId: "objective",
		headerName: "Objective",
		exportHeader: "Objective",
		cell: (run) => run.objective,
		format: (cell) => (cell == null ? "—" : formatObjective(cell)),
	}),
	{
		colId: "run",
		headerName: "Run",
		valueGetter: ({ data }) => data?.id,
		cellRenderer: ({ data }: DataGridCellProps<Run>) =>
			data ? <RunLink run={data} /> : null,
		sortable: false,
		exported: false,
		width: 160,
	},
];

const runId = (run: Run) => run.id;

function runsQueryOptions(offset: number) {
	return {
		...getListRunsQueryOptions({ limit: PAGE_SIZE, offset }),
		placeholderData: keepPreviousData,
	};
}

export function loadRunsPage(queryClient: QueryClient) {
	void queryClient.prefetchQuery(runsQueryOptions(0));
}

export function RunsPage() {
	const navigate = useNavigate();
	const [offset, setOffset] = useState(0);
	const [chosen, setChosen] = useState<readonly Run[]>([]);
	const runs = useQuery(runsQueryOptions(offset));
	const page = runs.data;
	const methodOf = useRunMethods(page?.items ?? []);
	const isChosen = (run: Run) => chosen.some(({ id }) => id === run.id);
	const toggle = (run: Run, checked: boolean) =>
		setChosen((held) =>
			checked ? [...held, run] : held.filter(({ id }) => id !== run.id),
		);

	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading className="grow">
					<PageHeaderTitle>Runs</PageHeaderTitle>
				</PageHeaderHeading>
				<PageHeaderActions>
					{chosen.length > 0 && (
						<span className="text-muted-foreground text-sm">
							{formatCount(chosen.length)} chosen
						</span>
					)}
					<Button
						disabled={chosen.length < 2}
						onClick={() =>
							void navigate({
								to: "/runs/compare",
								search: runComparisonSearch(chosen.map(({ id }) => id)),
							})
						}
					>
						Compare
					</Button>
				</PageHeaderActions>
			</PageHeader>
			{runs.isError ? (
				<p className="text-muted-foreground text-sm">
					The runs could not be read.
				</p>
			) : (
				page !== undefined && (
					<>
						<RunsContext
							value={{
								isChosen,
								toggle,
								full: chosen.length >= MAX_COMPARED,
								methodOf,
							}}
						>
							<ValuesGrid
								aria-label="Runs"
								columns={COLUMNS}
								rows={page.items}
								rowId={runId}
								height="h-[32rem]"
							/>
						</RunsContext>
						{page.total > PAGE_SIZE && (
							<div className="flex items-center justify-end gap-2 text-sm">
								<span className="text-muted-foreground">
									{formatCount(offset + 1)}–
									{formatCount(Math.min(offset + PAGE_SIZE, page.total))} of{" "}
									{formatCount(page.total)}
								</span>
								<Button
									variant="outline"
									size="sm"
									disabled={offset === 0}
									onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
								>
									Newer
								</Button>
								<Button
									variant="outline"
									size="sm"
									disabled={offset + PAGE_SIZE >= page.total}
									onClick={() => setOffset(offset + PAGE_SIZE)}
								>
									Older
								</Button>
							</div>
						)}
					</>
				)
			)}
		</PageBody>
	);
}
