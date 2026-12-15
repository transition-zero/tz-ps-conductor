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
import { useMakeWorkflowCopy } from "@/features/workflows/use-make-workflow-copy";
import { useRenameWorkflow } from "@/features/workflows/use-rename-workflow";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { useWorkflowWriting } from "@/features/workflows/use-workflow-writing";
import type { WorkflowRow } from "@/features/workflows/utils";
import { WorkflowRunStatusWords } from "@/features/workflows/workflow-run-status-words";
import { useRelativeTime } from "@/lib/relative-time";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	CopyIcon,
	EllipsisIcon,
	FolderOpenIcon,
	PencilIcon,
	Trash2Icon,
} from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

type Cell<TValue = unknown> = DataGridCellProps<WorkflowRow, TValue>;

const openSearch = (row: WorkflowRow) =>
	row.unsaved ? { draft: true as const } : {};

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
						search={openSearch(data)}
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
			{data.nameTaken && (
				<Badge
					variant="outline"
					className="border-destructive/30 bg-destructive/10 text-destructive"
				>
					{t`Name taken`}
				</Badge>
			)}
		</div>
	);
}

function LastRunCell({ data }: Cell) {
	const { t } = useLingui();
	const run = data?.run;
	if (!run)
		return <span className="text-foreground-faint">{t`Never run`}</span>;
	return <WorkflowRunStatusWords run={run} />;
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
	const isWriting = useWorkflowWriting(data?.project ?? "", data?.name ?? "");
	if (!data) return null;
	const { project, name, unsaved } = data;
	const rename = () =>
		useRenameWorkflow.getState().open({ project, name, isDraft: unsaved });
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
				{unsaved ? (
					<>
						<DropdownMenuItem
							onClick={() =>
								void navigate({
									to: "/projects/$project/workflows/$workflow",
									params: { project, workflow: name },
									search: { draft: true },
								})
							}
						>
							<FolderOpenIcon />
							{t`Open`}
						</DropdownMenuItem>
						<DropdownMenuItem disabled={isWriting} onClick={rename}>
							<PencilIcon />
							{t`Rename…`}
						</DropdownMenuItem>
						<DropdownMenuItem
							variant="destructive"
							onClick={() =>
								useWorkflowDrafts
									.getState()
									.discard(project, name, "draft")
									.catch(() =>
										toast.add({
											title: t`Could not discard the workflow in this browser.`,
											type: "error",
										}),
									)
							}
						>
							<Trash2Icon />
							{t`Discard`}
						</DropdownMenuItem>
					</>
				) : (
					<>
						<DropdownMenuItem disabled={isWriting} onClick={rename}>
							<PencilIcon />
							{t`Rename…`}
						</DropdownMenuItem>
						<DropdownMenuItem
							onClick={() =>
								useMakeWorkflowCopy.getState().open({ project, name })
							}
						>
							<CopyIcon />
							{t`Make a copy…`}
						</DropdownMenuItem>
					</>
				)}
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
					search: openSearch(row),
				})
			}
		/>
	);
}

export function WorkflowsTableSkeleton() {
	const { t } = useLingui();
	return (
		<div className="overflow-hidden rounded-xl border bg-card">
			<div className="grid h-12 grid-cols-12 items-center gap-6 border-b px-3 text-sm font-medium text-foreground-secondary">
				<span className="col-span-5">{t`Name`}</span>
				<span className="col-span-4">{t`Last run`}</span>
				<span className="col-span-3">{t`Updated`}</span>
			</div>
			{["a", "b", "c"].map((key) => (
				<div
					key={key}
					className="grid h-12 grid-cols-12 items-center gap-6 border-b px-3 last:border-b-0"
				>
					<Skeleton className="col-span-5 h-4 w-1/2" />
					<Skeleton className="col-span-4 h-4 w-2/3" />
					<Skeleton className="col-span-3 h-4 w-1/2" />
				</div>
			))}
		</div>
	);
}
