import type { QueryClient } from "@tanstack/react-query";
import {
	getCapabilities,
	getGetCapabilitiesQueryKey,
	getGetCapabilitiesSuspenseQueryOptions,
} from "@tz-ps-composer/sdk/generated/capabilities/capabilities";
import type { Capabilities } from "@tz-ps-composer/sdk/generated/model/capabilities";
import { fetchFresh } from "#/lib/fetch-fresh";

export function capabilitiesQueryOptions() {
	return getGetCapabilitiesSuspenseQueryOptions();
}

// Read again on every navigation, so an open tab sees a restart onto other storage.
// The route answers an ETag with no-cache, so the browser revalidates and a repeat
// read is a 304.
export function loadCapabilities(queryClient: QueryClient) {
	return fetchFresh(queryClient, getGetCapabilitiesQueryKey(), () =>
		getCapabilities(),
	);
}

// A read still pending, or one that failed, counts as keeping history: that shows what
// a git-backed server shows.
export function keepsHistory(capabilities: Capabilities | undefined): boolean {
	return capabilities?.network_history.is_available !== false;
}

// A read still pending, or one that failed, counts as keeping every run, so a note about
// a plan never flashes up on a server that is on a paid plan.
export function keepsRunHistory(
	capabilities: Capabilities | undefined,
): boolean {
	return capabilities?.run_history.is_available !== false;
}
