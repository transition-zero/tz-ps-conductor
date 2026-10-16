import type { QueryClient, QueryKey } from "@tanstack/react-query";

// For a loader whose answer another tab or a server restart may have changed, so the
// cache cannot stand in. It calls `read` itself rather than through `fetchQuery`, which
// would join a read of the same key already in flight. A page reads with an abort
// signal, so when that page goes the joined read is cancelled, the cache reverts, and
// the loader gets a rejection or the old answer.
export async function fetchFresh<T>(
	queryClient: QueryClient,
	queryKey: QueryKey,
	read: () => Promise<T>,
): Promise<T> {
	const answer = await read();
	queryClient.setQueryData(queryKey, answer);
	return answer;
}
