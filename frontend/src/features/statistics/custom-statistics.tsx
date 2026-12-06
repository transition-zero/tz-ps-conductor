import { useLingui } from "@lingui/react/macro";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, useId } from "react";
import { ReadFailed } from "@/features/networks/read-failed";
import { CustomStatistic } from "@/features/statistics/custom-statistic";
import { ResultsExpired } from "@/features/statistics/results-expired";
import { useDerivedValueResults } from "@/features/statistics/use-derived-value-results";
import { isResultsExpired } from "@/features/statistics/utils";
import { Skeleton } from "@/ui/skeleton";

export interface CustomStatisticsProps {
	network: Network;
	earlier: boolean;
}

export function CustomStatistics({ network, earlier }: CustomStatisticsProps) {
	const { t } = useLingui();
	const headingId = useId();
	const saved = network.derived_values ?? [];
	const { results } = useDerivedValueResults(network);
	let body: ReactNode;
	if (saved.length === 0)
		body = (
			<p className="text-foreground-secondary text-sm">
				{t`No custom statistics`}
			</p>
		);
	else if (!network.results_run_id)
		body = (
			<>
				<p className="text-foreground-secondary text-sm">
					{earlier
						? t`No solve wrote this version's results.`
						: t`Solve the network to see its value.`}
				</p>
				<List>
					{saved.map((statistic) => (
						<CustomStatistic
							key={statistic.name}
							network={network.name}
							statistic={statistic}
							outcome={undefined}
							timesteps={[]}
						/>
					))}
				</List>
			</>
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
