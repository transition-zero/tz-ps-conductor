import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { ReadFailed } from "@/features/networks/read-failed";
import { CustomStatistic } from "@/features/statistics/custom-statistic";
import { derivedValuesQueryOptions } from "@/features/statistics/derived-values";
import { ResultsExpired } from "@/features/statistics/results-expired";
import {
	BY_COMPONENT_TYPE,
	isResultsExpired,
	measureLabel,
	measuresComputing,
	measuresQueryOptions,
} from "@/features/statistics/utils";
import { Skeleton } from "@/ui/skeleton";

export interface CustomStatisticsProps {
	network: Network;
	// An earlier version, read only.
	earlier: boolean;
}

export function CustomStatistics({ network, earlier }: CustomStatisticsProps) {
	const { t, i18n } = useLingui();
	const headingId = useId();
	const saved = network.derived_values ?? [];
	const runId = network.results_run_id ?? undefined;
	const reading = runId !== undefined && saved.length > 0;
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	// A version's derived values do not say whether its run's measures are still being
	// worked out, so the run's own read does; one that calls a measure waits on it.
	const measures = useQuery({
		...measuresQueryOptions(runId ?? "", {
			group_by: [BY_COMPONENT_TYPE],
			filters: {},
		}),
		enabled: reading && capabilities.data?.run_measures.is_available === true,
	});
	const computing = measuresComputing(measures.data, measures.error);
	const results = useQuery({
		...derivedValuesQueryOptions(
			network.project,
			network.name,
			network.version_id,
			computing,
		),
		enabled: reading,
	});
	// The poll that sees the last measure arrive reads the values it left out.
	const wasComputing = useRef(false);
	const { refetch } = results;
	useEffect(() => {
		if (wasComputing.current && !computing) void refetch();
		wasComputing.current = computing;
	}, [computing, refetch]);
	let body: ReactNode;
	if (saved.length === 0)
		body = (
			<p className="text-foreground-secondary text-sm">
				{t`No custom statistics`}
			</p>
		);
	else if (runId === undefined)
		body = (
			<List>
				{saved.map((statistic) => (
					<CustomStatistic
						key={statistic.name}
						network={network.name}
						statistic={statistic}
						outcome={undefined}
						unread={
							earlier
								? t`No solve wrote this version's results.`
								: t`Solve the network to see its value.`
						}
						timesteps={[]}
					/>
				))}
			</List>
		);
	else if (isResultsExpired(results.error))
		body = <ResultsExpired error={results.error} earlier={earlier} />;
	else if (results.error && results.data === undefined)
		body = (
			<ReadFailed
				title={t`Couldn't read the custom statistics.`}
				error={results.error}
				onRetry={() => void results.refetch()}
			/>
		);
	else if (results.data === undefined)
		body = (
			<div role="status" aria-label={t`Loading custom statistics`}>
				<Skeleton className="h-32 w-full rounded-xl bg-foreground/8" />
			</div>
		);
	else
		body = (
			<>
				{computing && (
					<p
						role="status"
						aria-label={t`Still being worked out`}
						className="text-foreground-secondary text-sm"
					>
						{t`Still being worked out from the solve: ${(
							measures.data?.measures_computing ?? []
						)
							.map((each) => measureLabel(i18n, each))
							.join(", ")}`}
					</p>
				)}
				<List>
					{results.data.derived_values.map((statistic) => (
						<CustomStatistic
							key={statistic.name}
							network={network.name}
							statistic={statistic}
							outcome={statistic}
							timesteps={results.data.timesteps}
						/>
					))}
				</List>
			</>
		);
	return (
		<section aria-labelledby={headingId} className="flex flex-col gap-3">
			<h2 id={headingId} className="font-semibold text-lg">
				{t`Custom statistics`}
			</h2>
			{body}
		</section>
	);
}

function List({ children }: { children: ReactNode }) {
	return <div className="flex flex-col gap-4">{children}</div>;
}
