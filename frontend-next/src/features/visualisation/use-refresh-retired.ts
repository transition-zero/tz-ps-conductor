import { useQueryClient } from "@tanstack/react-query";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect } from "react";
import { isRetired } from "@/features/networks/utils";

/**
 * Reads the current network again when a read of its version answers that the version
 * was retired, so the new version replaces it. Off for an earlier version.
 */
export function useRefreshRetired(
	project: string,
	name: string,
	current: boolean,
	error: unknown,
) {
	const queryClient = useQueryClient();
	const retired = current && isRetired(error);
	useEffect(() => {
		if (retired)
			void queryClient.invalidateQueries({
				queryKey: getGetNetworkQueryKey(project, name),
				exact: true,
			});
	}, [retired, queryClient, project, name]);
}
