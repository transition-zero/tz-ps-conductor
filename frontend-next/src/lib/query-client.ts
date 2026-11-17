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
const underPath =
	(path: string) =>
	({ queryKey: [key] }: { queryKey: readonly unknown[] }) =>
		typeof key === "string" && (key === path || key.startsWith(`${path}/`));

export function invalidatePath(queryClient: QueryClient, path: string) {
	return queryClient.invalidateQueries({ predicate: underPath(path) });
}

export function removePath(queryClient: QueryClient, path: string) {
	queryClient.removeQueries({ predicate: underPath(path) });
}
