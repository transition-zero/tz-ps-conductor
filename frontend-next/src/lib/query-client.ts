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
