import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { LinkOptions } from "@tanstack/react-router";
import type {
	DerivedValue,
	DerivedValueCells,
	DerivedValueResult,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import type { ReactNode } from "react";
import { EXPRESSION_LANGUAGE_URL } from "@/features/expressions/constants";
import { FieldHelp } from "@/features/forms/field-help";
import {
	OverviewList,
	OverviewListRow,
	OverviewListValue,
} from "@/features/networks/overview-list";
import { ReadFailed } from "@/features/networks/read-failed";
import { cellText, isNotSolved } from "@/features/statistics/derived-values";
import { useDerivedValueResults } from "@/features/statistics/use-derived-value-results";
import { cardUnit } from "@/features/statistics/utils";
import { summaryNumber } from "@/lib/format-number";
import { Skeleton } from "@/ui/skeleton";

export interface CustomStatisticsSummaryProps {
	network: Network;
	link: LinkOptions;
	earlier: boolean;
}

export function CustomStatisticsSummary({
	network,
	link,
	earlier,
}: CustomStatisticsSummaryProps) {
	const { t } = useLingui();
	const saved = network.derived_values ?? [];
	const {
		results,
		computing: measuresComputing,
		refreshing,
		probeFailed,
	} = useDerivedValueResults(
		network,
		earlier ? (network.version_id ?? undefined) : undefined,
	);
	const computing = measuresComputing || refreshing || probeFailed;
	if (earlier && results.data === undefined) {
		if (isNotSolved(results.error))
			return (
				<p className="text-sm text-muted-foreground">
					{t`This version holds no results.`}
				</p>
			);
		if (results.error)
			return (
				<ReadFailed
					title={t`Couldn't read the custom statistics.`}
					error={results.error}
					onRetry={() => void results.refetch()}
				/>
			);
		if (!computing)
			return (
				<div
					role="status"
					aria-label={t`Loading custom statistics`}
					className="flex flex-col gap-2"
				>
					<Skeleton className="h-4 w-full bg-foreground/8" />
					<Skeleton className="h-4 w-4/5 bg-foreground/8" />
				</div>
			);
	}
	const outcomes = new Map(
		(results.data?.derived_values ?? []).map((each) => [each.name, each]),
	);
	// A save that leaves the results key as it was leaves the old outcome under the new text.
	const outcomeOf = ({ name, expression }: DerivedValue) => {
		const outcome = outcomes.get(name);
		return outcome?.expression === expression ? outcome : undefined;
	};
	const failed = results.error && (
		<ReadFailed
			title={t`Couldn't read the custom statistics.`}
			error={results.error}
			onRetry={() => void results.refetch()}
		/>
	);
	let notice: ReactNode = null;
	// No values to show beside the rows.
	let withheld = false;
	// A refetch that says the network is not solved leaves the old data in place.
	if (isNotSolved(results.error)) {
		withheld = true;
		notice = (
			<p className="text-sm text-muted-foreground">
				{earlier
					? t`This version holds no results.`
					: t`Solve the network to see its value.`}
			</p>
		);
	} else if (results.data === undefined) {
		if (results.error) {
			withheld = true;
			notice = failed;
		} else if (!computing) {
			withheld = true;
			notice = (
				<div role="status" aria-label={t`Loading custom statistics`}>
					<Skeleton className="h-4 w-40 bg-foreground/8" />
				</div>
			);
		}
	} else notice = failed || null;
	const mayChange =
		computing &&
		[...outcomes.values()].some(
			({ value, problem }) => !problem && value !== null && !hasNoValue(value),
		);
	return (
		<div className="flex flex-col gap-2">
			{notice}
			<OverviewList label={t({ message: "Custom", context: "statistics" })}>
				{saved.map((statistic) => (
					<OverviewListRow
						key={statistic.name}
						link={link}
						name={statistic.name}
						value={
							withheld ? undefined : (
								<Outcome
									unit={statistic.unit ?? ""}
									outcome={outcomeOf(statistic)}
									timesteps={results.data?.timesteps ?? []}
									computing={
										computing ||
										(results.isFetching &&
											outcomes.has(statistic.name) &&
											!outcomeOf(statistic))
									}
								/>
							)
						}
						help={
							<FieldHelp
								label={statistic.name}
								link={{
									href: EXPRESSION_LANGUAGE_URL,
									text: t`The expression language`,
								}}
							>
								<code className="font-mono text-xs whitespace-pre-wrap">
									{statistic.expression}
								</code>
							</FieldHelp>
						}
					/>
				))}
			</OverviewList>
			{mayChange && (
				<p className="text-muted-foreground text-xs">
					{t`Values may change while the solve's measures are worked out.`}
				</p>
			)}
		</div>
	);
}

// A measure still being worked out answers no rows, or rows with nothing in them.
const hasNoValue = ({ rows }: DerivedValueCells) =>
	rows.every(
		({ total, values }) =>
			total == null && (values ?? []).every((each) => each == null),
	);

function Outcome({
	unit,
	outcome,
	timesteps,
	computing,
}: {
	unit: string;
	outcome: Pick<DerivedValueResult, "value" | "problem"> | undefined;
	timesteps: readonly string[];
	computing: boolean;
}) {
	const { t, i18n } = useLingui();
	const quiet = (text: string) => (
		<span className="text-foreground-secondary">{text}</span>
	);
	const waiting = quiet(t`Still being worked out`);
	if (outcome === undefined) return computing ? waiting : quiet("—");
	const { value, problem } = outcome;
	if (problem)
		return <span className="text-destructive">{problem.message}</span>;
	if (value === null) return quiet("—");
	if (computing && hasNoValue(value)) return waiting;
	const byComponent = value.dimensions.includes("components");
	const overTime = value.dimensions.includes("time");
	if (!byComponent && !overTime) {
		if (value.rows.length === 0) return quiet("—");
		const total = value.rows[0]?.total;
		return (
			<OverviewListValue
				value={
					typeof total === "number" && Number.isFinite(total)
						? summaryNumber(i18n, total)
						: cellText(i18n, total)
				}
				unit={cardUnit(unit)}
			/>
		);
	}
	if (value.rows.length === 0)
		return quiet(byComponent ? t`No component matched` : t`No value`);
	const components = value.rows.length;
	const steps = timesteps.length;
	let words: string;
	if (byComponent && overTime)
		words = t`${plural(components, { one: "# component", other: "# components" })} · ${plural(steps, { one: "# timestep", other: "# timesteps" })}`;
	else if (byComponent)
		words = t`${plural(components, { one: "# component", other: "# components" })}`;
	else words = t`${plural(steps, { one: "# value", other: "# values" })}`;
	return <OverviewListValue value={words} unit={cardUnit(unit)} />;
}
