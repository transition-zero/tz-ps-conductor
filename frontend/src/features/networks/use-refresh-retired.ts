import { notifyManager, useQueryClient } from "@tanstack/react-query";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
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
	const cache = queryClient.getQueryCache();
	// As useIsFetching, but watching the cache only while a read is retired: every card
	// calls this, and a listener each would hear every query change of every card.
	const watch = useCallback(
		(changed: () => void) =>
			retired ? cache.subscribe(notifyManager.batchCalls(changed)) : () => {},
		[cache, retired],
	);
	const fetching = useSyncExternalStore(
		watch,
		() =>
			retired &&
			queryClient.isFetching({
				queryKey: getGetNetworkQueryKey(project, name),
				exact: true,
			}) > 0,
	);
	// A read already running may have started before the retirement, so this waits for
	// it to end and then asks once, for each network, for a read of its own.
	const asked = useRef<string>(undefined);
	useEffect(() => {
		const network = JSON.stringify([project, name]);
		if (!retired) asked.current = undefined;
		if (!retired || fetching || asked.current === network) return;
		asked.current = network;
		void queryClient.invalidateQueries(
			{ queryKey: getGetNetworkQueryKey(project, name), exact: true },
			// Another retired read joins this read rather than restarting it.
			{ cancelRefetch: false },
		);
	}, [retired, fetching, queryClient, project, name]);
	return retired && fetching;
}
