import { CaretRightIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { useEffect, useState } from "react";
import { NetworkActions } from "#/features/networks/network-actions";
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
			<div className="flex items-center gap-0.5">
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
					className="min-w-0 flex-1 pe-7"
					render={
						<Link
							to="/projects/$project/networks/$name"
							params={{ project, name }}
							activeOptions={{ exact: true }}
						/>
					}
				>
					<span>{name}</span>
				</SidebarMenuSubButton>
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
						/>
					)}
				</SidebarMenuSub>
			)}
		</SidebarMenuSubItem>
	);
}

function TypeItems({
	project,
	network,
	types,
	currentType,
}: {
	project: string;
	network: Network;
	types: ComponentTypeSummary[];
	currentType: string | undefined;
}) {
	const [unfolded, setUnfolded] = useState(false);
	const counts = network.component_counts ?? {};
	const countOf = (type: ComponentTypeSummary) => counts[type.url_token] ?? 0;
	const folded = unfolded
		? []
		: types.filter(
				(type) => countOf(type) === 0 && type.url_token !== currentType,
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
							<span>{type.component_type}</span>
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
