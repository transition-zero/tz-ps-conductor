import type { QueryKey } from "@tanstack/react-query";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListRunsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";

export function isNetworkRunsQuery(
	queryKey: QueryKey,
	project: string,
	name: string,
) {
	const [root, params] = queryKey;
	const filter = params as { project?: string; network?: string } | undefined;
	return (
		root === getListRunsQueryKey()[0] &&
		filter?.project === project &&
		filter?.network === name
	);
}

// A generated key opens with its URL path, so this matches the network's own read and
// every read under its path. Reads keyed elsewhere, such as the latest run under
// `/runs`, are not matched.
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
