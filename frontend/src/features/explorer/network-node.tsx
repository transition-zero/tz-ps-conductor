import { CaretRightIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { useEffect, useRef, useState } from "react";
import { typeCounts } from "#/features/components/draft/draft";
import { useDraft } from "#/features/components/use-draft";
import {
	invalidateLanded,
	latestRunQueryOptions,
} from "#/features/networks/latest-run";
import { NetworkActions } from "#/features/networks/network-actions";
import { StatusDot } from "#/features/networks/network-status";
import { RunNetworkButton } from "#/features/networks/run-network";
import { isInFlight } from "#/features/runs/run-format";
import type { ComponentTypeSummary } from "#/sdk/generated/model/componentTypeSummary";
import type { Network } from "#/sdk/generated/model/network";
import { getListFrameworkComponentTypesQueryOptions } from "#/sdk/generated/registry/registry";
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
	const total = Object.values(network.component_counts ?? {}).reduce(
		(sum, count) => sum + count,
		0,
	);
	const [open, setOpen] = useState(current && currentType !== undefined);
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(network.framework),
		enabled: open,
	});

	useEffect(() => {
		if (current && currentType !== undefined) {
			setOpen(true);
		}
	}, [current, currentType]);

	return (
		<SidebarMenuSubItem>
			<div className="flex items-center gap-0.5 pe-7">
				<button
					type="button"
					aria-expanded={open}
					aria-label={`${open ? "Collapse" : "Expand"} ${name}`}
					onClick={() => setOpen(!open)}
					className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-sidebar-accent"
				>
					<CaretRightIcon
						className={cn("size-3 transition-transform", open && "rotate-90")}
					/>
				</button>
				<SidebarMenuSubButton
					isActive={current && currentType === undefined}
					className="min-w-0 flex-1"
					render={
						<Link
							to="/projects/$project/networks/$name"
							params={{ project, name }}
							activeOptions={{ exact: true }}
						/>
					}
				>
					<span className="truncate">{name}</span>
					{draft !== undefined && <DraftDot />}
				</SidebarMenuSubButton>
				<span className="shrink-0 ps-1 text-muted-foreground text-xs tabular-nums">
					{COUNT.format(total)}
					<span className="sr-only">
						{total === 1 ? " component" : " components"}
					</span>
				</span>
				<span className="grid size-6 shrink-0 place-items-center">
					<NetworkRunState project={project} network={network} />
				</span>
			</div>
			<NetworkActions
				project={project}
				name={name}
				align="start"
				trigger={
					<SidebarMenuAction
						aria-label={`${name} actions`}
						className="top-1 group-focus-within/menu-sub-item:opacity-100 group-hover/menu-sub-item:opacity-100 aria-expanded:opacity-100 md:opacity-0"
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
						<li className="px-2 py-1 text-muted-foreground text-xs">
							Component types could not be loaded.
						</li>
					)}
					{types.data !== undefined && (
						<TypeItems
							project={project}
							network={network}
							types={types.data.items}
							currentType={current ? currentType : undefined}
							changed={draft === undefined ? NO_CHANGES : typeCounts(draft)}
						/>
					)}
				</SidebarMenuSub>
			)}
		</SidebarMenuSubItem>
	);
}

const NO_CHANGES: ReadonlyMap<string, number> = new Map();

const COUNT = new Intl.NumberFormat("en-GB");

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
	const [started, setStarted] = useState(false);
	const options = latestRunQueryOptions(project, network.name);
	const latest = useQuery({
		...options,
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
		network.status !== "not_run" &&
		draft === undefined &&
		!isInFlight(latest)
	) {
		return <StatusDot status={network.status} />;
	}
	return (
		<RunNetworkButton
			compact
			project={project}
			network={network}
			latest={latest}
			onStarted={(run) => {
				queryClient.setQueryData(options.queryKey, (page) => ({
					items: [run],
					total: (page?.total ?? 0) + 1,
					limit: page?.limit ?? 1,
					offset: 0,
				}));
				setStarted(true);
			}}
		/>
	);
}

function DraftDot() {
	return (
		<>
			<span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
			<span className="sr-only">, unsaved changes</span>
		</>
	);
}

function TypeItems({
	project,
	network,
	types,
	currentType,
	changed,
}: {
	project: string;
	network: Network;
	types: ComponentTypeSummary[];
	currentType: string | undefined;
	changed: ReadonlyMap<string, number>;
}) {
	const [unfolded, setUnfolded] = useState(false);
	const counts = network.component_counts ?? {};
	const countOf = (type: ComponentTypeSummary) => counts[type.url_token] ?? 0;
	const folded = unfolded
		? []
		: types.filter(
				(type) =>
					countOf(type) === 0 &&
					type.url_token !== currentType &&
					!changed.has(type.url_token),
			);
	const listed = types.filter((type) => !folded.includes(type));

	return (
		<>
			{listed.map((type) => {
				const count = countOf(type);
				return (
					<SidebarMenuSubItem key={type.url_token}>
						<SidebarMenuSubButton
							isActive={type.url_token === currentType}
							className="justify-between"
							render={
								<Link
									to="/projects/$project/networks/$name/components/$type"
									params={{
										project,
										name: network.name,
										type: type.url_token,
									}}
								/>
							}
						>
							<span className="flex min-w-0 items-center gap-1.5">
								<span className="truncate">{type.component_type}</span>
								{changed.has(type.url_token) && <DraftDot />}
							</span>
							<span className="text-muted-foreground text-xs tabular-nums">
								{count}
								<span className="sr-only">
									{count === 1 ? " component" : " components"}
								</span>
							</span>
						</SidebarMenuSubButton>
					</SidebarMenuSubItem>
				);
			})}
			{folded.length > 0 && (
				<SidebarMenuSubItem>
					<button
						type="button"
						onClick={() => setUnfolded(true)}
						className="px-2 py-1 text-muted-foreground text-xs hover:text-foreground"
					>
						+ {folded.length} empty {folded.length === 1 ? "type" : "types"}
					</button>
				</SidebarMenuSubItem>
			)}
		</>
	);
}
