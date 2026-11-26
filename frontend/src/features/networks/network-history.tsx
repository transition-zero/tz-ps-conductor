import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model/networkVersion";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import { getListNetworkVersionsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { cn } from "cn";
import type { ReactNode } from "react";
import {
	capabilitiesQueryOptions,
	keepsHistory,
} from "#/features/capabilities/capabilities";
import { formatObjective } from "#/features/runs/run-format";
import { RunDot } from "#/features/runs/run-status";
import { compareLink } from "#/features/versions/compare-sections";
import { versionDescription } from "#/features/versions/version-label";
import { VersionLink } from "#/features/versions/version-link";
import { VersionName } from "#/features/versions/version-name";
import { formatDate } from "#/lib/format-date";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import { PageSection } from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";
import {
	entryKey,
	type HistoryRow,
	type Lane,
	layoutHistory,
} from "./history-lanes";
import { RunLink, runFacts, runHistoryQueryOptions } from "./latest-run";
import { NetworkLineage, SavedFromLine } from "./network-lineage";

const RUN_WORDS: Record<Run["status"], string> = {
	queued: "Run queued",
	running: "Run running",
	succeeded: "Run succeeded",
	failed: "Run failed",
	cancelled: "Run cancelled",
};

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
	const layout = layoutHistory(
		versions.data?.items ?? [],
		runs.data?.items ?? [],
		network.version_id,
	);
	const isPending = versions.isPending || runs.isPending;
	const currentId = layout.current?.version_id;

	return (
		<PageSection
			title="History"
			className={cn("rounded-xl border p-4", className)}
			actions={
				<div className="ml-auto flex gap-2">
					{isHistoryKept &&
						currentId !== undefined &&
						layout.parent !== undefined && (
							<Button
								variant="outline"
								size="xs"
								nativeButton={false}
								render={
									<Link
										{...compareLink(network.project, network.name, {
											from: layout.parent,
											to: currentId,
										})}
									/>
								}
							>
								Compare
							</Button>
						)}
					<Button
						variant="outline"
						size="xs"
						nativeButton={false}
						render={
							<Link
								to="/projects/$project/networks/$name/versions"
								params={{ project: network.project, name: network.name }}
							/>
						}
					>
						History
					</Button>
					<Button
						variant="outline"
						size="xs"
						nativeButton={false}
						render={<Link to="/runs" />}
					>
						Runs
					</Button>
				</div>
			}
		>
			{(versions.isError || runs.isError) && (
				<p className="text-muted-foreground text-sm">
					The history could not be read.
				</p>
			)}
			<ol data-lanes={layout.laneCount} className="flex flex-col text-sm">
				{(isPending ? layout.rows.slice(0, 1) : layout.rows).map((row) => (
					<Entry
						key={entryKey(row.entry)}
						row={row}
						laneCount={layout.laneCount}
					>
						{row.entry.kind === "current" ? (
							<CurrentEntry
								network={network}
								version={row.entry.version}
								run={row.entry.run}
								from={row.from}
								isHistoryKept={isHistoryKept}
							/>
						) : row.entry.kind === "run" ? (
							<RunEntry run={row.entry.run} />
						) : (
							<VersionEntry
								network={network}
								version={row.entry.version}
								from={row.from}
							/>
						)}
					</Entry>
				))}
			</ol>
			{isPending && <Skeleton className="h-24 w-full" />}
		</PageSection>
	);
}

function Entry({
	row,
	laneCount,
	children,
}: {
	row: HistoryRow;
	laneCount: 1 | 2;
	children: ReactNode;
}) {
	const isSide = row.lane === 1;
	return (
		<li data-lane={row.lane} className="group flex gap-2">
			<Gutter row={row} laneCount={laneCount} />
			<div
				className={cn(
					"flex min-w-0 flex-1 flex-col gap-0.5 pb-3 [overflow-wrap:anywhere] group-last:pb-0",
					isSide && "opacity-60",
				)}
			>
				{children}
				{isSide && (
					<span className="sr-only">
						{row.branchFrom === undefined
							? "On a side branch."
							: `On a side branch from ${row.branchFrom}.`}
					</span>
				)}
			</div>
		</li>
	);
}

// Lanes are 12px apart and the dot sits on the first text line, 10px down.
const laneX = (lane: Lane) => 6 + lane * 12;
const DOT_Y = 10;

function Gutter({ row, laneCount }: { row: HistoryRow; laneCount: 1 | 2 }) {
	const lanes: Lane[] = laneCount === 2 ? [0, 1] : [0];
	const stroke = (lane: Lane) =>
		lane === 1 ? { strokeDasharray: "3 3", opacity: 0.6 } : {};
	return (
		<span
			aria-hidden
			className={cn(
				"relative shrink-0 self-stretch",
				laneCount === 2 ? "w-6" : "w-3",
			)}
		>
			<svg
				aria-hidden
				className="absolute inset-0 size-full text-muted-foreground/50"
				fill="none"
				stroke="currentColor"
				strokeWidth={1.5}
			>
				{lanes.map((lane) => (
					<g key={lane} {...stroke(lane)}>
						{row.above.includes(lane) && (
							<line x1={laneX(lane)} y1={0} x2={laneX(lane)} y2={DOT_Y} />
						)}
						{row.below.includes(lane) && (
							<line x1={laneX(lane)} y1={DOT_Y} x2={laneX(lane)} y2="100%" />
						)}
					</g>
				))}
				{row.joins && (
					<path
						d={`M${laneX(1)} 0 Q${laneX(1)} ${DOT_Y} ${laneX(0)} ${DOT_Y}`}
						{...stroke(1)}
					/>
				)}
			</svg>
			<Dot row={row} />
		</span>
	);
}

function Dot({ row }: { row: HistoryRow }) {
	const place = cn(
		"absolute top-[5px] size-2.5",
		row.lane === 1 ? "left-[13px] opacity-60" : "left-px",
	);
	if (row.entry.kind === "run") {
		return <RunDot run={row.entry.run} className={place} />;
	}
	return (
		<span
			className={cn(
				place,
				"rounded-full border-2",
				row.entry.kind === "current"
					? "border-primary bg-primary"
					: "border-muted-foreground bg-background",
			)}
		/>
	);
}

function DateFrom({
	createdAt,
	from,
}: {
	createdAt: string;
	from: string | undefined;
}) {
	return (
		<>
			<time dateTime={createdAt}>{formatDate(createdAt)}</time>
			{from !== undefined && ` · from ${from}`}
		</>
	);
}

function CurrentEntry({
	network,
	version,
	run,
	from,
	isHistoryKept,
}: {
	network: Network;
	version: NetworkVersion | undefined;
	run: Run | undefined;
	from: string | undefined;
	isHistoryKept: boolean;
}) {
	const authoringRun = version?.authoring_run_id;
	return (
		<>
			<div className="flex items-center gap-2 font-medium">
				{isHistoryKept && version !== undefined && authoringRun != null ? (
					<Link
						to="/projects/$project/networks/$name/versions"
						params={{ project: network.project, name: network.name }}
						className="text-link"
					>
						v{version.version_number} {version.title}
					</Link>
				) : (
					<VersionName network={network} link="versions" />
				)}
				{isHistoryKept && version !== undefined && (
					<Badge variant="outline">current</Badge>
				)}
			</div>
			{version !== undefined && (
				<span className="text-muted-foreground">
					<DateFrom createdAt={version.created_at} from={from} />
				</span>
			)}
			{run !== undefined && <RunLink run={run} />}
			{version !== undefined &&
				authoringRun == null &&
				versionDescription(version) !== undefined && (
					<span className="text-muted-foreground">
						{versionDescription(version)}
					</span>
				)}
			{version?.authoring_step != null && (
				<SavedFromLine step={version.authoring_step} />
			)}
			<NetworkLineage network={network} />
		</>
	);
}

function RunEntry({ run }: { run: Run }) {
	return (
		<>
			<div className="flex flex-wrap items-center gap-x-3">
				<span className="font-medium">{RUN_WORDS[run.status]}</span>
				<RunLink run={run} />
			</div>
			<span className="text-muted-foreground">
				{run.status === "succeeded" && run.objective != null
					? `Objective ${formatObjective(run.objective)} · ${runFacts(run)}`
					: runFacts(run)}
			</span>
		</>
	);
}

function VersionEntry({
	network,
	version,
	from,
}: {
	network: Network;
	version: NetworkVersion;
	from: string | undefined;
}) {
	return (
		<>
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
				<DateFrom createdAt={version.created_at} from={from} />
			</span>
			{version.authoring_step != null && (
				<SavedFromLine step={version.authoring_step} />
			)}
		</>
	);
}
