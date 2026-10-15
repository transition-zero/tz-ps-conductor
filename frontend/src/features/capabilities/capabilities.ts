import type { QueryClient } from "@tanstack/react-query";
import {
	getCapabilities,
	getGetCapabilitiesSuspenseQueryOptions,
} from "#/sdk/generated/capabilities/capabilities";
import type { Capabilities } from "#/sdk/generated/model/capabilities";

// The read takes no abort signal. With one, the page being left unsubscribes the last
// observer mid-read, which cancels it, and the next page's loader gets the old answer.
export function capabilitiesQueryOptions() {
	return {
		...getGetCapabilitiesSuspenseQueryOptions(),
		queryFn: () => getCapabilities(),
	};
}

// Read again on every navigation, so an open tab sees a restart onto other storage.
// The route answers an ETag with no-cache, so the browser revalidates and a repeat
// read is a 304.
export function loadCapabilities(queryClient: QueryClient) {
	return queryClient.fetchQuery({
		...capabilitiesQueryOptions(),
		staleTime: 0,
	});
}

// A read still pending, or one that failed, counts as keeping history: that shows what
// a git-backed server shows.
export function keepsHistory(capabilities: Capabilities | undefined): boolean {
	return capabilities?.network_history.is_available !== false;
}
