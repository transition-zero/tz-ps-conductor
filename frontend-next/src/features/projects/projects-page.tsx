import { useLingui } from "@lingui/react/macro";
import {
	keepPreviousData,
	useIsMutating,
	useQuery,
} from "@tanstack/react-query";
import { getRouteApi, Navigate } from "@tanstack/react-router";
import {
	getDeleteProjectMutationKey,
	getListProjectsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { DataGridHandle } from "@/components/data-grid";
import { ListPager } from "@/components/list-pager";
import {
	PageHeader,
	PageHeaderActions,
	PageHeaderTitle,
} from "@/components/page-header";
import { PROJECTS_PAGE_SIZE } from "@/features/projects/constants";
import { ProjectCard } from "@/features/projects/project-card";
import { ProjectsTable } from "@/features/projects/projects-table";
import { useNewProject } from "@/features/projects/use-new-project";
import { useProjectsView } from "@/features/projects/use-projects-view";
import type { ProjectsSearch } from "@/features/projects/utils";
import { problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/ui/empty";
import {
	CircleAlertIcon,
	FolderPlusIcon,
	LayoutGridIcon,
	ListIcon,
	SearchIcon,
} from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import { Skeleton } from "@/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";

const routeApi = getRouteApi("/_shell/projects/");
const PLACEHOLDERS = Array.from({ length: 6 }, (_, i) => `project-${i}`);

export const projectsQueryOptions = ({
	search,
	sort = "-last_updated_at",
	page = 1,
}: ProjectsSearch) =>
	getListProjectsQueryOptions(
		{
			search,
			sort,
			limit: PROJECTS_PAGE_SIZE,
			offset: (page - 1) * PROJECTS_PAGE_SIZE,
		},
		{ query: { placeholderData: keepPreviousData, retryOnMount: false } },
	);

export function ProjectsPage() {
	const { t } = useLingui();
	const params = routeApi.useSearch();
	const navigate = routeApi.useNavigate();
	const { search, sort, page = 1 } = params;
	const view = useProjectsView((state) =>
		state.view === "table" ? "table" : "cards",
	);
	const [typed, setTyped] = useState(search ?? "");
	const [shown, setShown] = useState(search);
	const [written, setWritten] = useState<string | null | undefined>(null);
	if (search !== shown) {
		setShown(search);
		if (search !== written) setTyped(search ?? "");
		else setWritten(null);
	}
	const { data, error, fetchStatus, isPlaceholderData, refetch } = useQuery(
		projectsQueryOptions(params),
	);
	const searchBox = useRef<HTMLInputElement>(null);
	const grid = useRef<DataGridHandle>(null);
	const deleting = useIsMutating({
		mutationKey: getDeleteProjectMutationKey(),
	});

	useEffect(() => {
		const next = typed.trim() || undefined;
		if (next === search) return;
		const timer = setTimeout(() => {
			setWritten(next);
			void navigate({
				search: (prev) => ({ ...prev, search: next, page: undefined }),
				replace: true,
			});
		}, 150);
		return () => clearTimeout(timer);
	}, [typed, search, navigate]);

	const clearSearch = () => {
		grid.current?.deselectAll();
		void navigate({
			search: (prev) => ({ ...prev, search: undefined, page: undefined }),
		});
		searchBox.current?.focus();
	};

	const newProject = (
		<Button size="lg" onClick={() => useNewProject.setState({ open: true })}>
			<FolderPlusIcon />
			{t`New project`}
		</Button>
	);

	let body: ReactNode;
	if (error && !data) {
		body = (
			<ProjectsEmpty
				icon={<CircleAlertIcon />}
				title={t`Could not load projects`}
				description={problemOf(error)?.detail ?? t`Try again.`}
			>
				<Button
					variant="outline"
					onClick={() => {
						searchBox.current?.focus();
						void refetch();
					}}
				>
					{t`Retry`}
				</Button>
			</ProjectsEmpty>
		);
	} else if (
		!data ||
		(data.items.length === 0 &&
			((isPlaceholderData && (data.total > 0 || !search)) ||
				(data.total > 0 && (deleting > 0 || fetchStatus !== "idle"))))
	) {
		body = (
			<ProjectsGrid>
				{PLACEHOLDERS.map((key) => (
					<Skeleton key={key} className="min-h-29 rounded-xl" />
				))}
			</ProjectsGrid>
		);
	} else if (
		data.items.length === 0 &&
		data.total > 0 &&
		page > Math.ceil(data.total / PROJECTS_PAGE_SIZE)
	) {
		const last = Math.ceil(data.total / PROJECTS_PAGE_SIZE);
		body = (
			<Navigate
				to="/projects"
				search={{ ...params, page: last > 1 ? last : undefined }}
				replace
			/>
		);
	} else if (data.total === 0 && search) {
		body = (
			<ProjectsEmpty
				icon={<SearchIcon />}
				title={t`No projects found`}
				description={t`Try a different name, or start a new project.`}
			>
				<Button variant="outline" onClick={clearSearch}>
					{t`Clear search`}
				</Button>
			</ProjectsEmpty>
		);
	} else if (data.total === 0) {
		body = (
			<ProjectsEmpty
				icon={<FolderPlusIcon />}
				title={t`No projects yet`}
				description={t`A project holds your networks and their versions.`}
			>
				{newProject}
			</ProjectsEmpty>
		);
	} else {
		body = (
			<div className="flex flex-col gap-6">
				{view === "table" ? (
					<ProjectsTable
						searchBox={searchBox}
						projects={data.items}
						sort={sort}
						grid={grid}
						onSortChange={(next) =>
							void navigate({
								search: (prev) => ({ ...prev, sort: next, page: undefined }),
							})
						}
					/>
				) : (
					<ProjectsGrid>
						{data.items.map((project) => (
							<ProjectCard key={project.name} project={project} />
						))}
					</ProjectsGrid>
				)}
				<ListPager
					page={page}
					total={data.total}
					pageSize={PROJECTS_PAGE_SIZE}
				/>
			</div>
		);
	}

	return (
		<div>
			<PageHeader>
				<PageHeaderTitle>{t`Projects`}</PageHeaderTitle>
				<PageHeaderActions>
					<div className="order-last flex w-full items-center gap-2 sm:order-none sm:w-auto">
						<InputGroup
							variant="filled"
							className="h-10 min-w-0 flex-1 rounded-md sm:w-65 sm:flex-none"
						>
							<InputGroupAddon className="ps-3 text-foreground-secondary">
								<SearchIcon />
							</InputGroupAddon>
							<InputGroupInput
								ref={searchBox}
								type="search"
								value={typed}
								onChange={(event) => {
									setTyped(event.target.value);
									grid.current?.deselectAll();
								}}
								placeholder={t`Search projects`}
								aria-label={t`Search projects`}
								className="text-sm"
							/>
						</InputGroup>
						<ToggleGroup
							aria-label={t`View`}
							className="h-10 rounded-lg"
							value={[view]}
							onValueChange={([next]) => {
								if (next === "cards" || next === "table")
									useProjectsView.setState({ view: next });
							}}
						>
							<ToggleGroupItem
								value="cards"
								aria-label={t`Cards`}
								className="h-8.5 px-3.5 [&_svg]:size-3.5"
							>
								<LayoutGridIcon />
							</ToggleGroupItem>
							<ToggleGroupItem
								value="table"
								aria-label={t`Table`}
								className="h-8.5 px-3.5 [&_svg]:size-3.5"
							>
								<ListIcon />
							</ToggleGroupItem>
						</ToggleGroup>
					</div>
					{newProject}
				</PageHeaderActions>
			</PageHeader>
			<div
				className={cn(
					"mx-auto max-w-310 px-4",
					view === "table" ? "pb-28" : "pb-8",
				)}
			>
				{body}
			</div>
		</div>
	);
}

function ProjectsGrid({ children }: { children: ReactNode }) {
	return (
		<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
			{children}
		</div>
	);
}

function ProjectsEmpty({
	icon,
	title,
	description,
	children,
}: {
	icon: ReactNode;
	title: string;
	description: string;
	children: ReactNode;
}) {
	return (
		<Empty className="py-16">
			<EmptyHeader>
				<EmptyMedia
					variant="icon"
					className="size-10 border border-border-strong bg-card text-muted-foreground"
				>
					{icon}
				</EmptyMedia>
				<EmptyTitle>{title}</EmptyTitle>
				<EmptyDescription>{description}</EmptyDescription>
			</EmptyHeader>
			<EmptyContent>{children}</EmptyContent>
		</Empty>
	);
}
