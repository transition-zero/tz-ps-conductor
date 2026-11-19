import type { QueryClient } from "@tanstack/react-query";
import { getListNetworksQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListProjectsQueryKey } from "@tz-ps-conductor/sdk/generated/projects/projects";

// The projects listing carries each project's `network_count`, so a write that adds or
// removes a network refreshes it as well as the project's own network list.
export function invalidateNetworkLists(
	queryClient: QueryClient,
	project: string,
) {
	return Promise.all([
		queryClient.invalidateQueries({
			queryKey: getListNetworksQueryKey(project),
		}),
		queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() }),
	]);
}
