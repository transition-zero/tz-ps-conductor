import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import {
	capabilitiesQueryOptions,
	keepsHistory,
} from "#/features/capabilities/capabilities";
import { formatObjective } from "#/features/runs/run-format";
import { RunDot } from "#/features/runs/run-status";
import { compareLink } from "#/features/versions/compare-sections";
import { findVersion } from "#/features/versions/version-label";
import { VersionLink } from "#/features/versions/version-link";
import { VersionName } from "#/features/versions/version-name";
import { formatDate } from "#/lib/format-date";
import type { Network } from "#/sdk/generated/model/network";
import type { NetworkVersion } from "#/sdk/generated/model/networkVersion";
import type { Run } from "#/sdk/generated/model/run";
import { getListNetworkVersionsQueryOptions } from "#/sdk/generated/networks/networks";
import { PageSection } from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";
import {
	RunLink,
	runFacts,
	runHistoryQueryOptions,
	SHOWN_IN_HISTORY,
} from "./latest-run";
import { NetworkLineage } from "./network-lineage";

const RUN_WORDS: Record<Run["status"], string> = {
	queued: "Run queued",
	running: "Run running",
	succeeded: "Run succeeded",
	failed: "Run failed",
	cancelled: "Run cancelled",
};

type Entry =
	| { kind: "run"; at: string; run: Run }
	| { kind: "version"; at: string; version: NetworkVersion };

function nearestEarlier(
	versions: readonly NetworkVersion[],
	current: NetworkVersion,
): string | undefined {
	let nearest: NetworkVersion | undefined;
	for (const version of versions) {
		if (
			version.version_number < current.version_number &&
			(nearest === undefined || version.version_number > nearest.version_number)
		) {
			nearest = version;
		}
	}
	return nearest?.version_id;
}

export function NetworkHistory({
	network,
	className,
}: {
	network: Network;
	className?: string;
}) {
	const versions = useQuery(
		getListNetworkVersionsQueryOptions(network.project, network.name),
	);
	const runs = useQuery(runHistoryQueryOptions(network.project, network.name));
	const isHistoryKept = keepsHistory(useQuery(capabilitiesQueryOptions()).data);
	const current = findVersion(versions.data?.items, network.version_id);
	const before =
		current?.parent_version_id ??
		(current === undefined
			? undefined
			: nearestEarlier(versions.data?.items ?? [], current));
	const entries: Entry[] = [
		...(runs.data?.items ?? []).map(
			(run): Entry => ({ kind: "run", at: run.submitted_at, run }),
		),
		...(versions.data?.items ?? [])
			.filter((version) => version.version_id !== network.version_id)
			.map(
				(version): Entry => ({
					kind: "version",
					at: version.created_at,
					version,
				}),
			),
	]
		.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
		.slice(0, SHOWN_IN_HISTORY);

	return (
		<PageSection
			title="History"
			className={cn("rounded-xl border p-4", className)}
		>
			<section
				aria-label="Current version"
				className="flex flex-col gap-1 rounded-lg bg-muted/50 p-3 text-sm"
			>
				<div className="font-medium">
					<VersionName network={network} link="versions" />
				</div>
				{current !== undefined && (
					<p className="text-muted-foreground">
						Saved {formatDate(current.created_at)}
					</p>
				)}
				{current?.description && (
					<p className="text-muted-foreground">{current.description}</p>
				)}
				<div className="text-muted-foreground">
					<NetworkLineage network={network} />
				</div>
				<div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
					<Link
						to="/projects/$project/networks/$name/versions"
						params={{ project: network.project, name: network.name }}
						className="font-medium text-link"
					>
						Version history
					</Link>
					{isHistoryKept && current !== undefined && before !== undefined && (
						<Link
							{...compareLink(network.project, network.name, {
								from: before,
								to: current.version_id,
							})}
							className="font-medium text-link"
						>
							Compare versions
						</Link>
					)}
				</div>
			</section>
			{versions.isPending || runs.isPending ? (
				<Skeleton className="h-24 w-full" />
			) : (
				<>
					{(versions.isError || runs.isError) && (
						<p className="text-muted-foreground text-sm">
							The history could not be read.
						</p>
					)}
					{entries.length > 0 && (
						<ol aria-label="Earlier" className="flex flex-col gap-3 text-sm">
							{entries.map((entry) =>
								entry.kind === "run" ? (
									<RunEntry key={`run-${entry.run.id}`} run={entry.run} />
								) : (
									<VersionEntry
										key={`version-${entry.version.version_id}`}
										network={network}
										version={entry.version}
									/>
								),
							)}
						</ol>
					)}
				</>
			)}
		</PageSection>
	);
}

function RunEntry({ run }: { run: Run }) {
	return (
		<li className="grid grid-cols-[0.75rem_minmax(0,1fr)] gap-2">
			<RunDot aria-hidden run={run} className="mt-1.5 size-2.5" />
			<div className="flex flex-col gap-0.5 rounded-lg border p-2.5">
				<span className="font-medium">{RUN_WORDS[run.status]}</span>
				<span className="text-muted-foreground">
					{run.status === "succeeded" && run.objective != null
						? `Objective ${formatObjective(run.objective)} · ${runFacts(run)}`
						: runFacts(run)}
				</span>
				<RunLink run={run} />
			</div>
		</li>
	);
}

function VersionEntry({
	network,
	version,
}: {
	network: Network;
	version: NetworkVersion;
}) {
	return (
		<li className="grid grid-cols-[0.75rem_minmax(0,1fr)] gap-2">
			<span
				aria-hidden
				className="mt-1.5 size-2.5 rounded-full border-2 border-muted-foreground"
			/>
			<div className="flex flex-col gap-0.5">
				<VersionLink
					version={{
						project: network.project,
						network: network.name,
						version: version.version_id,
					}}
				>
					<span className="font-medium">v{version.version_number}</span>{" "}
					{version.title}
				</VersionLink>
				<span className="text-muted-foreground">
					{formatDate(version.created_at)}
				</span>
			</div>
		</li>
	);
}
