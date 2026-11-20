import {
	type QueryClient,
	useSuspenseQueries,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import { getListProjectsSuspenseQueryOptions } from "@tz-ps-conductor/sdk/generated/projects/projects";
import { useMemo } from "react";
import {
	ImportNetworkButton,
	NewNetworkButton,
} from "#/features/networks/new-network-dialog";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
} from "#/lib/data-grid";
import { formatDate } from "#/lib/format-date";
import { plural } from "#/lib/format-number";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "#/ui/components/empty";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { NewProjectButton } from "./new-project-dialog";
import { FIRST_PROJECTS_PAGE, laterProjectPages } from "./project-pages";

export function loadProjectsHome(queryClient: QueryClient) {
	return queryClient.ensureQueryData(
		getListProjectsSuspenseQueryOptions(FIRST_PROJECTS_PAGE),
	);
}

function ProjectNameCell({ data }: DataGridCellProps<Project>) {
	if (data === undefined) {
		return null;
	}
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

const COLUMNS: DataGridColumn<Project>[] = [
	{
		colId: "name",
		headerName: "Name",
		valueGetter: ({ data }) => data?.name ?? "",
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

export function ProjectsHome() {
	const navigate = useNavigate();
	const { data: first } = useSuspenseQuery(
		getListProjectsSuspenseQueryOptions(FIRST_PROJECTS_PAGE),
	);
	const listed = useSuspenseQueries(laterProjectPages(first));
	// The grid's sort keeps the order of rows that tie, so this is the order of
	// projects updated in the same second.
	const rows = useMemo(
		() =>
			[...listed].sort((left, right) => left.name.localeCompare(right.name)),
		[listed],
	);
	const count = listed.length;
	const empty = count === 0;

	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>Projects</PageHeaderTitle>
					<PageHeaderSubtitle>
						Your power system projects, each holding the networks you build and
						run.
					</PageHeaderSubtitle>
				</PageHeaderHeading>
				<PageHeaderActions>
					<ImportNetworkButton />
					<NewNetworkButton variant="outline" />
					<NewProjectButton />
				</PageHeaderActions>
			</PageHeader>
			{empty ? (
				<Empty>
					<EmptyHeader>
						<EmptyTitle>No projects yet</EmptyTitle>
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
					aria-label="Projects"
					columns={COLUMNS}
					rows={rows}
					rowId={projectId}
					onRowOpen={(project) =>
						navigate({
							to: "/projects/$project",
							params: { project: project.name },
						})
					}
					filterPlaceholder="Filter…"
					summary={plural(count, "project")}
				/>
			)}
		</PageBody>
	);
}
