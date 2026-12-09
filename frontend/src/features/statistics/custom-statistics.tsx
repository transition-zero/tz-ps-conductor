import { useLingui } from "@lingui/react/macro";
import type {
	DerivedValue,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, useId } from "react";
import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";
import { ReadFailed } from "@/features/networks/read-failed";
import { AddCustomStatistic } from "@/features/statistics/add-custom-statistic";
import { CustomStatistic } from "@/features/statistics/custom-statistic";
import { CustomStatisticActions } from "@/features/statistics/custom-statistic-actions";
import { isNotSolved } from "@/features/statistics/derived-values";
import { useDerivedValueResults } from "@/features/statistics/use-derived-value-results";
import { Skeleton } from "@/ui/skeleton";

export interface CustomStatisticsProps {
	network: Network;
	earlier: boolean;
}

export function CustomStatistics({ network, earlier }: CustomStatisticsProps) {
	const { t } = useLingui();
	const headingId = useId();
	const saved = network.derived_values ?? [];
	const access = useDraftAccessOf({
		project: network.project,
		name: network.name,
	});
	const edits = !earlier && (access === undefined || access === "writer");
	const { results } = useDerivedValueResults(
		network,
		earlier ? (network.version_id ?? undefined) : undefined,
	);
	const actions = !edits
		? undefined
		: (name: string) => (
				<CustomStatisticActions
					network={network}
					statistic={name}
					place="tab"
				/>
			);
	const outcomes = new Map(
		(results.data?.derived_values ?? []).map((each) => [each.name, each]),
	);
	// A save that leaves the results key as it was leaves the old outcome under the new text.
	// A refetch that says the network is not solved leaves the old data in place.
	const noSolve = isNotSolved(results.error);
	const outcomeOf = ({ name, expression }: DerivedValue) => {
		if (noSolve) return undefined;
		const outcome = outcomes.get(name);
		return outcome?.expression === expression ? outcome : undefined;
	};
	const reading =
		results.isFetching &&
		saved.some((each) => outcomes.has(each.name) && !outcomeOf(each));
	let notice: ReactNode = null;
	if (noSolve)
		notice = (
			<p className="text-foreground-secondary text-sm">
				{earlier
					? t`This version holds no results.`
					: t`Solve the network to see its value.`}
			</p>
		);
	else if (results.data === undefined)
		notice = results.error ? (
			<ReadFailed
				title={t`Couldn't read the custom statistics.`}
				error={results.error}
				onRetry={() => void results.refetch()}
			/>
		) : (
			<div role="status" aria-label={t`Loading custom statistics`}>
				<Skeleton className="h-4 w-48 bg-foreground/8" />
			</div>
		);
	else if (results.error)
		notice = (
			<ReadFailed
				title={t`Couldn't read the custom statistics.`}
				error={results.error}
				onRetry={() => void results.refetch()}
			/>
		);
	else if (reading)
		notice = (
			<div role="status" aria-label={t`Loading custom statistics`}>
				<Skeleton className="h-4 w-48 bg-foreground/8" />
			</div>
		);
	// An earlier version has no actions to keep in place, so it shows nothing until read.
	const loadingEarlier =
		earlier && !noSolve && results.data === undefined && !results.error;
	const body: ReactNode =
		saved.length === 0 ? (
			<p className="text-foreground-secondary text-sm">
				{t`No custom statistics`}
			</p>
		) : loadingEarlier ? (
			<div role="status" aria-label={t`Loading custom statistics`}>
				<Skeleton className="h-32 w-full rounded-xl bg-foreground/8" />
			</div>
		) : (
			<>
				{notice}
				<List>
					{saved.map((statistic) => (
						<CustomStatistic
							key={statistic.name}
							network={network.name}
							statistic={statistic}
							outcome={outcomeOf(statistic)}
							timesteps={results.data?.timesteps ?? []}
							actions={actions?.(statistic.name)}
						/>
					))}
				</List>
			</>
		);
	return (
		<section aria-labelledby={headingId} className="flex flex-col gap-3">
			<div className="flex min-h-8 items-center justify-between gap-2">
				<h2 id={headingId} className="font-semibold text-lg">
					{t`Custom statistics`}
				</h2>
				{edits && (
					<AddCustomStatistic
						project={network.project}
						name={network.name}
						place="tab"
					/>
				)}
			</div>
			{body}
		</section>
	);
}

function List({ children }: { children: ReactNode }) {
	return <div className="flex flex-col gap-4">{children}</div>;
}
