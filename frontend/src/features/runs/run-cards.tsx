import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Capability } from "@tz-ps-composer/sdk/generated/model/capability";
import type { NetworkVersion } from "@tz-ps-composer/sdk/generated/model/networkVersion";
import type { Run } from "@tz-ps-composer/sdk/generated/model/run";
import { getListNetworkVersionsQueryOptions } from "@tz-ps-composer/sdk/generated/networks/networks";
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
	solved,
	history,
	replaced,
}: {
	run: Run;
	solved: VersionRef | undefined;
	history: Capability;
	replaced: boolean;
}) {
	const keepsHistory = history.is_available;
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
							{replaced ? (
								<span className="text-muted-foreground">
									A later edit replaced this version.
								</span>
							) : keepsHistory ? (
								<VersionLink version={solved}>
									{versionOrId(versions.data?.items, solved.version, true)}
								</VersionLink>
							) : (
								<Link
									to="/projects/$project/networks/$name"
									params={{ project: solved.project, name: solved.network }}
									className="text-link"
								>
									{versionOrId(versions.data?.items, solved.version, false)}
								</Link>
							)}
							{!replaced && (
								<VersionComponentsLink version={solved}>
									Components
								</VersionComponentsLink>
							)}
							{!replaced && run.network != null && (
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
							{!replaced &&
								(keepsHistory ? (
									<VersionLink version={solved}>Constraints</VersionLink>
								) : (
									<Link
										to="/projects/$project/networks/$name"
										params={{ project: solved.project, name: solved.network }}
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
											version={{ ...solved, version: run.network.version_id }}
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
