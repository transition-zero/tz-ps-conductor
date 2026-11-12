import type { QueryKey } from "@tanstack/react-query";
import { getGetNetworkQueryKey } from "@tz-ps-composer/sdk/generated/networks/networks";

export function isNetworkQuery([key]: QueryKey, project: string, name: string) {
	const [root] = getGetNetworkQueryKey(project, name);
	return (
		key === root || (typeof key === "string" && key.startsWith(`${root}/`))
	);
}
