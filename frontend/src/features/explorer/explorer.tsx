import { CaretRightIcon, DotsThreeIcon } from "@phosphor-icons/react";
import {
	useQuery,
	useSuspenseQueries,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useLocation, useParams } from "@tanstack/react-router";
import { cn } from "cn";
import { useEffect, useState } from "react";
import { FrameworksTree } from "#/features/explorer/frameworks-tree";
import { ProjectsBoundary } from "#/features/explorer/projects-boundary";
import { NetworkActions } from "#/features/networks/network-actions";
import { NewNetworkDialog } from "#/features/networks/new-network-dialog";
import { DeleteProjectDialog } from "#/features/projects/delete-project-dialog";
import { NewProjectButton } from "#/features/projects/new-project-dialog";
import { DeleteProjectItem } from "#/features/projects/project-actions";
import {
	FIRST_PROJECTS_PAGE,
	laterProjectPages,
} from "#/features/projects/project-pages";
import {
	isReservedProject,
	projectLabel,
	RESERVED_PROJECT,
} from "#/features/projects/reserved-project";
import { sectionOf } from "#/features/shell/section";
import { getListNetworksQueryOptions } from "#/sdk/generated/networks/networks";
import { getListProjectsSuspenseQueryOptions } from "#/sdk/generated/projects/projects";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/ui/components/dropdown-menu";
import { ScrollArea } from "#/ui/components/scroll-area";
import {
	SidebarMenu,
	SidebarMenuAction,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarMenuSkeleton,
	SidebarMenuSub,
	SidebarMenuSubButton,
	SidebarMenuSubItem,
} from "#/ui/components/sidebar";

export function Explorer() {
	const section = sectionOf(useLocation({ select: (l) => l.pathname }));

	return (
		<ScrollArea className="min-h-0 flex-1">
			{section === "frameworks" ? (
				<nav aria-label="Frameworks" className="px-1 py-2">
					<FrameworksTree />
				</nav>
			) : (
				<nav aria-label="Projects" className="px-1 py-2">
					<ProjectsBoundary fallback={<ExplorerSkeleton />}>
						<ExplorerTree />
					</ProjectsBoundary>
				</nav>
			)}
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
	const { project: current, name: currentNetwork } = useParams({
		strict: false,
	});
	const others = projects.filter((project) => !isReservedProject(project.name));

	return (
		<>
			<SidebarMenu>
				{[RESERVED_PROJECT, ...others.map((project) => project.name)].map(
					(name) => (
						<ProjectNode
							key={name}
							name={name}
							current={name === current}
							currentNetwork={name === current ? currentNetwork : undefined}
						/>
					),
				)}
			</SidebarMenu>
			{others.length === 0 && (
				<div className="flex flex-col gap-2 px-3 py-2">
					<p className="text-muted-foreground text-xs">No projects yet.</p>
					<NewProjectButton size="default" />
				</div>
			)}
		</>
	);
}

interface ProjectNodeProps {
	name: string;
	current: boolean;
	currentNetwork: string | undefined;
}

function ProjectNode({ name, current, currentNetwork }: ProjectNodeProps) {
	const [open, setOpen] = useState(current);
	const [menuOpen, setMenuOpen] = useState(false);
	const [creating, setCreating] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const networks = useQuery({
		...getListNetworksQueryOptions(name),
		enabled: open || menuOpen,
	});
	const label = projectLabel(name);
	const reserved = isReservedProject(name);

	useEffect(() => {
		if (current) {
			setOpen(true);
		}
	}, [current]);

	return (
		<SidebarMenuItem>
			<div className="flex items-center gap-0.5">
				<button
					type="button"
					aria-expanded={open}
					aria-label={`${open ? "Collapse" : "Expand"} ${label}`}
					onClick={() => setOpen(!open)}
					className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-sidebar-accent"
				>
					<CaretRightIcon
						className={cn("size-3 transition-transform", open && "rotate-90")}
					/>
				</button>
				<SidebarMenuButton
					isActive={current && currentNetwork === undefined}
					onContextMenu={(event) => {
						event.preventDefault();
						setMenuOpen(true);
					}}
					className={cn(reserved && "text-muted-foreground italic")}
					render={
						<Link
							to="/projects/$project"
							params={{ project: name }}
							activeOptions={{ exact: true }}
						/>
					}
				>
					<span>{label}</span>
				</SidebarMenuButton>
				{networks.data && (
					<span
						className={cn(
							"px-2 text-muted-foreground text-xs tabular-nums group-focus-within/menu-item:invisible group-hover/menu-item:invisible",
							menuOpen && "invisible",
						)}
					>
						{networks.data.items.length}
						<span className="sr-only">
							{networks.data.items.length === 1 ? " network" : " networks"}
						</span>
					</span>
				)}
			</div>
			<DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
				<DropdownMenuTrigger
					render={
						<SidebarMenuAction showOnHover aria-label={`${label} actions`} />
					}
				>
					<DotsThreeIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" className="min-w-48">
					<DropdownMenuItem onClick={() => setCreating(true)}>
						New network
					</DropdownMenuItem>
					{!reserved && (
						<DeleteProjectItem
							project={name}
							networkCount={networks.data?.items.length}
							onSelect={() => setDeleting(true)}
						/>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			<NewNetworkDialog
				project={name}
				open={creating}
				onOpenChange={setCreating}
			/>
			{!reserved && (
				<DeleteProjectDialog
					project={name}
					networkCount={networks.data?.items.length}
					open={deleting}
					onOpenChange={setDeleting}
				/>
			)}
			{open && (
				<SidebarMenuSub className="ms-6 me-0">
					{networks.isPending && <SidebarMenuSkeleton />}
					{networks.isError && (
						<li className="px-2 py-1 text-muted-foreground text-xs">
							Networks could not be loaded.
						</li>
					)}
					{networks.data?.items.length === 0 && (
						<li className="px-2 py-1 text-muted-foreground text-xs">
							No networks.
						</li>
					)}
					{networks.data?.items.map((network) => (
						<SidebarMenuSubItem key={network.name}>
							<SidebarMenuSubButton
								isActive={network.name === currentNetwork}
								className="pe-7"
								render={
									<Link
										to="/projects/$project/networks/$name"
										params={{ project: name, name: network.name }}
									/>
								}
							>
								<span>{network.name}</span>
							</SidebarMenuSubButton>
							<NetworkActions
								project={name}
								name={network.name}
								align="start"
								trigger={
									<SidebarMenuAction
										aria-label={`${network.name} actions`}
										className="top-1 group-focus-within/menu-sub-item:opacity-100 group-hover/menu-sub-item:opacity-100 aria-expanded:opacity-100 md:opacity-0"
									/>
								}
							/>
						</SidebarMenuSubItem>
					))}
				</SidebarMenuSub>
			)}
		</SidebarMenuItem>
	);
}
