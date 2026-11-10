import { useQuery } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-composer/sdk/generated/capabilities/capabilities";

// A read still pending, or one that failed, counts as keeping history: that shows what
// a git-backed server shows.
export function useKeepsHistory() {
	const { data } = useQuery(getGetCapabilitiesQueryOptions());
	return data?.network_history.is_available !== false;
}
