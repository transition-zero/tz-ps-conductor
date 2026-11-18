import { QueryClient } from "@tanstack/react-query";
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

// Orval keys start with the request path, so a path prefix covers a resource and everything under it.
export function invalidatePath(queryClient: QueryClient, path: string) {
	return queryClient.invalidateQueries({
		predicate: ({ queryKey: [key] }) =>
			typeof key === "string" && (key === path || key.startsWith(`${path}/`)),
	});
}

export function updateListItems<T>(
	queryClient: QueryClient,
	path: string,
	update: (item: T) => T,
) {
	queryClient.setQueriesData<{ items: T[] }>(
		{ predicate: ({ queryKey: [key] }) => key === path },
		(page) => page && { ...page, items: page.items.map(update) },
	);
}

export function removeListItems<T>(
	queryClient: QueryClient,
	path: string,
	match: (item: T) => boolean,
) {
	queryClient.setQueriesData<{ items: T[]; total?: number }>(
		{ predicate: ({ queryKey: [key] }) => key === path },
		(page) => {
			if (!page) return page;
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
