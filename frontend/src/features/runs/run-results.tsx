import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { VersionRef } from "#/features/versions/version-body";
import { findVersion, versionLabel } from "#/features/versions/version-label";
import { VersionLink } from "#/features/versions/version-link";
import type { NetworkVersion } from "#/sdk/generated/model/networkVersion";
import type { Run } from "#/sdk/generated/model/run";
import { getListNetworkVersionsQueryOptions } from "#/sdk/generated/networks/networks";
import { Card, CardContent, CardHeader } from "#/ui/components/card";
import { formatObjective, formatSolveTime, fullObjective } from "./run-format";
import { TypeRail } from "./solved-components";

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

export function RunResults({
	run,
	solved,
	type,
}: {
	run: Run;
	solved: VersionRef | undefined;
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
							<VersionLink version={solved}>
								{versionOrId(versions.data?.items, solved.version)}
							</VersionLink>
							{run.network?.version_id != null && (
								<span className="text-muted-foreground">
									Solved from{" "}
									<VersionLink
										version={{ ...solved, version: run.network.version_id }}
									>
										{versionOrId(versions.data?.items, run.network.version_id)}
									</VersionLink>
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
