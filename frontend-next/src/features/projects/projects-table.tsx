import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ListProjectsSort } from "@tz-ps-conductor/sdk/generated/model/listProjectsSort";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import {
	getListProjectsQueryKey,
	useDeleteProject,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridHandle,
	type DataGridSort,
} from "@/components/data-grid";
import { SelectionBar, SelectionBarAction } from "@/components/selection-bar";
import { DeleteProjectsDialog } from "@/features/projects/delete-projects-dialog";
import { ProjectMenu } from "@/features/projects/project-menu";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { problemOf } from "@/lib/errors";
import { removeListItems } from "@/lib/query-client";
import { useRelativeTime } from "@/lib/relative-time";
import { Trash2Icon } from "@/ui/icons";
import { toast } from "@/ui/toast";

type Cell<TValue = unknown> = DataGridCellProps<Project, TValue>;

const PLAIN = { resizable: false, suppressMovable: true };
type Cycle = Pick<DataGridColumn<Project>, "sortingOrder">;
const FIRST_UP: Cycle = { sortingOrder: ["asc", "desc", null] };
const FIRST_DOWN: Cycle = { sortingOrder: ["desc", "asc", null] };

const projectId = (project: Project) => project.name;

function NameCell({ data }: Cell) {
	if (!data) return null;
	return (
		<Link
			to="/projects/$project"
			params={{ project: data.name }}
			className="font-medium hover:underline"
		>
			{data.name}
		</Link>
	);
}

function DescriptionCell({ value }: Cell<string>) {
	return <span className="block truncate text-muted-foreground">{value}</span>;
}

function UpdatedCell({ value }: Cell<string>) {
	const relative = useRelativeTime();
	return value ? (
		<span className="text-muted-foreground">{relative(value)}</span>
	) : null;
}

function ActionsCell({ data }: Cell) {
	return data ? <ProjectMenu project={data} /> : null;
}

export function ProjectsTable({
	projects,
	search,
	sort,
	onSortChange,
	searchBox,
}: {
	projects: Project[];
	searchBox: RefObject<HTMLInputElement | null>;
	search: string | undefined;
	sort: ListProjectsSort | undefined;
	onSortChange: (sort: ListProjectsSort | undefined) => void;
}) {
	const { t, i18n } = useLingui();
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const refresh = useRefreshLists();
	const grid = useRef<DataGridHandle>(null);
	const [ticked, setTicked] = useState<Project[]>([]);
	const [confirming, setConfirming] = useState<{
		open: boolean;
		projects: Project[];
		deleted?: boolean;
	}>({ open: false, projects: [] });
	const deleteProject = useDeleteProject({
		mutation: {
			onError: (error, { project }) => {
				const detail = problemOf(error)?.detail;
				toast.add({
					title: detail
						? t`Could not delete ${project}: ${detail}`
						: t`Could not delete ${project}. Try again.`,
					type: "error",
				});
			},
		},
	});

	const dialogOpen = confirming.open;
	const clear = () => grid.current?.deselectAll();
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new search must clear the ticks before its rows load
	useEffect(() => grid.current?.deselectAll(), [search]);
	useEffect(() => {
		if (ticked.length === 0 || dialogOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			grid.current?.deselectAll();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [ticked.length, dialogOpen]);

	const remove = async (chosen: Project[]) => {
		setConfirming({ open: false, projects: chosen, deleted: true });
		grid.current?.deselectAll();
		const path = getListProjectsQueryKey()[0];
		await queryClient.cancelQueries({ queryKey: [path] });
		removeListItems<Project>(queryClient, path, (item) =>
			chosen.some((project) => project.name === item.name),
		);
		await Promise.allSettled(
			chosen.map((project) =>
				deleteProject.mutateAsync({
					project: project.name,
					params: project.network_count > 0 ? { cascade: true } : undefined,
				}),
			),
		);
		await refresh();
	};
	const columns = useMemo<DataGridColumn<Project>[]>(
		() => [
			{
				...PLAIN,
				...FIRST_UP,
				field: "name",
				headerName: t`Name`,
				flex: 1,
				cellRenderer: NameCell,
			},
			{
				...PLAIN,
				field: "description",
				headerName: t`Description`,
				flex: 2,
				sortable: false,
				cellRenderer: DescriptionCell,
			},
			{
				...PLAIN,
				...FIRST_DOWN,
				field: "network_count",
				headerName: t`Networks`,
				numeric: true,
				width: 140,
				valueFormatter: ({ value }) => i18n.number(value),
			},
			{
				...PLAIN,
				...FIRST_DOWN,
				field: "last_updated_at",
				headerName: t`Updated`,
				width: 180,
				cellRenderer: UpdatedCell,
			},
			{
				...PLAIN,
				colId: "actions",
				headerName: "",
				sortable: false,
				width: 48,
				minWidth: 48,
				cellClass: "flex items-center justify-center px-0!",
				cellRenderer: ActionsCell,
			},
		],
		[t, i18n],
	);
	const gridSort: DataGridSort | null = sort
		? sort.startsWith("-")
			? { colId: sort.slice(1), direction: "desc" }
			: { colId: sort, direction: "asc" }
		: null;

	return (
		<>
			<DataGrid
				ref={grid}
				onSelectionChange={(rows) => {
					setTicked(rows);
					if (rows.length > 0) return;
					if (document.activeElement?.closest("[role=toolbar]"))
						grid.current?.focus();
					setConfirming((prev) => ({ ...prev, open: false }));
				}}
				aria-label={t`Projects`}
				columns={columns}
				rows={projects}
				rowId={projectId}
				fitRows
				sort={gridSort}
				onSortChange={(next) => {
					grid.current?.deselectAll();
					onSortChange(
						Object.values(ListProjectsSort).find(
							(value) =>
								next &&
								value ===
									`${next.direction === "desc" ? "-" : ""}${next.colId}`,
						),
					);
				}}
				onRowOpen={(project) =>
					void navigate({
						to: "/projects/$project",
						params: { project: project.name },
					})
				}
			/>
			<SelectionBar count={ticked.length} onClear={clear}>
				<SelectionBarAction
					variant="destructive"
					onClick={() => setConfirming({ open: true, projects: ticked })}
				>
					<Trash2Icon />
					{t`Delete…`}
				</SelectionBarAction>
			</SelectionBar>
			<DeleteProjectsDialog
				open={confirming.open}
				projects={confirming.projects}
				onOpenChange={(open) => setConfirming((prev) => ({ ...prev, open }))}
				onDelete={(chosen) => void remove(chosen)}
				finalFocus={() => {
					if (!confirming.deleted && ticked.length > 0) return true;
					const emptied =
						projects.length === 0 ||
						(confirming.deleted &&
							projects.every((project) =>
								confirming.projects.some((gone) => gone.name === project.name),
							));
					(emptied ? searchBox.current : grid.current)?.focus();
					return false;
				}}
			/>
		</>
	);
}
