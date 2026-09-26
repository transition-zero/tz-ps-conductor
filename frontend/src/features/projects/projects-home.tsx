import { useSuspenseQueries, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
} from "#/lib/data-grid";
import { formatDate } from "#/lib/format-date";
import type { Project } from "#/sdk/generated/model/project";
import { getListProjectsSuspenseQueryOptions } from "#/sdk/generated/projects/projects";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "#/ui/components/empty";
import {
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { NewProjectButton } from "./new-project-dialog";
import { FIRST_PROJECTS_PAGE, laterProjectPages } from "./project-pages";
import { isReservedProject, projectLabel } from "./reserved-project";

function plural(count: number, noun: string) {
	return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function ProjectNameCell({ data }: DataGridCellProps<Project>) {
	if (data === undefined) {
		return null;
	}
	const reserved = isReservedProject(data.name);
	return (
		<Link
			to="/projects/$project"
			params={{ project: data.name }}
			className={cn(
				"hover:underline",
				reserved ? "text-muted-foreground italic" : "font-medium",
			)}
		>
			{projectLabel(data.name)}
		</Link>
	);
}

const COLUMNS: DataGridColumn<Project>[] = [
	{
		colId: "name",
		headerName: "Name",
		valueGetter: ({ data }) => (data ? projectLabel(data.name) : ""),
		cellRenderer: ProjectNameCell,
		filter: "text",
		flex: 1,
	},
	{
		colId: "description",
		headerName: "Description",
		valueGetter: ({ data }) => data?.description ?? "",
		valueFormatter: ({ value }) => value || "No description",
		cellClass: "text-muted-foreground",
		filter: "text",
		flex: 2,
	},
	{
		colId: "created",
		headerName: "Created",
		field: "created_at",
		valueFormatter: ({ value }) => formatDate(value),
		getQuickFilterText: ({ value }) => formatDate(value),
		cellClass: "text-muted-foreground",
		numeric: true,
		width: 140,
	},
	{
		colId: "updated",
		headerName: "Updated",
		field: "updated_at",
		valueFormatter: ({ value }) => formatDate(value),
		getQuickFilterText: ({ value }) => formatDate(value),
		numeric: true,
		sort: "desc",
		width: 140,
	},
];

const projectId = (project: Project) => project.name;

/**
 * Loads all project pages for the grid. Counts exclude the reserved project;
 * with no other projects, an empty state replaces the grid. Suspends while
 * loading and lets query errors reach the enclosing error boundary.
 */
export function ProjectsHome() {
	const { data: first } = useSuspenseQuery(
		getListProjectsSuspenseQueryOptions(FIRST_PROJECTS_PAGE),
	);
	const projects = useSuspenseQueries(laterProjectPages(first));
	const hasReserved = projects.some((project) =>
		isReservedProject(project.name),
	);
	const count = hasReserved ? first.total - 1 : first.total;
	const empty = count === 0;

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto p-5">
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>Projects</PageHeaderTitle>
					<PageHeaderSubtitle>
						{empty ? "No projects yet" : plural(count, "project")}
					</PageHeaderSubtitle>
				</PageHeaderHeading>
				<PageHeaderActions>
					<NewProjectButton />
				</PageHeaderActions>
			</PageHeader>
			{empty ? (
				<Empty>
					<EmptyHeader>
						<EmptyTitle className="text-2xl">No projects yet</EmptyTitle>
						<EmptyDescription>
							A project holds the networks you build and run. Create one to
							start.
						</EmptyDescription>
					</EmptyHeader>
					<EmptyContent>
						<NewProjectButton />
					</EmptyContent>
				</Empty>
			) : (
				<DataGrid
					columns={COLUMNS}
					rows={projects}
					rowId={projectId}
					filterPlaceholder="Filter…"
					summary={plural(
						projects.filter((project) => !isReservedProject(project.name))
							.length,
						"project",
					)}
				/>
			)}
		</div>
	);
}
