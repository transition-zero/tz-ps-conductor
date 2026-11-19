import type { QueryClient } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import { getGetFrameworkComponentTypeQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { componentRowsWithOutputsQueryOptions } from "#/features/components/rows/component-rows";

const OPEN_ROWS_REQUESTS = 2;

// Above this the answer is large enough that reading it for someone who wanted the
// network page only costs more than the wait it saves on the grid.
const PREFETCHED_ROWS_CEILING = 100_000;

type HeldType = { type: string; count: number };

// Fire and forget: the network page must not wait for a component type's rows.
export async function prefetchComponentGrids(
	queryClient: QueryClient,
	network: Network,
): Promise<void> {
	for (const batch of batchesOf(heldTypes(network), OPEN_ROWS_REQUESTS)) {
		await Promise.all(
			batch.flatMap((held) => gridPrefetches(queryClient, network, held)),
		);
	}
}

function heldTypes(network: Network): HeldType[] {
	return Object.entries(network.component_counts ?? {})
		.filter(([, count]) => count > 0)
		.map(([type, count]) => ({ type, count }));
}

function* batchesOf<Item>(items: Item[], size: number): Generator<Item[]> {
	for (let start = 0; start < items.length; start += size) {
		yield items.slice(start, start + size);
	}
}

function gridPrefetches(
	queryClient: QueryClient,
	network: Network,
	held: HeldType,
): Promise<void>[] {
	const fields = queryClient.prefetchQuery(
		withoutRetry(
			getGetFrameworkComponentTypeQueryOptions(network.framework, held.type),
		),
	);
	if (held.count > PREFETCHED_ROWS_CEILING) {
		return [fields];
	}
	return [fields, queryClient.prefetchQuery(rowsPrefetch(network, held.type))];
}

function rowsPrefetch(network: Network, type: string) {
	return withoutRetry(
		componentRowsWithOutputsQueryOptions(network.project, network.name, type),
	);
}

// The real loader reads again when the person opens the grid, so a repeat buys nothing.
function withoutRetry<Options>(options: Options) {
	return { ...options, retry: false as const };
}
