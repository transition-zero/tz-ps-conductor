import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getRouteApi, Navigate } from "@tanstack/react-router";
import { getListProjectsQueryOptions } from "@tz-ps-composer/sdk/generated/projects/projects";
import { type ReactNode, useEffect, useId, useState } from "react";
import { ListPager } from "@/components/list-pager";
import {
	PageHeader,
	PageHeaderActions,
	PageHeaderTitle,
} from "@/components/page-header";
import { PROJECTS_PAGE_SIZE } from "@/features/projects/constants";
import { NewProjectDialog } from "@/features/projects/new-project-dialog";
import { ProjectCard } from "@/features/projects/project-card";
import type { ProjectsSearch } from "@/features/projects/utils";
import { problemOf } from "@/lib/errors";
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
	FolderIcon,
	FolderPlusIcon,
	SearchIcon,
} from "@/ui/icons";
import { Input } from "@/ui/input";
import { Skeleton } from "@/ui/skeleton";

const routeApi = getRouteApi("/_shell/projects/");
const PLACEHOLDERS = Array.from({ length: 6 }, (_, i) => `project-${i}`);

export const projectsQueryOptions = ({ search, page = 1 }: ProjectsSearch) =>
	getListProjectsQueryOptions(
		{
			search,
			sort: "-last_updated_at",
			limit: PROJECTS_PAGE_SIZE,
			offset: (page - 1) * PROJECTS_PAGE_SIZE,
		},
		{ query: { placeholderData: keepPreviousData, retryOnMount: false } },
	);

export function ProjectsPage() {
	const { t } = useLingui();
	const params = routeApi.useSearch();
	const navigate = routeApi.useNavigate();
	const { search, page = 1 } = params;
	const [typed, setTyped] = useState(search ?? "");
	const [shown, setShown] = useState(search);
	if (search !== shown) {
		setShown(search);
		if ((typed.trim() || undefined) !== search) setTyped(search ?? "");
	}
	const [creating, setCreating] = useState(false);
	const searchId = useId();
	const { data, error, isPlaceholderData, refetch } = useQuery(
		projectsQueryOptions(params),
	);

	useEffect(() => {
		const next = typed.trim() || undefined;
		if (next === search) return;
		const timer = setTimeout(
			() =>
				navigate({
					search: (prev) => ({ ...prev, search: next, page: undefined }),
					replace: true,
				}),
			150,
		);
		return () => clearTimeout(timer);
	}, [typed, search, navigate]);

	const clearSearch = () => {
		void navigate({
			search: (prev) => ({ ...prev, search: undefined, page: undefined }),
		});
	};

	const newProject = (
		<Button size="lg" onClick={() => setCreating(true)}>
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
				<Button variant="outline" onClick={() => void refetch()}>
					{t`Retry`}
				</Button>
			</ProjectsEmpty>
		);
	} else if (!data) {
		body = (
			<ProjectsGrid>
				{PLACEHOLDERS.map((key) => (
					<Skeleton key={key} className="min-h-29 rounded-xl" />
				))}
			</ProjectsGrid>
		);
	} else if (data.total > 0 && data.items.length === 0) {
		const last = Math.ceil(data.total / PROJECTS_PAGE_SIZE);
		body = isPlaceholderData ? null : (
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
				icon={<FolderIcon />}
				title={t`No projects yet`}
				description={t`A project holds your networks and their versions.`}
			>
				{newProject}
			</ProjectsEmpty>
		);
	} else {
		body = (
			<div className="flex flex-col gap-6">
				<ProjectsGrid>
					{data.items.map((project) => (
						<ProjectCard key={project.name} project={project} />
					))}
				</ProjectsGrid>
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
					<label
						htmlFor={searchId}
						className="order-last flex h-10 w-full cursor-text items-center gap-2.5 rounded-md bg-foreground/7 px-3 transition-colors focus-within:bg-foreground/10 hover:bg-foreground/10 sm:order-none sm:w-65"
					>
						<SearchIcon className="size-4 shrink-0 text-foreground-secondary" />
						<Input
							id={searchId}
							type="search"
							value={typed}
							onChange={(event) => setTyped(event.target.value)}
							placeholder={t`Search projects`}
							aria-label={t`Search projects`}
							className="h-full rounded-none border-0 bg-transparent p-0 text-sm hover:border-0 focus-visible:ring-0 dark:bg-transparent"
						/>
					</label>
					{newProject}
				</PageHeaderActions>
			</PageHeader>
			<div className="mx-auto max-w-7xl px-8 pb-8">{body}</div>
			<NewProjectDialog open={creating} onOpenChange={setCreating} />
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
