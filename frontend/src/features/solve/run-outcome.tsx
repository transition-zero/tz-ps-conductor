import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Run, RunMethod } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import type { ReactNode } from "react";
import { useAppliedFixes } from "@/features/runs/use-applied-fixes";
import {
	formatObjective,
	formatSolveTime,
	fullObjective,
} from "@/features/runs/utils";
import { tabLinks } from "@/features/shell/tab-links";
import { ArrowRightIcon } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

const WRITTEN_PENDING = <Skeleton className="my-0.5 h-3 w-28" />;

function RunOutcomeCell({
	label,
	children,
}: {
	label: ReactNode;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-0.5">
			<div className="text-xs text-muted-foreground">{label}</div>
			<span className="font-semibold tabular-nums">{children}</span>
		</div>
	);
}

function VersionLink({
	project,
	name,
	versionId,
	kind,
}: {
	project: string;
	name: string;
	versionId: string | null | undefined;
	kind: "solved" | "results" | "written";
}) {
	const { t, i18n } = useLingui();
	const current = useQuery(getGetNetworkQueryOptions(project, name)).data
		?.version_id;
	const number = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, versionId ?? ""),
		enabled: versionId != null,
	}).data?.version_number;
	if (versionId == null || (kind === "solved" && number === undefined))
		return "—";
	const links = tabLinks(
		project,
		name,
		kind === "solved" && versionId === current ? null : versionId,
	);
	return (
		<Link
			{...(kind === "results" ? links.components : links.overview)}
			className="inline-flex items-center gap-1 text-primary hover:underline"
		>
			{number === undefined
				? t`the version it wrote`
				: t`v${i18n.number(number)}`}
			{kind !== "solved" && <ArrowRightIcon aria-hidden className="size-3.5" />}
		</Link>
	);
}

export function RunOutcome({
	run,
	project,
	name,
	replaced,
	method,
}: {
	run: Run;
	project: string;
	name: string;
	replaced: boolean;
	method: RunMethod | undefined;
}) {
	const { t, i18n } = useLingui();
	const { fixed, pending } = useAppliedFixes(run, method, project, name);
	// A method not yet known is taken at the run's word.
	const noObjective =
		method === undefined
			? run.objective == null
			: method.has_objective === false;
	const none = <span className="font-normal">{t`None for this method`}</span>;
	return (
		<section
			aria-label={t`Outcome`}
			className="flex flex-wrap gap-x-6 gap-y-2 rounded-lg border px-4 py-2.5"
		>
			<RunOutcomeCell label={t`Objective`}>
				{noObjective ? (
					none
				) : run.objective == null ? (
					"—"
				) : (
					<span title={fullObjective(run.objective, i18n)}>
						{formatObjective(run.objective, i18n)}
					</span>
				)}
			</RunOutcomeCell>
			<RunOutcomeCell label={t`Solve time`}>
				{run.solve_seconds != null
					? formatSolveTime(run.solve_seconds, i18n)
					: noObjective
						? none
						: "—"}
			</RunOutcomeCell>
			<RunOutcomeCell label={t`Solved`}>
				<VersionLink
					project={project}
					name={name}
					versionId={run.network?.version_id}
					kind="solved"
				/>
			</RunOutcomeCell>
			<RunOutcomeCell
				label={
					method === undefined
						? t`Wrote`
						: method.writes === "inputs"
							? t`Wrote inputs to`
							: pending
								? WRITTEN_PENDING
								: fixed.length > 0
									? t`Results and fixed inputs in`
									: t`Results in`
				}
			>
				{replaced ? (
					<span className="font-normal text-muted-foreground">
						{t`A later edit replaced this version.`}
					</span>
				) : (
					<VersionLink
						project={project}
						name={name}
						versionId={run.output_version_id}
						kind={method?.writes === "results" ? "results" : "written"}
					/>
				)}
			</RunOutcomeCell>
		</section>
	);
}
