import { useQueryClient } from "@tanstack/react-query";
import {
	getGetNetworkQueryKey,
	getGetNetworkVersionQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect } from "react";

/** How often the network is read again while a figure is still to be worked out. */
const EVERY_MS = 30_000;

/**
 * Reads the network again while one of its figures is not worked out yet, so the page
 * stops saying so once the filling job answers it. An earlier version is read on its own
 * key, because that is where its page reads the metadata from.
 */
export function useRefreshUnfilled(
	project: string,
	name: string,
	version: string | undefined,
	unfilled: boolean,
): void {
	const queryClient = useQueryClient();
	useEffect(() => {
		if (!unfilled) return;
		const key =
			version === undefined
				? getGetNetworkQueryKey(project, name)
				: getGetNetworkVersionQueryKey(project, name, version);
		const timer = setInterval(() => {
			// A read still running keeps going: cancelling it would start another, and a read
			// slower than this interval would then never finish.
			void queryClient.invalidateQueries(
				{ queryKey: key, exact: true },
				{ cancelRefetch: false },
			);
		}, EVERY_MS);
		return () => clearInterval(timer);
	}, [unfilled, project, name, version, queryClient]);
}
