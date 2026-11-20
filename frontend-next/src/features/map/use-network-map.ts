import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { networkMapQueryOptions } from "@/features/map/utils";

export function useNetworkMap(project: string, name: string, version?: string) {
	const network = useQuery({
		...getGetNetworkQueryOptions(project, name),
		enabled: version === undefined,
	});
	const at = version ?? network.data?.version_id ?? undefined;
	const options = networkMapQueryOptions(project, name, at);
	const map = useQuery({
		...options,
		enabled: version !== undefined || network.data !== undefined,
		// Only on the current version's route, and only from the same network: an
		// earlier version or another network must not open fitted to this one.
		placeholderData: (previous, query) =>
			version === undefined && query?.queryKey[0] === options.queryKey[0]
				? keepPreviousData(previous)
				: undefined,
	});
	return { network, map };
}
