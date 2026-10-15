import { type QueryClient, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { Fragment, type ReactNode } from "react";
import { ComponentVersionGrid } from "#/features/components/component-version-grid";
import { componentRowsQueryOptions } from "#/features/components/rows/component-rows";
import { heldTypes } from "#/features/components/type-label";
import { formatCount } from "#/lib/format-number";
import type { ComponentTypeSummaryPage } from "#/sdk/generated/model/componentTypeSummaryPage";
import type { Network } from "#/sdk/generated/model/network";
import type { Run } from "#/sdk/generated/model/run";
import {
	getGetNetworkResultsQueryOptions,
	getGetNetworkSeriesIndexSuspenseQueryOptions,
	getGetNetworkSuspenseQueryOptions,
} from "#/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeSuspenseQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
	getListFrameworkComponentTypesSuspenseQueryOptions,
} from "#/sdk/generated/registry/registry";
import { SectionLabel } from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";
import { type Solved, solvedNetworkQueryOptions } from "./solved";

function solvedTypes(
	network: Network,
	types: ComponentTypeSummaryPage,
	type: string | undefined,
) {
	const counts = network.component_counts ?? {};
	const held = heldTypes(types.items, counts);
	const current =
		held.find((item) => item.url_token === type)?.url_token ??
		held[0]?.url_token;
	return { held, current };
}

export async function prefetchRunResults(
	queryClient: QueryClient,
	solved: Solved,
	type: string | undefined,
): Promise<void> {
	const network = await queryClient.ensureQueryData(
		getGetNetworkSuspenseQueryOptions(solved.project, solved.network, {
			version: solved.version,
		}),
	);
	const types = await queryClient.ensureQueryData(
		getListFrameworkComponentTypesSuspenseQueryOptions(network.framework),
	);
	const { current } = solvedTypes(network, types, type);
	if (current === undefined) {
		return;
	}
	await Promise.all([
		queryClient.ensureQueryData(
			getGetFrameworkComponentTypeSuspenseQueryOptions(
				network.framework,
				current,
			),
		),
		queryClient.ensureQueryData(
			componentRowsQueryOptions(
				solved.project,
				solved.network,
				current,
				solved.version,
			),
		),
		// Not ensure: a version without results answers 404, and the grid shows its
		// components without outputs.
		queryClient.prefetchQuery(
			getGetNetworkResultsQueryOptions(solved.project, solved.network, {
				version: solved.version,
			}),
		),
		queryClient.ensureQueryData(
			getGetNetworkSeriesIndexSuspenseQueryOptions(
				solved.project,
				solved.network,
				{
					version: solved.version,
				},
			),
		),
	]);
}

export function TypeRail({
	run,
	solved,
	type,
}: {
	run: Run;
	solved: Solved;
	type: string | undefined;
}) {
	return (
		<VersionTypeRail
			version={solved}
			type={type}
			label="Solved components"
			summary="Read-only · outputs highlighted"
			typeLink={(urlToken, props) => (
				<Link
					to="/runs/$id"
					params={{ id: run.id }}
					search={(previous) => ({ ...previous, type: urlToken })}
					{...props}
				/>
			)}
		/>
	);
}

interface TypeLinkProps {
	"aria-current": "page" | undefined;
	className: string;
	children: ReactNode;
}

// The types one version holds, each opening its components read-only at that version.
export function VersionTypeRail({
	version,
	type,
	label,
	summary,
	typeLink,
}: {
	version: Solved;
	type: string | undefined;
	label: string;
	summary: string;
	typeLink: (urlToken: string, props: TypeLinkProps) => ReactNode;
}) {
	const network = useQuery(solvedNetworkQueryOptions(version));
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(
			network.data?.framework ?? "",
		),
		enabled: network.data !== undefined,
	});
	if (network.isError || types.isError) {
		return (
			<p className="p-4 text-muted-foreground text-sm">
				Could not read the network at this version.
			</p>
		);
	}
	if (network.data === undefined || types.data === undefined) {
		return <Skeleton className="m-4 h-60" />;
	}
	const counts = network.data.component_counts ?? {};
	const { held, current } = solvedTypes(network.data, types.data, type);
	return (
		<div className="grid min-h-96 flex-1 grid-cols-[12rem_1fr] overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
			<nav
				aria-label={label}
				className="flex flex-col gap-0.5 overflow-auto border-e p-2 text-sm"
			>
				<SectionLabel className="px-2 py-1">{label}</SectionLabel>
				{held.map((item) => (
					<Fragment key={item.url_token}>
						{typeLink(item.url_token, {
							"aria-current": item.url_token === current ? "page" : undefined,
							className: cn(
								"flex items-center justify-between rounded-md px-2 py-1 hover:bg-foreground/5",
								item.url_token === current &&
									"bg-foreground/[0.07] font-medium",
							),
							children: (
								<>
									<span>{item.component_type}</span>
									<span className="text-muted-foreground text-xs tabular-nums">
										{formatCount(counts[item.url_token] ?? 0)}
									</span>
								</>
							),
						})}
					</Fragment>
				))}
			</nav>
			<div className="flex min-h-0 min-w-0 flex-col p-2">
				{current === undefined ? (
					<p className="p-2 text-muted-foreground text-sm">
						This version holds no components.
					</p>
				) : (
					<ComponentVersionGrid
						key={current}
						project={version.project}
						network={version.network}
						framework={network.data.framework}
						version={version.version}
						type={current}
						summary={summary}
					/>
				)}
			</div>
		</div>
	);
}
