import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { OverviewListSection } from "@/features/networks/overview-list";
import { statisticsLink } from "@/features/shell/tab-links";
import { BuiltInTotals } from "@/features/statistics/built-in-totals";
import { CustomStatisticsSummary } from "@/features/statistics/custom-statistics-summary";
import {
	holdsResults,
	isNotSolved,
} from "@/features/statistics/derived-values";
import {
	TOTALS,
	useNetworkMeasures,
} from "@/features/statistics/use-network-measures";
import {
	Card,
	CardAction,
	CardContent,
	CardHeader,
	CardTitle,
} from "@/ui/card";
import { ArrowRight } from "@/ui/icons";

export interface StatisticsCardProps {
	network: Network;
	// An earlier version, read only; the current one when undefined.
	version?: string;
}

export function StatisticsCard({ network, version }: StatisticsCardProps) {
	const { t } = useLingui();
	const { project, name } = network;
	const earlier = version !== undefined;
	const link = statisticsLink(project, name, version ?? null);
	const { runMeasures, measures } = useNetworkMeasures(network, TOTALS);
	// The server refuses a version that holds no results, so the read that draws the
	// rows is the one answer to whether there are any. A server that keeps no measures
	// never makes that read, and the version's own status answers instead.
	const noResults =
		runMeasures?.is_available === false
			? !holdsResults(network)
			: isNotSolved(measures.error);
	return (
		<Card aria-label={t`Statistics`}>
			<CardHeader>
				<CardTitle>{t`Statistics`}</CardTitle>
				<CardAction>
					<Link
						{...link}
						className="inline-flex items-center gap-1 text-sm font-medium whitespace-nowrap text-brand underline-offset-4 hover:underline"
					>
						{t`Open table`}
						<ArrowRight className="size-3.5" />
					</Link>
				</CardAction>
			</CardHeader>
			<CardContent className="flex flex-col gap-4 p-4">
				{noResults ? (
					<p className="text-sm text-muted-foreground">
						{earlier ? t`This version holds no results.` : t`No solve yet.`}
					</p>
				) : (
					<>
						<OverviewListSection
							label={t({ message: "Built-in", context: "statistics" })}
						>
							<BuiltInTotals network={network} link={link} earlier={earlier} />
						</OverviewListSection>
						{(network.derived_values ?? []).length > 0 && (
							<OverviewListSection
								label={t({ message: "Custom", context: "statistics" })}
							>
								<CustomStatisticsSummary
									network={network}
									link={link}
									earlier={earlier}
								/>
							</OverviewListSection>
						)}
					</>
				)}
			</CardContent>
		</Card>
	);
}
