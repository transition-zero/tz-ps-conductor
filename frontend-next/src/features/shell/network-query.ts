import type { QueryKey } from "@tanstack/react-query";
import { getGetNetworkQueryKey } from "@tz-ps-composer/sdk/generated/networks/networks";

// A generated key opens with its URL path, so this matches the network's own read and
// every read under its path, but not the runs list, which is keyed under `/runs`.
export function isNetworkQuery([key]: QueryKey, project: string, name: string) {
	const [root] = getGetNetworkQueryKey(project, name);
	return (
		key === root || (typeof key === "string" && key.startsWith(`${root}/`))
	);
}
