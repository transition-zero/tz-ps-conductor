import type { QueryClient } from "@tanstack/react-query";

// A generated key opens with its URL path, so everything under a record shares its prefix.
export function removeQueriesUnder(queryClient: QueryClient, path: string) {
	queryClient.removeQueries({
		predicate: ({ queryKey: [key] }) =>
			key === path || (typeof key === "string" && key.startsWith(`${path}/`)),
	});
}
