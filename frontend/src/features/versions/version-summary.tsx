import { useQuery } from "@tanstack/react-query";
import {
	heldTypes,
	singular,
	typeLabel,
} from "#/features/components/type-label";
import { spanOf, stepWords } from "#/features/networks/timesteps";
import { RunPill } from "#/features/runs/run-status";
import { formatCount, plural } from "#/lib/format-number";
import type { Network } from "#/sdk/generated/model/network";
import { getGetNetworkQueryOptions } from "#/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "#/sdk/generated/registry/registry";
import { getGetRunQueryOptions } from "#/sdk/generated/runs/runs";
import { Skeleton } from "#/ui/components/skeleton";

export function versionBodyQueryOptions(
	project: string,
	name: string,
	version: string,
) {
	// A version never changes, so its body is read once.
	return getGetNetworkQueryOptions(
		project,
		name,
		{ version },
		{ query: { staleTime: Number.POSITIVE_INFINITY } },
	);
}

function axisWords(labels: readonly string[]): string {
	const [first] = labels;
	const last = labels[labels.length - 1];
	if (first === undefined || last === undefined) {
		return "No time axis";
	}
	if (labels.length === 1) {
		return `1 timestep, ${first}`;
	}
	const span = spanOf(labels);
	const step =
		span === undefined ? "irregular" : stepWords(span.every, span.unit);
	return `${plural(labels.length, "timestep")}, ${first} to ${last}, ${step}`;
}

function ComponentCounts({ network }: { network: Network }) {
	const types = useQuery(
		getListFrameworkComponentTypesQueryOptions(network.framework),
	);
	const counts = network.component_counts ?? {};
	if (types.isPending) {
		return <Skeleton className="h-4 w-40" />;
	}
	if (types.data === undefined) {
		const tokens = Object.keys(counts).filter(
			(token) => (counts[token] ?? 0) > 0,
		);
		return tokens.length === 0
			? "No components"
			: tokens
					.map(
						(token) =>
							`${typeLabel(token)}: ${formatCount(counts[token] ?? 0)}`,
					)
					.join(", ");
	}
	const held = heldTypes(types.data.items, counts);
	if (held.length === 0) {
		return "No components";
	}
	return held
		.map((type) =>
			plural(
				counts[type.url_token] ?? 0,
				singular(type.component_type),
				typeLabel(type.url_token),
			),
		)
		.join(", ");
}

function Outcome({ runId }: { runId: string }) {
	const run = useQuery(getGetRunQueryOptions(runId));
	if (run.isPending) {
		return <Skeleton className="h-6 w-24 rounded-full" />;
	}
	return run.isError ? (
		<span className="text-muted-foreground">Unavailable</span>
	) : (
		<RunPill run={run.data} />
	);
}

/** `network` is the body read at the version summarised. */
export function VersionSummary({
	network,
	runId,
}: {
	network: Network;
	runId?: string | null;
}) {
	return (
		<dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1 text-sm">
			<dt className="text-muted-foreground">Time axis</dt>
			<dd className="tabular-nums">{axisWords(network.timesteps ?? [])}</dd>
			<dt className="text-muted-foreground">Components</dt>
			<dd className="tabular-nums">
				<ComponentCounts network={network} />
			</dd>
			{runId != null && (
				<>
					<dt className="text-muted-foreground">Outcome</dt>
					<dd>
						<Outcome runId={runId} />
					</dd>
				</>
			)}
		</dl>
	);
}
