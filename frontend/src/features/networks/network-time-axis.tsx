import { useQuery } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import { getGetNetworkSeriesIndexQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useMemo } from "react";
import { formatCount, plural } from "#/lib/format-number";
import { PageSection } from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";
import { EditTimeAxisButton } from "./edit-time-axis-dialog";
import { seriesCount } from "./network-components";
import { useTimeAxisWeightings } from "./time-axis-weightings";
import { axisStep, stepWords, timestepLabel } from "./timesteps";

function stepOf(timesteps: readonly string[]): string {
	if (timesteps.length < 2) {
		return "One timestep";
	}
	const span = axisStep(timesteps);
	if (span === undefined) {
		return "Irregular";
	}
	const words = stepWords(span.every, span.unit);
	return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

export function NetworkTimeAxis({ network }: { network: Network }) {
	const timesteps = network.timesteps ?? [];
	const step = useMemo(
		() => stepOf(network.timesteps ?? []),
		[network.timesteps],
	);
	const weightings = useTimeAxisWeightings(network);
	const index = useQuery(
		getGetNetworkSeriesIndexQueryOptions(network.project, network.name),
	);

	return (
		<PageSection
			title={<span className="whitespace-nowrap">Time axis</span>}
			actions={
				<div className="flex flex-wrap gap-2">
					<EditTimeAxisButton network={network} />
					{weightings.actions}
				</div>
			}
			className="rounded-xl border p-4"
		>
			{timesteps.length === 0 ? (
				<p className="text-muted-foreground text-sm">
					No time axis. A solve uses the one its framework sets.
				</p>
			) : (
				<p className="text-sm">
					<span className="font-mono">{timestepLabel(timesteps[0] ?? "")}</span>
					{timesteps.length > 1 && (
						<>
							{" – "}
							<span className="font-mono">
								{timestepLabel(timesteps[timesteps.length - 1] ?? "")}
							</span>
						</>
					)}
					<span className="block text-muted-foreground">
						{`${step} · ${plural(timesteps.length, "timestep")}`}
					</span>
				</p>
			)}
			{weightings.summary}
			<div className="text-sm">
				<span className="text-muted-foreground">Input series</span>{" "}
				{index.isPending ? (
					<Skeleton className="inline-block h-4 w-16 align-middle" />
				) : index.isError ? (
					<span className="text-muted-foreground">Unavailable</span>
				) : seriesCount(index.data) === 0 ? (
					"None"
				) : (
					`${formatCount(seriesCount(index.data))} held`
				)}
			</div>
		</PageSection>
	);
}
