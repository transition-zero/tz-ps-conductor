import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Capability } from "@tz-ps-conductor/sdk/generated/model/capability";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model/networkVersion";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import type { RunMethod } from "@tz-ps-conductor/sdk/generated/model/runMethod";
import { getListNetworkVersionsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { cn } from "cn";
import type { ReactNode } from "react";
import { HistoryNote } from "#/features/capabilities/history-note";
import type { VersionRef } from "#/features/versions/version-body";
import { VersionComponentsLink } from "#/features/versions/version-components";
import { findVersion, versionLabel } from "#/features/versions/version-label";
import { VersionLink } from "#/features/versions/version-link";
import { Card, CardContent, CardHeader } from "#/ui/components/card";
import {
	formatNetworkAsRead,
	formatObjective,
	formatSolveTime,
	fullObjective,
} from "./run-format";
import { writesResults } from "./run-method";
import { REPLACED_NOTE } from "./solved";

function versionOrId(
	versions: readonly NetworkVersion[] | undefined,
	id: string,
	keepsHistory: boolean,
): string {
	const version = findVersion(versions, id);
	if (version !== undefined) {
		return versionLabel(version, keepsHistory);
	}
	return id;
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

export function RunCards({
	run,
	method,
	written,
	history,
	replaced,
}: {
	run: Run;
	method: RunMethod | undefined;
	written: VersionRef | undefined;
	history: Capability;
	replaced: boolean;
}) {
	const keepsHistory = history.is_available;
	const hasObjective = method?.has_objective !== false;
	const hasResults = !replaced && writesResults(method);
	const versions = useQuery({
		...getListNetworkVersionsQueryOptions(
			written?.project ?? "",
			written?.network ?? "",
		),
		enabled: written !== undefined,
	});
	return (
		<>
			<div
				className={cn(
					"grid gap-4",
					hasObjective
						? "@3xl/main:grid-cols-[1fr_1fr_2fr]"
						: "@3xl/main:grid-cols-[1fr_3fr]",
				)}
			>
				<ResultCard label="Objective">
					{!hasObjective ? (
						<span className="text-muted-foreground">None for this method</span>
					) : run.objective == null ? (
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
				{hasObjective && (
					<ResultCard label="Solve time">
						<span className="font-medium text-3xl tabular-nums">
							{run.solve_seconds == null
								? "—"
								: formatSolveTime(run.solve_seconds)}
						</span>
					</ResultCard>
				)}
				<ResultCard label="Output version">
					{written === undefined ? (
						<span className="text-muted-foreground">Not stored</span>
					) : (
						<>
							{replaced ? (
								<span className="text-muted-foreground">
									A later edit replaced this version.
								</span>
							) : keepsHistory ? (
								<VersionLink version={written}>
									{versionOrId(versions.data?.items, written.version, true)}
								</VersionLink>
							) : (
								<Link
									to="/projects/$project/networks/$name"
									params={{ project: written.project, name: written.network }}
									className="text-link"
								>
									{versionOrId(versions.data?.items, written.version, false)}
								</Link>
							)}
							{!replaced && (
								<VersionComponentsLink version={written}>
									Components
								</VersionComponentsLink>
							)}
							{hasResults && run.network != null && (
								<Link
									to="/projects/$project/networks/$name/statistics"
									params={{
										project: run.network.project,
										name: run.network.name,
									}}
									search={{ run: run.id }}
									className="text-link"
								>
									Statistics for this run
								</Link>
							)}
							{hasResults &&
								(keepsHistory ? (
									<VersionLink version={written}>Constraints</VersionLink>
								) : (
									<Link
										to="/projects/$project/networks/$name"
										params={{ project: written.project, name: written.network }}
										className="text-link"
									>
										Constraints
									</Link>
								))}
							{run.network?.version_id != null && (
								<span className="text-muted-foreground">
									Solved from{" "}
									{keepsHistory ? (
										<VersionLink
											version={{ ...written, version: run.network.version_id }}
										>
											{versionOrId(
												versions.data?.items,
												run.network.version_id,
												true,
											)}
										</VersionLink>
									) : (
										formatNetworkAsRead(run)
									)}
								</span>
							)}
						</>
					)}
				</ResultCard>
			</div>
			{replaced && <HistoryNote history={history}>{REPLACED_NOTE}</HistoryNote>}
		</>
	);
}
