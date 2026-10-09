import { DownloadSimpleIcon } from "@phosphor-icons/react";
import { type QueryClient, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { ComponentVersionGrid } from "#/features/components/component-version-grid";
import { componentRowsQueryOptions } from "#/features/components/rows/component-rows";
import { heldTypes } from "#/features/components/type-label";
import { readProblem } from "#/features/forms/problem";
import { findVersion, versionLabel } from "#/features/versions/version-label";
import { formatCount } from "#/lib/format-number";
import type { ComponentTypeSummaryPage } from "#/sdk/generated/model/componentTypeSummaryPage";
import type { Network } from "#/sdk/generated/model/network";
import type { NetworkVersion } from "#/sdk/generated/model/networkVersion";
import type { Run } from "#/sdk/generated/model/run";
import {
	getGetNetworkQueryOptions,
	getGetNetworkResultsQueryOptions,
	getGetNetworkSeriesIndexSuspenseQueryOptions,
	getGetNetworkSuspenseQueryOptions,
	getListNetworkVersionsQueryOptions,
} from "#/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeSuspenseQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
	getListFrameworkComponentTypesSuspenseQueryOptions,
} from "#/sdk/generated/registry/registry";
import { getRunResults } from "#/sdk/generated/runs/runs";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/ui/components/alert-dialog";
import { Button } from "#/ui/components/button";
import { Card, CardContent, CardHeader } from "#/ui/components/card";
import { SectionLabel } from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";
import { formatObjective, formatSolveTime, fullObjective } from "./run-format";

// The network version a succeeded run wrote its results onto.
export interface Solved {
	project: string;
	network: string;
	version: string;
}

export function solvedFrom(run: Run): Solved | undefined {
	return run.status === "succeeded" &&
		run.network != null &&
		run.output_version_id != null
		? {
				project: run.network.project,
				network: run.network.name,
				version: run.output_version_id,
			}
		: undefined;
}

// Above this many values (timesteps × components) the download asks first.
const LARGE_DOWNLOAD = 5_000_000;

function solvedNetworkQueryOptions(solved: Solved) {
	return getGetNetworkQueryOptions(solved.project, solved.network, {
		version: solved.version,
	});
}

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

function saveJson(fileName: string, value: unknown) {
	const url = URL.createObjectURL(
		new Blob([JSON.stringify(value)], { type: "application/json" }),
	);
	const link = document.createElement("a");
	link.href = url;
	link.download = fileName;
	document.body.append(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
}

export function DownloadResults({ run, solved }: { run: Run; solved: Solved }) {
	const network = useQuery(solvedNetworkQueryOptions(solved));
	const [asking, setAsking] = useState(false);
	const [busy, setBusy] = useState(false);
	const values =
		network.data === undefined
			? undefined
			: (network.data.timesteps?.length ?? 0) *
				Object.values(network.data.component_counts ?? {}).reduce(
					(sum, count) => sum + count,
					0,
				);

	const download = async () => {
		setAsking(false);
		setBusy(true);
		try {
			saveJson(`run-${run.id}-results.json`, await getRunResults(run.id));
		} catch (error) {
			toast.error(
				readProblem(error)?.detail ?? "Could not download the results.",
			);
		} finally {
			setBusy(false);
		}
	};

	return (
		<>
			<Button
				variant="outline"
				disabled={busy}
				onClick={() =>
					values !== undefined && values > LARGE_DOWNLOAD
						? setAsking(true)
						: void download()
				}
			>
				<DownloadSimpleIcon data-icon="inline-start" />
				Download results (JSON)
			</Button>
			<AlertDialog open={asking} onOpenChange={setAsking}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Download the results?</AlertDialogTitle>
						<AlertDialogDescription>
							This download holds about {formatCount(values ?? 0)} values and
							may take a while.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<Button onClick={() => void download()}>Download</Button>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}

function versionOrId(
	versions: readonly NetworkVersion[] | undefined,
	id: string,
): string {
	const version = findVersion(versions, id);
	return version === undefined ? id : versionLabel(version);
}

function ResultCard({
	label,
	children,
	className,
}: {
	label: string;
	children: ReactNode;
	className?: string;
}) {
	return (
		<Card role="region" aria-label={label} className={className}>
			<CardHeader className="text-muted-foreground">{label}</CardHeader>
			<CardContent className="flex flex-col gap-1">{children}</CardContent>
		</Card>
	);
}

function TypeRail({
	run,
	solved,
	type,
}: {
	run: Run;
	solved: Solved;
	type: string | undefined;
}) {
	const network = useQuery(solvedNetworkQueryOptions(solved));
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(
			network.data?.framework ?? "",
		),
		enabled: network.data !== undefined,
	});
	if (network.isError || types.isError) {
		return (
			<p className="p-4 text-muted-foreground text-sm">
				Could not read the solved network.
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
				aria-label="Solved components"
				className="flex flex-col gap-0.5 overflow-auto border-e p-2 text-sm"
			>
				<SectionLabel className="px-2 py-1">Solved components</SectionLabel>
				{held.map((item) => (
					<Link
						key={item.url_token}
						to="/runs/$id"
						params={{ id: run.id }}
						search={(previous) => ({ ...previous, type: item.url_token })}
						aria-current={item.url_token === current ? "page" : undefined}
						className={cn(
							"flex items-center justify-between rounded-md px-2 py-1 hover:bg-foreground/5",
							item.url_token === current && "bg-foreground/[0.07] font-medium",
						)}
					>
						<span>{item.component_type}</span>
						<span className="text-muted-foreground text-xs tabular-nums">
							{formatCount(counts[item.url_token] ?? 0)}
						</span>
					</Link>
				))}
			</nav>
			<div className="flex min-h-0 min-w-0 flex-col p-2">
				{current === undefined ? (
					<p className="p-2 text-muted-foreground text-sm">
						The solved network holds no components.
					</p>
				) : (
					<ComponentVersionGrid
						key={current}
						project={solved.project}
						network={solved.network}
						framework={network.data.framework}
						version={solved.version}
						type={current}
						summary="Read-only · outputs highlighted"
					/>
				)}
			</div>
		</div>
	);
}

export function RunResults({
	run,
	solved,
	type,
}: {
	run: Run;
	solved: Solved | undefined;
	type: string | undefined;
}) {
	const versions = useQuery({
		...getListNetworkVersionsQueryOptions(
			solved?.project ?? "",
			solved?.network ?? "",
		),
		enabled: solved !== undefined,
	});
	return (
		<>
			<div className="grid gap-4 @3xl/main:grid-cols-[1fr_1fr_2fr]">
				<ResultCard label="Objective">
					{run.objective == null ? (
						<span className="text-3xl">—</span>
					) : (
						<>
							<span className="font-medium text-3xl tabular-nums">
								{formatObjective(run.objective)}
							</span>
							<span className="text-muted-foreground text-xs tabular-nums">
								{fullObjective(run.objective)}
							</span>
						</>
					)}
				</ResultCard>
				<ResultCard label="Solve time">
					<span className="font-medium text-3xl tabular-nums">
						{run.solve_seconds == null
							? "—"
							: formatSolveTime(run.solve_seconds)}
					</span>
				</ResultCard>
				<ResultCard label="Output version">
					{solved === undefined ? (
						<span className="text-muted-foreground">Not stored</span>
					) : (
						<>
							<Link
								to="/projects/$project/networks/$name"
								params={{ project: solved.project, name: solved.network }}
								className="text-link"
							>
								{versionOrId(versions.data?.items, solved.version)}
							</Link>
							{run.network?.version_id != null && (
								<span className="text-muted-foreground">
									Solved from{" "}
									{versionOrId(versions.data?.items, run.network.version_id)}
								</span>
							)}
						</>
					)}
				</ResultCard>
			</div>
			{solved !== undefined && (
				<TypeRail run={run} solved={solved} type={type} />
			)}
		</>
	);
}
