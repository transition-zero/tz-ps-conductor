import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Run, RunMethod } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import type { ReactNode } from "react";
import {
	formatObjective,
	formatSolveTime,
	fullObjective,
} from "@/features/runs/utils";
import { tabLinks } from "@/features/shell/tab-links";
import { ArrowRightIcon } from "@/ui/icons";

function RunOutcomeCell({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-0.5">
			<span className="text-xs text-muted-foreground">{label}</span>
			<span className="font-semibold tabular-nums">{children}</span>
		</div>
	);
}

function VersionLink({
	project,
	name,
	versionId,
	results = false,
	arrow = results,
}: {
	project: string;
	name: string;
	versionId: string | null | undefined;
	results?: boolean;
	arrow?: boolean;
}) {
	const { t, i18n } = useLingui();
	const current = useQuery(getGetNetworkQueryOptions(project, name)).data
		?.version_id;
	const number = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, versionId ?? ""),
		enabled: versionId != null,
	}).data?.version_number;
	if (versionId == null || number === undefined) return "—";
	return (
		<Link
			{...(results
				? tabLinks(project, name, versionId).components
				: tabLinks(project, name, versionId === current ? null : versionId)
						.overview)}
			className="inline-flex items-center gap-1 text-primary hover:underline"
		>
			{t`v${i18n.number(number)}`}
			{arrow && <ArrowRightIcon aria-hidden className="size-3.5" />}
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
	const noObjective = method?.has_objective === false;
	const writesInputs = method?.writes === "inputs";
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
				/>
			</RunOutcomeCell>
			<RunOutcomeCell label={writesInputs ? t`Wrote inputs to` : t`Results in`}>
				{replaced ? (
					<span className="font-normal text-muted-foreground">
						{t`A later edit replaced this version.`}
					</span>
				) : (
					<VersionLink
						project={project}
						name={name}
						versionId={run.output_version_id}
						results={!writesInputs}
						arrow
					/>
				)}
			</RunOutcomeCell>
		</section>
	);
}
