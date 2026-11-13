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

export async function setListItems<T>(
	queryClient: QueryClient,
	queryKey: readonly unknown[],
	update: (item: T) => T,
) {
	await queryClient.cancelQueries({ queryKey });
	const previous = queryClient.getQueriesData<{ items: T[] }>({ queryKey });
	queryClient.setQueriesData<{ items: T[] }>(
		{ queryKey },
		(page) => page && { ...page, items: page.items.map(update) },
	);
	return () => {
		for (const [key, page] of previous) queryClient.setQueryData(key, page);
	};
}
