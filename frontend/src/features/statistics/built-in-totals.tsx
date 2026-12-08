import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { LinkOptions } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkMeasuresQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getGetRunQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
import type { ReactNode } from "react";
import { FieldHelp } from "@/features/forms/field-help";
import {
	OverviewList,
	OverviewListMore,
	OverviewListRow,
	OverviewListValue,
} from "@/features/networks/overview-list";
import { ReadFailed } from "@/features/networks/read-failed";
import { formatObjective } from "@/features/runs/utils";
import { ResultsExpired } from "@/features/statistics/results-expired";
import {
	cardMeasures,
	cardUnit,
	isResultsExpired,
	measureLabel,
	measuresQueryOptions,
} from "@/features/statistics/utils";
import { problemOf } from "@/lib/errors";
import { summaryNumber } from "@/lib/format-number";
import { Button } from "@/ui/button";
import { Skeleton } from "@/ui/skeleton";

export function BuiltInTotals({
	network,
	runId,
	link,
	earlier,
}: {
	network: Network;
	runId: string;
	link: LinkOptions;
	earlier: boolean;
}) {
	const { t, i18n } = useLingui();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const runMeasures = capabilities.data?.run_measures;
	const run = useQuery(getGetRunQueryOptions(runId));
	const totals = useQuery({
		...measuresQueryOptions(runId, { group_by: [] }),
		enabled: runMeasures?.is_available === true,
	});
	const described = useQuery(
		getGetFrameworkMeasuresQueryOptions(network.framework),
	);
	const descriptions = new Map(
		[
			...(described.data?.measures ?? []),
			...(described.data?.built_ins ?? []),
		].map(({ name, description }) => [name, description]),
	);

	if (runMeasures === undefined && capabilities.error)
		return (
			<ReadFailed
				title={t`Couldn't read the statistics.`}
				error={capabilities.error}
				onRetry={() => void capabilities.refetch()}
			/>
		);
	const expired = isResultsExpired(totals.error);
	if (
		runMeasures?.is_available &&
		totals.data === undefined &&
		totals.error &&
		!expired
	)
		return (
			<ReadFailed
				title={t`Couldn't read the statistics.`}
				error={totals.error}
				onRetry={() => void totals.refetch()}
			/>
		);
	if (
		runMeasures === undefined ||
		(runMeasures.is_available && totals.data === undefined && !expired)
	)
		return (
			<div
				role="status"
				aria-label={t`Loading statistics`}
				className="flex flex-col gap-3 rounded-lg bg-background px-3 py-3"
			>
				<Skeleton className="h-4 w-40 bg-foreground/8" />
				<Skeleton className="h-4 w-56 bg-foreground/8" />
			</div>
		);

	const quiet = (text: string) => (
		<span className="text-foreground-secondary">{text}</span>
	);
	const objective = run.data?.objective;
	const objectiveFact = run.data?.facts.find(
		({ name }) => name === "objective",
	);
	const objectiveHelp =
		descriptions.get("objective") ?? objectiveFact?.description;
	let objectiveValue: ReactNode;
	let objectiveAside: ReactNode = objectiveHelp && (
		<FieldHelp label={t`Objective`} description={objectiveHelp} />
	);
	if (run.data === undefined && run.error) {
		objectiveAside = (
			<span className="flex shrink-0 items-center gap-2">
				<span
					className="text-foreground-secondary"
					title={problemOf(run.error)?.detail}
				>
					{t`Couldn't read`}
				</span>
				<Button variant="outline" size="xs" onClick={() => void run.refetch()}>
					{t`Try again`}
				</Button>
			</span>
		);
	} else if (run.data === undefined)
		objectiveValue = (
			<span role="status" aria-label={t`Loading the objective`}>
				<Skeleton className="h-4 w-20 bg-foreground/8" />
			</span>
		);
	else if (objective == null) objectiveValue = quiet("—");
	else
		objectiveValue = (
			<OverviewListValue
				value={
					typeof objective === "number"
						? summaryNumber(i18n, objective)
						: formatObjective(objective, i18n)
				}
				unit={cardUnit(objectiveFact?.unit)}
			/>
		);
	const offered = totals.data?.measures ?? [];
	const computing = totals.data?.measures_computing ?? [];
	const unavailable = new Map(
		(totals.data?.measures_unavailable ?? []).map(({ name, detail }) => [
			name,
			detail,
		]),
	);
	const shown = cardMeasures(offered.map(({ name }) => name)).flatMap(
		(name) => offered.find((each) => each.name === name) ?? [],
	);
	return (
		<div className="flex flex-col gap-2">
			<OverviewList label={t({ message: "Built-in", context: "statistics" })}>
				<OverviewListRow
					link={link}
					name={t`Objective`}
					value={objectiveValue}
					help={objectiveAside}
				/>
				{shown.map(({ name, unit, rows }) => {
					const label = measureLabel(i18n, name);
					const total = rows[0]?.total;
					return (
						<OverviewListRow
							key={name}
							link={link}
							name={label}
							value={
								total != null ? (
									<OverviewListValue
										value={summaryNumber(i18n, total)}
										unit={cardUnit(unit)}
									/>
								) : computing.includes(name) ? (
									quiet(t`Still being worked out`)
								) : (
									quiet(unavailable.get(name) ?? "—")
								)
							}
							help={
								<FieldHelp label={label} description={descriptions.get(name)} />
							}
						/>
					);
				})}
				{offered.length > 0 && (
					<OverviewListMore link={link}>
						{t`All ${i18n.number(offered.length)}`}
					</OverviewListMore>
				)}
			</OverviewList>
			{expired && <ResultsExpired error={totals.error} earlier={earlier} />}
			{totals.error && !expired && totals.data !== undefined && (
				<ReadFailed
					title={t`Couldn't read the statistics.`}
					error={totals.error}
					onRetry={() => void totals.refetch()}
				/>
			)}
			{runMeasures.is_available === false && (
				<div className="flex flex-col gap-1 text-sm">
					<p>
						{t`Built-in statistics need run values, which this server does not keep.`}
					</p>
					<p className="text-muted-foreground">{runMeasures.detail}</p>
				</div>
			)}
		</div>
	);
}
