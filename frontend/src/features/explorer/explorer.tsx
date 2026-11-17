import { DotsThreeIcon, PlusIcon } from "@phosphor-icons/react";
import {
	useQuery,
	useSuspenseQueries,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { getListNetworksQueryOptions } from "@tz-ps-composer/sdk/generated/networks/networks";
import { getListProjectsSuspenseQueryOptions } from "@tz-ps-composer/sdk/generated/projects/projects";
import { cn } from "cn";
import { useRef, useState } from "react";
import { NetworkNode } from "#/features/explorer/network-node";
import { ProjectsBoundary } from "#/features/explorer/projects-boundary";
import {
	TREE_COUNT_ACTION,
	TreeCountActions,
	TreeMessage,
	TreeToggle,
	useOpenWhen,
	useScrollIntoViewWhenCurrent,
} from "#/features/explorer/tree";
import { WorkflowNodes } from "#/features/explorer/workflow-nodes";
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
	isReservedProject,
	projectLabel,
	reservedNetworksQueryOptions,
	shownProjectNames,
} from "#/features/projects/reserved-project";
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
	return (
		<ScrollArea className="min-h-0 flex-1">
			<nav aria-label="Projects" className="px-1 py-2">
				<ProjectsBoundary fallback={<ExplorerSkeleton />}>
					<ExplorerTree />
				</ProjectsBoundary>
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
	const {
		project: current,
		name: currentNetwork,
		type: currentType,
	} = useParams({ strict: false });
	const { data: unassigned } = useQuery(reservedNetworksQueryOptions());
	const names = shownProjectNames(
		projects.map((project) => project.name),
		unassigned,
		current,
	);
	const counts = new Map(
		projects.map((project) => [project.name, project.network_count]),
	);
	const [creating, setCreating] = useState(false);

	return (
		<>
			<SidebarMenu>
				{names.map((name) => (
					<ProjectNode
						key={name}
						name={name}
						networkCount={
							isReservedProject(name)
								? unassigned?.items.length
								: counts.get(name)
						}
						current={name === current}
						currentNetwork={name === current ? currentNetwork : undefined}
						currentType={name === current ? currentType : undefined}
					/>
				))}
				{names.every(isReservedProject) && (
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
	networkCount: number | undefined;
	current: boolean;
	currentNetwork: string | undefined;
	currentType: string | undefined;
}

function ProjectNode({
	name,
	networkCount,
	current,
	currentNetwork,
	currentType,
}: ProjectNodeProps) {
	const [open, setOpen] = useOpenWhen(current);
	const row = useRef<HTMLDivElement>(null);
	useScrollIntoViewWhenCurrent(row, current && currentNetwork === undefined);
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
	const count = networkCount ?? networks.data?.items.length;

	return (
		<SidebarMenuItem>
			<div ref={row} className="flex items-center gap-0.5">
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
				<TreeCountActions
					count={count}
					one="network"
					actions={
						<DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
							<DropdownMenuTrigger
								render={
									<SidebarMenuAction
										aria-label={`${label} actions`}
										className={TREE_COUNT_ACTION}
									/>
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
					}
				/>
			</div>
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
				<SidebarMenuSub className="ms-3 me-0 ps-0.5 pe-0">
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
					<WorkflowNodes project={name} />
				</SidebarMenuSub>
			)}
		</SidebarMenuItem>
	);
}
