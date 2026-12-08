import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { LinkOptions } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkMeasuresQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getGetRunQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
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
	isResultsExpired,
	measureLabel,
	measuresQueryOptions,
} from "@/features/statistics/utils";
import { summaryNumber } from "@/lib/format-number";
import { Skeleton } from "@/ui/skeleton";

// The quantity a framework with no units names for money, which says nothing beside a value.
const NO_UNIT = "currency";

const shownUnit = (unit: string | null | undefined) =>
	unit === NO_UNIT ? null : unit;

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
	if (isResultsExpired(totals.error))
		return <ResultsExpired error={totals.error} earlier={earlier} />;
	if (runMeasures?.is_available && totals.data === undefined && totals.error)
		return (
			<ReadFailed
				title={t`Couldn't read the statistics.`}
				error={totals.error}
				onRetry={() => void totals.refetch()}
			/>
		);
	if (
		runMeasures === undefined ||
		run.isPending ||
		(runMeasures.is_available && totals.data === undefined)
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
					value={
						objective == null ? (
							quiet("—")
						) : (
							<OverviewListValue
								value={
									typeof objective === "number"
										? summaryNumber(i18n, objective)
										: formatObjective(objective, i18n)
								}
								unit={shownUnit(objectiveFact?.unit)}
							/>
						)
					}
					help={
						objectiveHelp && (
							<FieldHelp label={t`Objective`} description={objectiveHelp} />
						)
					}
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
										unit={shownUnit(unit)}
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
			{totals.error && totals.data !== undefined && (
				<ReadFailed
					title={t`Couldn't read the statistics.`}
					error={totals.error}
					onRetry={() => void totals.refetch()}
				/>
			)}
			{runMeasures?.is_available === false && (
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
