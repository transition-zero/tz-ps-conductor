import type { QueryClient, QueryKey } from "@tanstack/react-query";

export function invalidateAll(
	queryClient: QueryClient,
	queryKeys: readonly QueryKey[],
): Promise<unknown> {
	return Promise.all(
		queryKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
	);
}
