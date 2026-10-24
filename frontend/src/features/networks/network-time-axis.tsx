import { useQuery } from "@tanstack/react-query";
import { formatCount } from "#/lib/format-number";
import type { Network } from "#/sdk/generated/model/network";
import type { NetworkSeriesIndex } from "#/sdk/generated/model/networkSeriesIndex";
import { getGetNetworkSeriesIndexQueryOptions } from "#/sdk/generated/networks/networks";
import { PageSection } from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";
import { EditTimeAxisButton } from "./edit-time-axis-dialog";
import { spanOf, stepWords } from "./timesteps";

function seriesCount(index: NetworkSeriesIndex): number {
	let count = 0;
	for (const attributes of Object.values(index.series)) {
		for (const components of Object.values(attributes)) {
			count += Object.keys(components).length;
		}
	}
	return count;
}

function stepOf(timesteps: readonly string[]): string {
	if (timesteps.length < 2) {
		return "One timestep";
	}
	const span = spanOf(timesteps);
	if (span === undefined) {
		return "Irregular";
	}
	const words = stepWords(span.every, span.unit);
	return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

export function NetworkTimeAxis({ network }: { network: Network }) {
	const timesteps = network.timesteps ?? [];
	const index = useQuery(
		getGetNetworkSeriesIndexQueryOptions(network.project, network.name),
	);

	return (
		<PageSection
			title="Time axis"
			actions={<EditTimeAxisButton network={network} />}
			className="rounded-xl border p-4"
		>
			{timesteps.length === 0 && (
				<p className="text-muted-foreground text-sm">
					No time axis. A solve uses the one its framework sets.
				</p>
			)}
			<dl className="grid w-fit grid-cols-[auto_auto] gap-x-6 gap-y-1 text-sm">
				{timesteps.length > 0 && (
					<>
						<dt className="text-muted-foreground">Timesteps</dt>
						<dd className="tabular-nums">{formatCount(timesteps.length)}</dd>
						<dt className="text-muted-foreground">Step</dt>
						<dd>{stepOf(timesteps)}</dd>
						<dt className="text-muted-foreground">First</dt>
						<dd className="font-mono">{timesteps[0]}</dd>
						<dt className="text-muted-foreground">Last</dt>
						<dd className="font-mono">{timesteps[timesteps.length - 1]}</dd>
					</>
				)}
				<dt className="text-muted-foreground">Input series</dt>
				<dd>
					{index.isPending ? (
						<Skeleton className="h-4 w-16" />
					) : index.isError ? (
						<span className="text-muted-foreground">Unavailable</span>
					) : seriesCount(index.data) === 0 ? (
						"None"
					) : (
						`${formatCount(seriesCount(index.data))} held`
					)}
				</dd>
			</dl>
		</PageSection>
	);
}
