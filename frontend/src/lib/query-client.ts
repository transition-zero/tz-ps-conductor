import {
	type DefaultError,
	isCancelledError,
	QueryClient,
	type QueryExecuteOptions,
	type QueryKey,
} from "@tanstack/react-query";
import { isClientError } from "@/lib/errors";

export function createQueryClient() {
	return new QueryClient({
		defaultOptions: {
			queries: {
				staleTime: 30_000,
				retry: (failureCount, error) =>
					!isClientError(error) && failureCount < 3,
			},
		},
	});
}

/**
 * A cache reset cancels a read in flight, and TanStack Query answers it with a
 * `CancelledError` that reaches the router as a bare error screen.
 */
export async function queryAgainIfCancelled<
	TQueryFnData,
	TError = DefaultError,
	TData = TQueryFnData,
	TQueryData = TQueryFnData,
	TQueryKey extends QueryKey = QueryKey,
	TPageParam = never,
>(
	queryClient: QueryClient,
	options: QueryExecuteOptions<
		TQueryFnData,
		TError,
		TData,
		TQueryData,
		TQueryKey,
		TPageParam
	>,
): Promise<TData> {
	try {
		return await queryClient.query(options);
	} catch (error) {
		if (!isCancelledError(error)) throw error;
		return await queryClient.query(options);
	}
}

// Orval keys start with the request path, so a path prefix covers a resource and everything under it.
const underPath =
	(path: string) =>
	({ queryKey: [key] }: { queryKey: readonly unknown[] }) =>
		typeof key === "string" && (key === path || key.startsWith(`${path}/`));

const invalidatedUnder = new WeakMap<QueryClient, Map<string, number>>();

function recordInvalidatedUnder(queryClient: QueryClient, path: string) {
	const times = invalidatedUnder.get(queryClient) ?? new Map<string, number>();
	invalidatedUnder.set(queryClient, times.set(path, Date.now()));
}

/**
 * When `invalidatePath` or `invalidateUnder` last ran for `path` on this client, as
 * `Date.now()`.
 */
export function lastInvalidatedUnder(queryClient: QueryClient, path: string) {
	return invalidatedUnder.get(queryClient)?.get(path);
}

export function invalidatePath(queryClient: QueryClient, path: string) {
	recordInvalidatedUnder(queryClient, path);
	return queryClient.invalidateQueries({ predicate: underPath(path) });
}

/**
 * Resets every read under `path`, a mounted one included, so a network made under a
 * reused name reads nothing of the deleted one's. `removePath` spares a mounted read,
 * and `invalidatePath` does not refetch a `staleTime: "static"` one.
 */
export function resetPath(queryClient: QueryClient, path: string) {
	recordInvalidatedUnder(queryClient, path);
	return queryClient.resetQueries({ predicate: underPath(path) });
}

export function invalidateUnder(queryClient: QueryClient, path: string) {
	recordInvalidatedUnder(queryClient, path);
	return queryClient.invalidateQueries({
		predicate: (query) => query.queryKey[0] !== path && underPath(path)(query),
	});
}

type ListPage<T> = { items: T[]; total?: number };

/** Applies `update` to each cached page of `path`, an infinite read's pages included. */
function updateListPages<T>(
	queryClient: QueryClient,
	path: string,
	update: (page: ListPage<T>) => ListPage<T>,
) {
	queryClient.setQueriesData<
		ListPage<T> | { pages: ListPage<T>[]; pageParams: unknown[] }
	>({ predicate: ({ queryKey: [key] }) => key === path }, (cached) => {
		if (!cached) return cached;
		if ("pages" in cached)
			return { ...cached, pages: cached.pages.map(update) };
		if (!cached.items) return cached;
		return update(cached);
	});
}

export function updateListItems<T>(
	queryClient: QueryClient,
	path: string,
	update: (item: T) => T,
) {
	updateListPages<T>(queryClient, path, (page) => ({
		...page,
		items: page.items.map(update),
	}));
}

export function removeListItems<T>(
	queryClient: QueryClient,
	path: string,
	match: (item: T) => boolean,
) {
	// A shorter page moves the offset of each page after it, so an infinite read keeps
	// its pages and reads them again.
	queryClient.setQueriesData<ListPage<T>>(
		{ predicate: ({ queryKey: [key] }) => key === path },
		(page) => {
			if (!page?.items) return page;
			const items = page.items.filter((item) => !match(item));
			const removed = page.items.length - items.length;
			if (removed === 0) return page;
			return {
				...page,
				items,
				...(page.total !== undefined && { total: page.total - removed }),
			};
		},
	);
}

// An active read is left for a refresh to refetch, so a page still showing it learns
// what changed.
export function removePath(queryClient: QueryClient, path: string) {
	queryClient.removeQueries({ predicate: underPath(path), type: "inactive" });
}
