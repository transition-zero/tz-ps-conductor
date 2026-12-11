import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ListProjectsSort } from "@tz-ps-conductor/sdk/generated/model/listProjectsSort";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import {
	getDeleteProjectMutationKey,
	getGetProjectQueryKey,
	getListProjectsQueryKey,
	useDeleteProject,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { getListRunsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { type RefObject, useMemo, useState } from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridHandle,
	fromGridSort,
	toGridSort,
} from "@/components/data-grid";
import { OverflowTooltip } from "@/components/overflow-tooltip";
import { SelectionBar, SelectionBarAction } from "@/components/selection-bar";
import { holdProject } from "@/features/drafts/draft-lock";
import { forgetProjectOnDelete } from "@/features/drafts/forget-on-delete";
import { track } from "@/features/product-tips/track";
import { DeleteProjectsDialog } from "@/features/projects/delete-projects-dialog";
import { ProjectMenu } from "@/features/projects/project-menu";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { removeListItems, removePath } from "@/lib/query-client";
import { useRelativeTime } from "@/lib/relative-time";
import { Trash2Icon } from "@/ui/icons";
import { toast } from "@/ui/toast";

type Cell<TValue = unknown> = DataGridCellProps<Project, TValue>;

const PLAIN = { suppressMovable: true };
type Cycle = Pick<DataGridColumn<Project>, "sortingOrder">;
const FIRST_UP: Cycle = { sortingOrder: ["asc", "desc", null] };
const FIRST_DOWN: Cycle = { sortingOrder: ["desc", "asc", null] };

const projectId = (project: Project) => project.name;

function NameCell({ data }: Cell) {
	if (!data) return null;
	return (
		<OverflowTooltip
			text={data.name}
			render={
				<Link
					to="/projects/$project"
					params={{ project: data.name }}
					className="block truncate font-medium hover:underline"
				/>
			}
		/>
	);
}

function DescriptionCell({ value }: Cell<string>) {
	return (
		<OverflowTooltip
			text={value ?? ""}
			render={<span className="block truncate text-muted-foreground" />}
		/>
	);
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
	grid,
	sort,
	onSortChange,
	searchBox,
}: {
	projects: Project[];
	searchBox: RefObject<HTMLInputElement | null>;
	grid: RefObject<DataGridHandle | null>;
	sort: ListProjectsSort | undefined;
	onSortChange: (sort: ListProjectsSort | undefined) => void;
}) {
	const { t, i18n } = useLingui();
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const refresh = useRefreshLists();
	const [ticked, setTicked] = useState<Project[]>([]);
	const [confirming, setConfirming] = useState<{
		open: boolean;
		projects: Project[];
		deleted?: boolean;
	}>({ open: false, projects: [] });
	const forget = async (project: string, unkept: string[]) => {
		removePath(queryClient, getGetProjectQueryKey(project)[0]);
		void forgetProjectOnDelete(project);
		queryClient.removeQueries({ queryKey: getListRunsQueryKey({ project }) });
		await useWorkflowDrafts
			.getState()
			.dropProject(project)
			.catch(() => {
				unkept.push(project);
			});
	};
	const deleteProject = useDeleteProject({
		mutation: {
			onError: (error, { project }) => {
				if (isApiNotFound(error)) return;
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

	// Under the delete's key from the start, so the page counts a delete held for the
	// project's lock as under way.
	const deleteHeld = useMutation({
		mutationKey: getDeleteProjectMutationKey(),
		mutationFn: ({
			project: { name: project, network_count },
			unkept,
		}: {
			project: Project;
			unkept: string[];
		}) =>
			holdProject(project, () =>
				deleteProject
					.mutateAsync({
						project,
						params: network_count > 0 ? { cascade: true } : undefined,
					})
					.then(
						async () => {
							await forget(project, unkept);
							return true;
						},
						async (error: unknown) => {
							if (!isApiNotFound(error)) throw error;
							await forget(project, unkept);
							return false;
						},
					),
			),
	});

	const clear = () => grid.current?.deselectAll();

	const remove = async (chosen: Project[]) => {
		setConfirming({ open: false, projects: chosen, deleted: true });
		grid.current?.deselectAll();
		const path = getListProjectsQueryKey()[0];
		await queryClient.cancelQueries({ queryKey: [path] });
		removeListItems<Project>(queryClient, path, (item) =>
			chosen.some((project) => project.name === item.name),
		);
		const unkept: string[] = [];
		const results = await Promise.allSettled(
			chosen.map(async (chosenProject) => {
				const held = await deleteHeld.mutateAsync({
					project: chosenProject,
					unkept,
				});
				if (held.ran) return held.value;
				const project = chosenProject.name;
				const detail = held.why;
				toast.add({
					title: t`Could not delete ${project}: ${detail}`,
					type: "error",
				});
				return false;
			}),
		);
		if (unkept.length > 0)
			toast.add({
				title: t`${plural(unkept.length, {
					one: "Could not remove this project's unsaved workflows in this browser.",
					other:
						"Could not remove these projects' unsaved workflows in this browser.",
				})}`,
				type: "error",
			});
		const count = results.filter(
			(r) => r.status === "fulfilled" && r.value,
		).length;
		if (count > 0) track("projects_deleted", { count });
		await refresh();
	};
	const columns = useMemo<DataGridColumn<Project>[]>(
		() => [
			{
				...PLAIN,
				...FIRST_UP,
				field: "name",
				headerName: t`Name`,
				initialFlex: 1,
				cellRenderer: NameCell,
			},
			{
				...PLAIN,
				field: "description",
				headerName: t`Description`,
				initialFlex: 2,
				sortable: false,
				cellRenderer: DescriptionCell,
			},
			{
				...PLAIN,
				...FIRST_DOWN,
				field: "network_count",
				headerName: t`Networks`,
				numeric: true,
				initialWidth: 140,
				valueFormatter: ({ value }) => i18n.number(value),
			},
			{
				...PLAIN,
				...FIRST_DOWN,
				field: "last_updated_at",
				headerName: t`Updated`,
				initialWidth: 180,
				cellRenderer: UpdatedCell,
			},
			{
				...PLAIN,
				colId: "actions",
				resizable: false,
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
				sort={toGridSort(sort)}
				onSortChange={(next) => {
					grid.current?.deselectAll();
					onSortChange(fromGridSort(next, Object.values(ListProjectsSort)));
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
