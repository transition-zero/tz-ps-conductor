import { CaretRightIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { cn } from "cn";
import { useEffect, useState } from "react";
import type { Framework } from "#/sdk/generated/model/framework";
import {
	getListFrameworkComponentTypesQueryOptions,
	getListFrameworksQueryOptions,
} from "#/sdk/generated/registry/registry";
import {
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarMenuSkeleton,
	SidebarMenuSub,
	SidebarMenuSubButton,
	SidebarMenuSubItem,
} from "#/ui/components/sidebar";

export function FrameworksTree() {
	const frameworks = useQuery(getListFrameworksQueryOptions());
	const { framework: current, type: currentType } = useParams({
		strict: false,
	});

	if (frameworks.isPending) {
		return (
			<output aria-label="Loading frameworks" className="block">
				<SidebarMenuSkeleton />
				<SidebarMenuSkeleton />
			</output>
		);
	}
	if (frameworks.isError) {
		return (
			<p className="px-2 py-1 text-muted-foreground text-xs">
				Frameworks could not be loaded.
			</p>
		);
	}
	return (
		<SidebarMenu>
			{frameworks.data.items.map((framework) => (
				<FrameworkNode
					key={framework.name}
					framework={framework}
					current={framework.name === current}
					currentType={framework.name === current ? currentType : undefined}
				/>
			))}
		</SidebarMenu>
	);
}

interface FrameworkNodeProps {
	framework: Framework;
	current: boolean;
	currentType: string | undefined;
}

function FrameworkNode({
	framework,
	current,
	currentType,
}: FrameworkNodeProps) {
	const { name, component_type_count: count } = framework;
	const [open, setOpen] = useState(current);
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(name),
		enabled: open,
	});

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
					aria-label={`${open ? "Collapse" : "Expand"} ${name}`}
					onClick={() => setOpen(!open)}
					className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-sidebar-accent"
				>
					<CaretRightIcon
						className={cn("size-3 transition-transform", open && "rotate-90")}
					/>
				</button>
				<SidebarMenuButton
					isActive={current && currentType === undefined}
					render={
						<Link
							to="/frameworks/$framework"
							params={{ framework: name }}
							activeOptions={{ exact: true }}
						/>
					}
				>
					<span>{name}</span>
				</SidebarMenuButton>
				<span className="px-2 text-muted-foreground text-xs tabular-nums">
					{count}
					<span className="sr-only">
						{count === 1 ? " component type" : " component types"}
					</span>
				</span>
			</div>
			{open && (
				<SidebarMenuSub className="ms-6 me-0">
					{types.isPending && <SidebarMenuSkeleton />}
					{types.isError && (
						<li className="px-2 py-1 text-muted-foreground text-xs">
							Component types could not be loaded.
						</li>
					)}
					{types.data?.items.map((type) => (
						<SidebarMenuSubItem key={type.url_token}>
							<SidebarMenuSubButton
								isActive={type.url_token === currentType}
								render={
									<Link
										to="/frameworks/$framework/component-types/$type"
										params={{ framework: name, type: type.url_token }}
									/>
								}
							>
								<span>{type.component_type}</span>
							</SidebarMenuSubButton>
						</SidebarMenuSubItem>
					))}
				</SidebarMenuSub>
			)}
		</SidebarMenuItem>
	);
}
