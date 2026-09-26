import { useSuspenseQueries, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { Suspense } from "react";
import {
	FIRST_PROJECTS_PAGE,
	laterProjectPages,
} from "#/features/projects/project-pages";
import {
	isReservedProject,
	projectLabel,
	RESERVED_PROJECT,
} from "#/features/projects/reserved-project";
import { getListProjectsSuspenseQueryOptions } from "#/sdk/generated/projects/projects";
import { ScrollArea } from "#/ui/components/scroll-area";
import {
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarMenuSkeleton,
} from "#/ui/components/sidebar";

export function Explorer() {
	return (
		<ScrollArea className="min-h-0 flex-1">
			<nav aria-label="Projects" className="px-1 py-2">
				<Suspense fallback={<ExplorerSkeleton />}>
					<ExplorerTree />
				</Suspense>
			</nav>
		</ScrollArea>
	);
}

const SKELETON_ROWS = ["one", "two", "three", "four", "five"];

function ExplorerSkeleton() {
	return (
		<output aria-label="Loading projects" className="block">
			{SKELETON_ROWS.map((row) => (
				<SidebarMenuSkeleton key={row} />
			))}
		</output>
	);
}

function ExplorerTree() {
	const { data: first } = useSuspenseQuery(
		getListProjectsSuspenseQueryOptions(FIRST_PROJECTS_PAGE),
	);
	const projects = useSuspenseQueries(laterProjectPages(first));
	const others = projects.filter((project) => !isReservedProject(project.name));

	return (
		<>
			<SidebarMenu>
				{[RESERVED_PROJECT, ...others.map((project) => project.name)].map(
					(name) => (
						<ProjectNode key={name} name={name} />
					),
				)}
			</SidebarMenu>
			{others.length === 0 && (
				<p className="px-3 py-2 text-muted-foreground text-xs">
					No projects yet.
				</p>
			)}
		</>
	);
}

function ProjectNode({ name }: { name: string }) {
	return (
		<SidebarMenuItem>
			<SidebarMenuButton
				className={cn(
					isReservedProject(name) && "text-muted-foreground italic",
				)}
				render={<Link to="/projects/$project" params={{ project: name }} />}
			>
				<span>{projectLabel(name)}</span>
			</SidebarMenuButton>
		</SidebarMenuItem>
	);
}
