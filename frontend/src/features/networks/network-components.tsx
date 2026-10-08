import { PlusIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useId } from "react";
import { formatCount } from "#/lib/format-number";
import type { Network } from "#/sdk/generated/model/network";
import { getListFrameworkComponentTypesQueryOptions } from "#/sdk/generated/registry/registry";
import { Button } from "#/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/ui/components/dropdown-menu";
import { Skeleton } from "#/ui/components/skeleton";

export function NetworkComponents({ network }: { network: Network }) {
	const heading = useId();
	const navigate = useNavigate();
	const types = useQuery(
		getListFrameworkComponentTypesQueryOptions(network.framework),
	);
	const counts = network.component_counts ?? {};
	const held =
		types.data?.items.filter((type) => (counts[type.url_token] ?? 0) > 0) ?? [];

	const add = (type: string) =>
		void navigate({
			to: "/projects/$project/networks/$name/components/$type",
			params: { project: network.project, name: network.name, type },
			search: { add: true },
		});

	return (
		<section aria-labelledby={heading} className="flex flex-col gap-2">
			<div className="flex items-center gap-3">
				<h2 id={heading} className="font-medium">
					Components
				</h2>
				{types.data !== undefined && (
					<DropdownMenu>
						<DropdownMenuTrigger
							render={<Button variant="outline" size="sm" />}
						>
							<PlusIcon data-icon="inline-start" />
							Add component
						</DropdownMenuTrigger>
						<DropdownMenuContent align="start" className="max-h-96 min-w-48">
							{types.data.items.map((type) => (
								<DropdownMenuItem
									key={type.url_token}
									onClick={() => add(type.url_token)}
								>
									{type.component_type}
								</DropdownMenuItem>
							))}
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</div>
			{types.isPending ? (
				<Skeleton className="h-4 w-40" />
			) : types.isError ? (
				<p className="text-muted-foreground text-sm">
					Could not read the framework's component types.
				</p>
			) : held.length === 0 ? (
				<p className="text-muted-foreground text-sm">No components yet.</p>
			) : (
				<ul className="grid w-fit grid-cols-[auto_auto] gap-x-6 gap-y-1 text-sm">
					{held.map((type) => (
						<li
							key={type.url_token}
							className="col-span-2 grid grid-cols-subgrid"
						>
							<Link
								to="/projects/$project/networks/$name/components/$type"
								params={{
									project: network.project,
									name: network.name,
									type: type.url_token,
								}}
								className="col-span-2 grid grid-cols-subgrid text-primary hover:underline dark:text-foreground"
							>
								<span>{type.component_type}</span>
								<span className="text-end text-muted-foreground tabular-nums">
									{formatCount(counts[type.url_token] ?? 0)}
								</span>
							</Link>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
