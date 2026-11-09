import type { QueryClient } from "@tanstack/react-query";
import type { Network } from "@tz-ps-composer/sdk/generated/model/network";
import { getListNetworksQueryKey } from "@tz-ps-composer/sdk/generated/networks/networks";
import { isNetworkQuery } from "#/features/networks/network-query";

export function ifMatch(
	version: Network["version_id"],
): Record<string, string> {
	return version ? { "If-Match": `"${version}"` } : {};
}

// Every read under the network's path, its series included, and the project's list.
export async function settle(
	queryClient: QueryClient,
	{ project, name }: Pick<Network, "project" | "name">,
) {
	await Promise.all([
		queryClient.invalidateQueries({
			predicate: ({ queryKey }) => isNetworkQuery(queryKey, project, name),
		}),
		queryClient.invalidateQueries({
			queryKey: getListNetworksQueryKey(project),
		}),
	]);
}
