import { useLingui } from "@lingui/react/macro";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useMemo } from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridSort,
} from "@/components/data-grid";
import { OverflowTooltip } from "@/components/overflow-tooltip";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import { RunStatusLabelElapsed } from "@/features/runs/run-status-label";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";
import { formatElapsed } from "@/features/runs/utils";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { buildDraftKey, type WorkflowRow } from "@/features/workflows/utils";
import { useRelativeTime } from "@/lib/relative-time";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { EllipsisIcon, FolderOpenIcon, Trash2Icon } from "@/ui/icons";

type Cell<TValue = unknown> = DataGridCellProps<WorkflowRow, TValue>;

const PLAIN = { sortable: false, suppressMovable: true };
const SORTS: Pick<DataGridColumn<WorkflowRow>, "sortingOrder"> = {
	sortingOrder: ["asc", "desc", null],
};

function NameCell({ data }: Cell) {
	const { t } = useLingui();
	if (!data) return null;
	return (
		<div className="flex min-w-0 items-center gap-2.5">
			<OverflowTooltip
				text={data.name}
				render={
					<Link
						to="/projects/$project/workflows/$workflow"
						params={{ project: data.project, workflow: data.name }}
						className="truncate font-medium hover:underline"
					/>
				}
			/>
			{data.unsaved && (
				<Badge
					variant="outline"
					className="border-warning/30 bg-warning/10 text-warning-text"
				>
					{t`Unsaved`}
				</Badge>
			)}
		</div>
	);
}

function LastRunCell({ data }: Cell) {
	const { t, i18n } = useLingui();
	const labels = useRunStatusLabels();
	const run = data?.run;
	if (!run)
		return <span className="text-foreground-faint">{t`Never run`}</span>;
	const word =
		run.status === "not_converged"
			? t`Not converged`
			: run.status === "stopped"
				? t`Stopped`
				: labels[run.status];
	const dot =
		run.status === "not_converged"
			? "succeeded"
			: run.status === "stopped"
				? "cancelled"
				: run.status;
	let elapsed: ReactNode = null;
	if (run.status === "running" && run.started_at)
		elapsed = <RunStatusLabelElapsed since={run.started_at} />;
	else if (run.started_at && run.finished_at)
		elapsed = formatElapsed(
			(Date.parse(run.finished_at) - Date.parse(run.started_at)) / 1000,
			i18n,
		);
	return (
		<span className="inline-flex items-center gap-2 text-foreground-secondary">
			<RunStatusDot status={dot} partly={run.status === "not_converged"} />
			<span>
				{word}
				{elapsed && (
					<span className="text-muted-foreground tabular-nums">
						{" "}
						· {elapsed}
					</span>
				)}
			</span>
		</span>
	);
}

function UpdatedCell({ data }: Cell) {
	const { t } = useLingui();
	const relative = useRelativeTime();
	if (!data) return null;
	return (
		<span className="text-muted-foreground">
			{data.updated === null ? t`Not saved yet` : relative(data.updated)}
		</span>
	);
}

function ActionsCell({ data }: Cell) {
	const { t } = useLingui();
	const navigate = useNavigate();
	if (!data?.unsaved) return null;
	const { project, name } = data;
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={t`Actions for ${name}`}
					/>
				}
			>
				<EllipsisIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-auto min-w-45">
				<DropdownMenuItem
					onClick={() =>
						void navigate({
							to: "/projects/$project/workflows/$workflow",
							params: { project, workflow: name },
						})
					}
				>
					<FolderOpenIcon />
					{t`Open`}
				</DropdownMenuItem>
				<DropdownMenuItem
					variant="destructive"
					onClick={() =>
						useWorkflowDrafts.getState().discard(buildDraftKey(project, name))
					}
				>
					<Trash2Icon />
					{t`Discard`}
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function WorkflowsTable({
	workflows,
	sort,
	onSortChange,
	noRows,
}: {
	workflows: WorkflowRow[];
	sort: DataGridSort | null;
	onSortChange: (sort: DataGridSort | null) => void;
	noRows: ReactNode;
}) {
	const { t } = useLingui();
	const navigate = useNavigate();
	const columns = useMemo<DataGridColumn<WorkflowRow>[]>(
		() => [
			{
				...PLAIN,
				sortable: true,
				...SORTS,
				field: "name",
				headerName: t`Name`,
				initialFlex: 245,
				minWidth: 180,
				cellRenderer: NameCell,
			},
			{
				...PLAIN,
				colId: "last_run",
				headerName: t`Last run`,
				initialFlex: 180,
				minWidth: 140,
				cellRenderer: LastRunCell,
			},
			{
				...PLAIN,
				sortable: true,
				...SORTS,
				colId: "updated",
				headerName: t`Updated`,
				initialFlex: 140,
				minWidth: 120,
				cellRenderer: UpdatedCell,
			},
			{
				...PLAIN,
				colId: "actions",
				resizable: false,
				headerName: "",
				width: 48,
				minWidth: 48,
				cellClass: "flex items-center justify-center px-0!",
				cellRenderer: ActionsCell,
			},
		],
		[t],
	);
	return (
		<DataGrid
			aria-label={t`Workflows`}
			columns={columns}
			rows={workflows}
			rowId={(row) => row.id}
			fitRows
			sort={sort}
			onSortChange={onSortChange}
			noRows={noRows}
			onRowOpen={(row) =>
				void navigate({
					to: "/projects/$project/workflows/$workflow",
					params: { project: row.project, workflow: row.name },
				})
			}
		/>
	);
}
