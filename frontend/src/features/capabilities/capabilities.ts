import { getGetCapabilitiesSuspenseQueryOptions } from "#/sdk/generated/capabilities/capabilities";

// Read once per page load: a restart onto other storage shows on the next load.
export function capabilitiesQueryOptions() {
	return getGetCapabilitiesSuspenseQueryOptions({
		query: { staleTime: Number.POSITIVE_INFINITY },
	});
}
