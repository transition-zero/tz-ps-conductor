import { DotsThreeIcon, PlusIcon } from "@phosphor-icons/react";
import {
	useQuery,
	useSuspenseQueries,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useLocation, useParams } from "@tanstack/react-router";
import { cn } from "cn";
import { useState } from "react";
import { FrameworksTree } from "#/features/explorer/frameworks-tree";
import { NetworkNode } from "#/features/explorer/network-node";
import { ProjectsBoundary } from "#/features/explorer/projects-boundary";
import {
	TreeCount,
	TreeMessage,
	TreeToggle,
	useOpenWhen,
} from "#/features/explorer/tree";
import {
	NewNetworkDialog,
	type NewNetworkMode,
} from "#/features/networks/new-network-dialog";
import { DeleteProjectDialog } from "#/features/projects/delete-project-dialog";
import { NewProjectDialog } from "#/features/projects/new-project-dialog";
import { DeleteProjectItem } from "#/features/projects/project-actions";
import {
	FIRST_PROJECTS_PAGE,
	laterProjectPages,
} from "#/features/projects/project-pages";
import {
	isEmptyReservedProject,
	isReservedProject,
	projectLabel,
	RESERVED_PROJECT,
	reservedNetworksQueryOptions,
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
	const {
		project: current,
		name: currentNetwork,
		type: currentType,
	} = useParams({ strict: false });
	const { data: unassigned } = useQuery(reservedNetworksQueryOptions());
	const others = projects.filter((project) => !isReservedProject(project.name));
	const names = others.map((project) => project.name);
	const [creating, setCreating] = useState(false);

	return (
		<>
			<SidebarMenu>
				{(isEmptyReservedProject(unassigned)
					? names
					: [RESERVED_PROJECT, ...names]
				).map((name) => (
					<ProjectNode
						key={name}
						name={name}
						current={name === current}
						currentNetwork={name === current ? currentNetwork : undefined}
						currentType={name === current ? currentType : undefined}
					/>
				))}
				{others.length === 0 && (
					<li className="px-3 py-1">
						<p className="text-muted-foreground text-xs">No projects yet.</p>
					</li>
				)}
				<SidebarMenuItem>
					<SidebarMenuButton
						className="text-muted-foreground"
						onClick={() => setCreating(true)}
					>
						<PlusIcon />
						<span>New project</span>
					</SidebarMenuButton>
				</SidebarMenuItem>
			</SidebarMenu>
			<NewProjectDialog open={creating} onOpenChange={setCreating} />
		</>
	);
}

interface ProjectNodeProps {
	name: string;
	current: boolean;
	currentNetwork: string | undefined;
	currentType: string | undefined;
}

function ProjectNode({
	name,
	current,
	currentNetwork,
	currentType,
}: ProjectNodeProps) {
	const [open, setOpen] = useOpenWhen(current);
	const [menuOpen, setMenuOpen] = useState(false);
	const [creating, setCreating] = useState(false);
	const [creatingMode, setCreatingMode] = useState<NewNetworkMode>("empty");
	const [deleting, setDeleting] = useState(false);
	const networks = useQuery({
		...getListNetworksQueryOptions(name),
		enabled: open || menuOpen,
	});
	const label = projectLabel(name);
	const reserved = isReservedProject(name);

	return (
		<SidebarMenuItem>
			<div className="flex items-center gap-0.5">
				<TreeToggle open={open} onOpenChange={setOpen} label={label} />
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
					<TreeCount
						count={networks.data.items.length}
						one="network"
						className={cn(
							"px-2 group-focus-within/menu-item:invisible group-hover/menu-item:invisible",
							menuOpen && "invisible",
						)}
					/>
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
					<DropdownMenuItem
						onClick={() => {
							setCreatingMode("empty");
							setCreating(true);
						}}
					>
						New network
					</DropdownMenuItem>
					<DropdownMenuItem
						onClick={() => {
							setCreatingMode("load");
							setCreating(true);
						}}
					>
						Import network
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
				mode={creatingMode}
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
						<TreeMessage>Networks could not be loaded.</TreeMessage>
					)}
					{networks.data?.items.length === 0 && (
						<SidebarMenuSubItem>
							<SidebarMenuSubButton
								render={<button type="button" />}
								className="text-muted-foreground"
								onClick={() => {
									setCreatingMode("empty");
									setCreating(true);
								}}
							>
								<PlusIcon />
								<span>New network</span>
							</SidebarMenuSubButton>
						</SidebarMenuSubItem>
					)}
					{networks.data?.items.map((network) => (
						<NetworkNode
							key={network.name}
							project={name}
							network={network}
							current={network.name === currentNetwork}
							currentType={currentType}
						/>
					))}
				</SidebarMenuSub>
			)}
		</SidebarMenuItem>
	);
}
