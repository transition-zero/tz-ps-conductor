import type { QueryClient } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import {
	getGetNetworkQueryKey,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { isNetworkQuery } from "#/features/networks/network-query";

export function ifMatch(
	version: Network["version_id"],
): Record<string, string> {
	return version ? { "If-Match": `"${version}"` } : {};
}

// Every read under the network's path, its series included, and the project's list. The
// network and its versions are refetched even when no page shows them: the History reads
// the pair together, and a new network beside the old versions has no current version.
export async function settle(
	queryClient: QueryClient,
	{ project, name }: Pick<Network, "project" | "name">,
) {
	await Promise.all([
		queryClient.invalidateQueries({
			predicate: ({ queryKey }) => isNetworkQuery(queryKey, project, name),
		}),
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey(project, name),
			refetchType: "all",
		}),
		queryClient.invalidateQueries({
			queryKey: getListNetworkVersionsQueryKey(project, name),
			refetchType: "all",
		}),
		queryClient.invalidateQueries({
			queryKey: getListNetworksQueryKey(project),
		}),
	]);
}
