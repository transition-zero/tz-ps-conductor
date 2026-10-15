import type { QueryClient, QueryKey } from "@tanstack/react-query";

// For a loader whose answer another tab or a server restart may have changed, so the
// cache cannot stand in. `read` must take no abort signal: with one, the page being
// left unsubscribes the last observer mid-read, which cancels it, and the loader gets
// the cached answer back.
export function fetchFresh<T>(
	queryClient: QueryClient,
	queryKey: QueryKey,
	read: () => Promise<T>,
): Promise<T> {
	return queryClient.fetchQuery({ queryKey, queryFn: read, staleTime: 0 });
}
