import { useLingui } from "@lingui/react/macro";
import { Link, useNavigate } from "@tanstack/react-router";
import { ListProjectsSort } from "@tz-ps-composer/sdk/generated/model/listProjectsSort";
import type { Project } from "@tz-ps-composer/sdk/generated/model/project";
import { useMemo } from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridSort,
} from "@/components/data-grid";
import { ProjectMenu } from "@/features/projects/project-menu";
import { useRelativeTime } from "@/lib/relative-time";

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
	return (
		<span
			title={value || undefined}
			className="block truncate text-muted-foreground"
		>
			{value}
		</span>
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
	sort,
	onSortChange,
}: {
	projects: Project[];
	sort: ListProjectsSort | undefined;
	onSortChange: (sort: ListProjectsSort | undefined) => void;
}) {
	const { t, i18n } = useLingui();
	const navigate = useNavigate();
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
		<DataGrid
			aria-label={t`Projects`}
			columns={columns}
			rows={projects}
			rowId={projectId}
			fitRows
			sort={gridSort}
			onSortChange={(next) =>
				onSortChange(
					Object.values(ListProjectsSort).find(
						(value) =>
							next &&
							value === `${next.direction === "desc" ? "-" : ""}${next.colId}`,
					),
				)
			}
			onRowOpen={(project) =>
				void navigate({
					to: "/projects/$project",
					params: { project: project.name },
				})
			}
		/>
	);
}
