import type { QueryKey } from "@tanstack/react-query";
import { getGetNetworkQueryKey } from "#/sdk/generated/networks/networks";

// A generated key opens with its URL path, so every read of the network is the
// network's own path or one under it.
export function isNetworkQuery(
	queryKey: QueryKey,
	project: string,
	name: string,
) {
	const [root] = getGetNetworkQueryKey(project, name);
	const [key] = queryKey;
	return (
		key === root || (typeof key === "string" && key.startsWith(`${root}/`))
	);
}
