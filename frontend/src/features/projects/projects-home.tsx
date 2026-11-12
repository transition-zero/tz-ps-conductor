import {
	type QueryClient,
	useQuery,
	useSuspenseQueries,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { Project } from "@tz-ps-composer/sdk/generated/model/project";
import { getListProjectsSuspenseQueryOptions } from "@tz-ps-composer/sdk/generated/projects/projects";
import { cn } from "cn";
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
import {
	isReservedProject,
	projectLabel,
	RESERVED_PROJECT_DESCRIPTION,
	reservedNetworksQueryOptions,
	shownProjectNames,
} from "./reserved-project";

export function loadProjectsHome(queryClient: QueryClient) {
	void queryClient.prefetchQuery(reservedNetworksQueryOptions());
	return queryClient.ensureQueryData(
		getListProjectsSuspenseQueryOptions(FIRST_PROJECTS_PAGE),
	);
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
		valueGetter: ({ data }) =>
			data && isReservedProject(data.name)
				? RESERVED_PROJECT_DESCRIPTION
				: (data?.description ?? ""),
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

const isReserved = (project: Project) => isReservedProject(project.name);

export function ProjectsHome() {
	const navigate = useNavigate();
	const { data: first } = useSuspenseQuery(
		getListProjectsSuspenseQueryOptions(FIRST_PROJECTS_PAGE),
	);
	const listed = useSuspenseQueries(laterProjectPages(first));
	const { data: unassigned } = useQuery(reservedNetworksQueryOptions());
	const shown = shownProjectNames(
		listed.map((project) => project.name),
		unassigned,
	);
	const projects = listed.filter((project) => shown.includes(project.name));
	const count = projects.length;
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
					rows={projects}
					rowId={projectId}
					first={isReserved}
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
