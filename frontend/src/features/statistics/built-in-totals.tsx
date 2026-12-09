import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { LinkOptions } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkMeasuresQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getGetRunQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { type ReactNode, useEffect, useRef } from "react";
import { FieldHelp } from "@/features/forms/field-help";
import {
	OverviewList,
	OverviewListMore,
	OverviewListRow,
	OverviewListValue,
} from "@/features/networks/overview-list";
import { ReadFailed } from "@/features/networks/read-failed";
import { formatObjective, isInFlight } from "@/features/runs/utils";
import { ResultsExpired } from "@/features/statistics/results-expired";
import {
	TOTALS,
	useNetworkMeasures,
} from "@/features/statistics/use-network-measures";
import {
	cardMeasures,
	cardUnit,
	isResultsExpired,
	measureLabel,
} from "@/features/statistics/utils";
import { problemOf } from "@/lib/errors";
import { summaryNumber } from "@/lib/format-number";
import { Button } from "@/ui/button";
import { Skeleton } from "@/ui/skeleton";

export function BuiltInTotals({
	network,
	link,
	earlier,
}: {
	network: Network;
	link: LinkOptions;
	earlier: boolean;
}) {
	const { t, i18n } = useLingui();
	const runId = network.results_run_id ?? undefined;
	const {
		capabilities,
		runMeasures,
		measures: totals,
	} = useNetworkMeasures(network, earlier, TOTALS);
	const run = useQuery({
		...getGetRunQueryOptions(runId ?? ""),
		// A version a file brought in holds results and names no run, so there is no
		// objective to read and no row to draw.
		enabled: runId !== undefined,
		// A record cached while the solve ran predates the objective it reached.
		refetchOnMount: ({ state }) => (isInFlight(state.data) ? "always" : true),
	});
	// A read again after a failure clears its error, so the count says it has failed.
	// A cached record of a solve still running has no objective to show in its place.
	const runFailed =
		(run.data === undefined && run.errorUpdateCount > 0) ||
		(run.isError && isInFlight(run.data));
	// The retry button leaves once the read succeeds, so the focus it held goes to the row.
	const retryFocused = useRef(false);
	const objectiveLink = useRef<HTMLAnchorElement>(null);
	useEffect(() => {
		if (runFailed || !retryFocused.current) return;
		retryFocused.current = false;
		objectiveLink.current?.focus();
	}, [runFailed]);
	const described = useQuery(
		getGetFrameworkMeasuresQueryOptions(network.framework),
	);
	const descriptions = new Map(
		[
			...(described.data?.measures ?? []),
			...(described.data?.built_ins ?? []),
		].map(({ name, description }) => [name, description]),
	);

	const expired = isResultsExpired(totals.error);
	const skeleton = (
		<div
			role="status"
			aria-label={t`Loading statistics`}
			className="flex flex-col gap-3 rounded-inset bg-background px-3 py-3"
		>
			<Skeleton className="h-4 w-40 bg-foreground/8" />
			<Skeleton className="h-4 w-56 bg-foreground/8" />
		</div>
	);
	let below: ReactNode = null;
	if (runMeasures === undefined)
		below = capabilities.error ? (
			<ReadFailed
				title={t`Couldn't read the statistics.`}
				error={capabilities.error}
				onRetry={() => void capabilities.refetch()}
			/>
		) : (
			skeleton
		);
	else if (!runMeasures.is_available)
		below = (
			<div className="flex flex-col gap-1 text-sm">
				<p>
					{t`Built-in statistics need run values, which this server does not keep.`}
				</p>
				<p className="text-muted-foreground">{runMeasures.detail}</p>
			</div>
		);
	else if (expired)
		below = <ResultsExpired error={totals.error} earlier={earlier} />;
	else if (totals.error)
		below = (
			<ReadFailed
				title={t`Couldn't read the statistics.`}
				error={totals.error}
				onRetry={() => void totals.refetch()}
			/>
		);
	else if (totals.data === undefined) below = skeleton;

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
	if (runFailed) {
		const retrying = run.isFetching;
		objectiveAside = (
			<div className="flex min-w-0 max-w-1/2 flex-wrap items-center justify-end gap-x-2 gap-y-1 text-end">
				<span role="alert" className="text-foreground-secondary">
					{retrying
						? t`Reading the objective again…`
						: (problemOf(run.error)?.detail ?? t`Couldn't read the objective.`)}
				</span>
				<Button
					variant="outline"
					size="xs"
					aria-label={t`Try again to read the objective`}
					aria-busy={retrying}
					onFocus={() => {
						retryFocused.current = true;
					}}
					onBlur={() => {
						retryFocused.current = false;
					}}
					aria-disabled={retrying}
					onClick={() => {
						if (!retrying) void run.refetch();
					}}
				>
					{t`Try again`}
				</Button>
			</div>
		);
	} else if (run.data === undefined)
		objectiveAside = (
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
	const offered =
		runMeasures?.is_available && !expired ? (totals.data?.measures ?? []) : [];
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
				{runId !== undefined && (
					<OverviewListRow
						link={link}
						linkRef={objectiveLink}
						name={t`Objective`}
						value={objectiveValue}
						help={objectiveAside}
					/>
				)}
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
			{below}
		</div>
	);
}
