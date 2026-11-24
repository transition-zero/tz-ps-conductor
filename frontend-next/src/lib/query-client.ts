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

const underPath =
	(path: string) =>
	({ queryKey: [key] }: { queryKey: readonly unknown[] }) =>
		typeof key === "string" && (key === path || key.startsWith(`${path}/`));

export function invalidatePath(queryClient: QueryClient, path: string) {
	return queryClient.invalidateQueries({ predicate: underPath(path) });
}

export function invalidateUnder(queryClient: QueryClient, path: string) {
	return queryClient.invalidateQueries({
		predicate: (query) => query.queryKey[0] !== path && underPath(path)(query),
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

export function removePath(queryClient: QueryClient, path: string) {
	queryClient.removeQueries({ predicate: underPath(path), type: "inactive" });
}
