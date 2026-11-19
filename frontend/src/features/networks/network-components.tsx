import { PlusIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkSeriesIndex } from "@tz-ps-conductor/sdk/generated/model/networkSeriesIndex";
import { getGetNetworkSeriesIndexQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { countsWithDraft, typeCounts } from "#/features/components/draft/draft";
import { DraftDot } from "#/features/components/draft-dot";
import { useDraft } from "#/features/components/use-draft";
import { formatCount, plural } from "#/lib/format-number";
import { Button } from "#/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/ui/components/dropdown-menu";
import { PageSection } from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";

export function seriesCount(
	index: NetworkSeriesIndex,
	urlToken?: string,
): number {
	const types =
		urlToken === undefined
			? Object.values(index.series)
			: [index.series[urlToken] ?? {}];
	let count = 0;
	for (const attributes of types) {
		for (const components of Object.values(attributes)) {
			count += Object.keys(components).length;
		}
	}
	return count;
}

function SeriesCount({
	count,
	isPending,
}: {
	count: number | undefined;
	isPending: boolean;
}) {
	if (isPending) {
		return <Skeleton className="h-4 w-16" />;
	}
	return (
		<span className="text-muted-foreground text-xs">
			{count === undefined
				? "Series unavailable"
				: count === 0
					? "No series"
					: plural(count, "series", "series")}
		</span>
	);
}

export function NetworkComponents({ network }: { network: Network }) {
	const navigate = useNavigate();
	const types = useQuery(
		getListFrameworkComponentTypesQueryOptions(network.framework),
	);
	const index = useQuery(
		getGetNetworkSeriesIndexQueryOptions(network.project, network.name),
	);
	const draft = useDraft(network.project, network.name);
	const counts = countsWithDraft(
		network.component_counts ?? {},
		draft,
		network.version_id,
	);
	const changed = draft === undefined ? undefined : typeCounts(draft);
	const held = (types.data?.items ?? []).filter(
		(type) => (counts[type.url_token] ?? 0) > 0 || changed?.has(type.url_token),
	);

	const add = (type: string) =>
		void navigate({
			to: "/projects/$project/networks/$name/components/$type",
			params: { project: network.project, name: network.name, type },
			search: { add: true },
		});

	return (
		<PageSection
			title="Components"
			actions={
				types.data !== undefined && (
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
				)
			}
		>
			{types.isPending ? (
				<Skeleton className="h-4 w-40" />
			) : types.isError ? (
				<p className="text-muted-foreground text-sm">
					Could not read the framework's component types.
				</p>
			) : held.length === 0 ? (
				<p className="text-muted-foreground text-sm">No components yet.</p>
			) : (
				<ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3 text-sm">
					{held.map((type) => (
						<li key={type.url_token}>
							<Link
								to="/projects/$project/networks/$name/components/$type"
								params={{
									project: network.project,
									name: network.name,
									type: type.url_token,
								}}
								className="flex h-full flex-col gap-0.5 rounded-lg border p-3 transition-colors hover:border-foreground/30 hover:bg-muted/40"
							>
								<span className="flex items-center gap-1.5 text-foreground">
									{type.component_type}
									{changed?.has(type.url_token) && <DraftDot />}
								</span>
								<span className="font-semibold text-2xl tabular-nums">
									{formatCount(counts[type.url_token] ?? 0)}
								</span>
								<SeriesCount
									count={
										index.data === undefined
											? undefined
											: seriesCount(index.data, type.url_token)
									}
									isPending={index.isPending}
								/>
							</Link>
						</li>
					))}
				</ul>
			)}
		</PageSection>
	);
}
