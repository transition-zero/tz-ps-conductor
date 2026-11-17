import { PlusIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ComponentTypeSummary } from "@tz-ps-composer/sdk/generated/model/componentTypeSummary";
import type { Network } from "@tz-ps-composer/sdk/generated/model/network";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-composer/sdk/generated/registry/registry";
import { cn } from "cn";
import {
	type ReactElement,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
import { countsWithDraft, typeCounts } from "#/features/components/draft/draft";
import { useSeriesDraft } from "#/features/components/draft/store";
import { DraftDot } from "#/features/components/draft-dot";
import {
	useShownOlderVersion,
	versionSearch,
} from "#/features/components/older-version";
import { useDraft } from "#/features/components/use-draft";
import {
	TreeCount,
	TreeMessage,
	TreeToggle,
	useOpenWhen,
	useScrollIntoViewWhenCurrent,
} from "#/features/explorer/tree";
import {
	invalidateLanded,
	latestRunQueryOptions,
	recordStartedRun,
} from "#/features/networks/latest-run";
import { NetworkActions } from "#/features/networks/network-actions";
import { NetworkStatusDot } from "#/features/networks/network-status";
import { RunNetworkButton } from "#/features/networks/run-network";
import { isInFlight } from "#/features/runs/run-format";
import { plural } from "#/lib/format-number";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/ui/components/dropdown-menu";
import {
	SidebarMenuAction,
	SidebarMenuSkeleton,
	SidebarMenuSub,
	SidebarMenuSubButton,
	SidebarMenuSubItem,
} from "#/ui/components/sidebar";

interface NetworkNodeProps {
	project: string;
	network: Network;
	current: boolean;
	currentType: string | undefined;
}

export function NetworkNode({
	project,
	network,
	current,
	currentType,
}: NetworkNodeProps) {
	const { name } = network;
	const draft = useDraft(project, name);
	// The row's menu is the only export on screen while the page shows an older version, so
	// the menu must send that version and not the network list's latest.
	const shown = useShownOlderVersion(project, name, network.version_id);
	const total = Object.values(
		countsWithDraft(network.component_counts ?? {}, draft, network.version_id),
	).reduce((sum, count) => sum + count, 0);
	const [open, setOpen] = useOpenWhen(current ? currentType : undefined);
	const row = useRef<HTMLDivElement>(null);
	useScrollIntoViewWhenCurrent(row, current && currentType === undefined);
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(network.framework),
		enabled: open,
	});

	return (
		<SidebarMenuSubItem>
			<div ref={row} className="flex items-center gap-0.5 pe-7">
				<TreeToggle open={open} onOpenChange={setOpen} label={name} />
				<SidebarMenuSubButton
					isActive={current && currentType === undefined}
					className="h-auto min-h-7 min-w-0 flex-1 py-1 [&>span:last-child]:whitespace-normal!"
					render={
						<Link
							to="/projects/$project/networks/$name"
							params={{ project, name }}
							activeOptions={{ exact: true }}
						/>
					}
				>
					<span className="min-w-0 break-words">
						{name}
						{draft !== undefined && (
							<DraftDot className="ms-1.5 inline-block align-middle" />
						)}
					</span>
				</SidebarMenuSubButton>
				<span className="relative grid min-w-6 shrink-0 place-items-center ps-1">
					<AddComponentMenu
						project={project}
						network={network}
						trigger={
							<SidebarMenuAction
								aria-label={`Add component to ${name}`}
								className={cn(
									"peer top-1/2 end-auto start-1/2 -translate-x-1/2 -translate-y-1/2",
									REVEAL_ON_HOVER,
								)}
							/>
						}
					>
						<PlusIcon />
					</AddComponentMenu>
					<TreeCount
						count={total}
						one="component"
						className="group-focus-within/menu-sub-item:invisible group-hover/menu-sub-item:invisible peer-aria-expanded:invisible max-md:invisible"
					/>
				</span>
				<span className="grid size-6 shrink-0 place-items-center">
					<NetworkRunState project={project} network={network} />
				</span>
			</div>
			<NetworkActions
				network={
					shown === undefined ? network : { ...network, version_id: shown }
				}
				align="start"
				trigger={
					<SidebarMenuAction
						aria-label={`${name} actions`}
						className={cn("top-0.5", REVEAL_ON_HOVER)}
					/>
				}
			/>
			{open && (
				<SidebarMenuSub
					aria-label={`${name} types`}
					className="ms-6 me-0 border-s-0 px-0"
				>
					{types.isPending && <SidebarMenuSkeleton />}
					{types.isError && (
						<TreeMessage>Component types could not be loaded.</TreeMessage>
					)}
					{types.data !== undefined && (
						<TypeItems
							project={project}
							network={network}
							types={types.data.items}
							currentType={current ? currentType : undefined}
							counts={countsWithDraft(
								network.component_counts ?? {},
								draft,
								network.version_id,
							)}
							changed={draft === undefined ? NO_CHANGES : typeCounts(draft)}
						/>
					)}
				</SidebarMenuSub>
			)}
		</SidebarMenuSubItem>
	);
}

const REVEAL_ON_HOVER =
	"group-focus-within/menu-sub-item:opacity-100 group-hover/menu-sub-item:opacity-100 aria-expanded:opacity-100 md:opacity-0";

const NO_CHANGES: ReadonlyMap<string, number> = new Map();

// The latest run is read only once a run starts here, or while a read another page
// made shows one in flight, so a tree of many networks makes no request per row.
function NetworkRunState({
	project,
	network,
}: {
	project: string;
	network: Network;
}) {
	const queryClient = useQueryClient();
	const draft = useDraft(project, network.name);
	const draftLoading = useSeriesDraft(project, network.name) === undefined;
	const [started, setStarted] = useState(false);
	const latest = useQuery({
		...latestRunQueryOptions(project, network.name),
		enabled: (query) => started || isInFlight(query.state.data?.items[0]),
	}).data?.items[0];
	const flying = useRef(false);
	useEffect(() => {
		const before = flying.current;
		flying.current = isInFlight(latest);
		if (before && !flying.current) {
			void invalidateLanded(queryClient, project, network.name);
		}
	}, [latest, queryClient, project, network.name]);

	if (
		(draftLoading || (network.status !== "not_run" && draft === undefined)) &&
		!isInFlight(latest)
	) {
		return <NetworkStatusDot status={network.status} />;
	}
	return (
		<RunNetworkButton
			compact
			project={project}
			network={network}
			latest={latest}
			onStarted={(run) => {
				recordStartedRun(queryClient, project, network.name, run);
				setStarted(true);
			}}
		/>
	);
}

function AddComponentItem({
	project,
	network,
}: {
	project: string;
	network: Network;
}) {
	return (
		<SidebarMenuSubItem>
			<AddComponentMenu
				project={project}
				network={network}
				trigger={
					<SidebarMenuSubButton
						render={<button type="button" />}
						className="w-full text-muted-foreground"
					/>
				}
			>
				<PlusIcon />
				<span>Add component</span>
			</AddComponentMenu>
		</SidebarMenuSubItem>
	);
}

function AddComponentMenu({
	project,
	network,
	trigger,
	children,
}: {
	project: string;
	network: Network;
	trigger: ReactElement;
	children: ReactNode;
}) {
	const navigate = useNavigate();
	const [menuOpen, setMenuOpen] = useState(false);
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(network.framework),
		enabled: menuOpen,
	});
	return (
		<DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
			<DropdownMenuTrigger render={trigger}>{children}</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="max-h-96 min-w-48">
				{types.isPending && (
					<DropdownMenuItem disabled>Loading types…</DropdownMenuItem>
				)}
				{types.isError && (
					<DropdownMenuItem disabled>
						Component types could not be loaded.
					</DropdownMenuItem>
				)}
				{types.data?.items.map((type) => (
					<DropdownMenuItem
						key={type.url_token}
						onClick={() =>
							void navigate({
								to: "/projects/$project/networks/$name/components/$type",
								params: { project, name: network.name, type: type.url_token },
								search: { add: true },
							})
						}
					>
						{type.component_type}
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function TypeItems({
	project,
	network,
	types,
	currentType,
	counts,
	changed,
}: {
	project: string;
	network: Network;
	types: ComponentTypeSummary[];
	currentType: string | undefined;
	counts: Readonly<Record<string, number>>;
	changed: ReadonlyMap<string, number>;
}) {
	const [unfolded, setUnfolded] = useState(false);
	const older = useShownOlderVersion(project, network.name, network.version_id);
	const countOf = (type: ComponentTypeSummary) => counts[type.url_token] ?? 0;
	const unused = types.filter(
		(type) =>
			countOf(type) === 0 &&
			type.url_token !== currentType &&
			!changed.has(type.url_token),
	);
	const folded = unfolded ? [] : unused;
	const listed = types.filter((type) => !folded.includes(type));

	return (
		<>
			{listed.length === 0 && (
				<AddComponentItem project={project} network={network} />
			)}
			{listed.map((type) => (
				<TypeItem
					key={type.url_token}
					project={project}
					network={network}
					type={type}
					active={type.url_token === currentType}
					older={older}
					changed={changed.has(type.url_token)}
					count={countOf(type)}
				/>
			))}
			{listed.length > 0 && folded.length > 0 && (
				<SidebarMenuSubItem>
					<button
						type="button"
						onClick={() => setUnfolded(true)}
						className="px-2 py-1 text-muted-foreground text-xs hover:text-foreground"
					>
						+ {plural(folded.length, "empty type")}
					</button>
				</SidebarMenuSubItem>
			)}
			{unfolded && unused.length > 0 && (
				<SidebarMenuSubItem>
					<button
						type="button"
						onClick={() => setUnfolded(false)}
						className="px-2 py-1 text-muted-foreground text-xs hover:text-foreground"
					>
						- hide empty types
					</button>
				</SidebarMenuSubItem>
			)}
		</>
	);
}

function TypeItem({
	project,
	network,
	type,
	active,
	older,
	changed,
	count,
}: {
	project: string;
	network: Network;
	type: ComponentTypeSummary;
	active: boolean;
	older: ReturnType<typeof useShownOlderVersion>;
	changed: boolean;
	count: number;
}) {
	const item = useRef<HTMLLIElement>(null);
	useScrollIntoViewWhenCurrent(item, active);
	return (
		<SidebarMenuSubItem ref={item}>
			<SidebarMenuSubButton
				isActive={active}
				className="justify-between"
				render={
					<Link
						to="/projects/$project/networks/$name/components/$type"
						params={{ project, name: network.name, type: type.url_token }}
						search={versionSearch(older)}
					/>
				}
			>
				<span className="flex min-w-0 items-center gap-1.5">
					<span className="truncate">{type.component_type}</span>
					{changed && <DraftDot />}
				</span>
				<TreeCount count={count} one="component" />
			</SidebarMenuSubButton>
		</SidebarMenuSubItem>
	);
}
