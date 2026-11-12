import type { QueryClient } from "@tanstack/react-query";

// Every project, network and version query: their keys all start with /projects.
export function invalidateProjects(queryClient: QueryClient) {
	return queryClient.invalidateQueries({
		predicate: ({ queryKey: [key] }) =>
			typeof key === "string" && key.startsWith("/projects"),
	});
}
