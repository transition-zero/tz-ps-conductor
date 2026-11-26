import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect } from "react";
import { isRetired } from "@/features/networks/utils";

/**
 * Reads the current network again when a read of its version answers that the version
 * was retired, so the new version replaces it. Off for an earlier version. True while
 * that read runs, when the caller hides the retired read's error.
 */
export function useRefreshRetired(
	project: string,
	name: string,
	current: boolean,
	...errors: unknown[]
): boolean {
	const queryClient = useQueryClient();
	const retired = current && errors.some(isRetired);
	const fetching =
		useIsFetching({
			queryKey: getGetNetworkQueryKey(project, name),
			exact: true,
		}) > 0;
	useEffect(() => {
		if (retired)
			void queryClient.invalidateQueries(
				{ queryKey: getGetNetworkQueryKey(project, name), exact: true },
				// Another retired read must not restart the one already running.
				{ cancelRefetch: false },
			);
	}, [retired, queryClient, project, name]);
	return retired && fetching;
}
