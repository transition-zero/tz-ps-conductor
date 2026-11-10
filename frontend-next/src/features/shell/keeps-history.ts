import { useQuery } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-composer/sdk/generated/capabilities/capabilities";

// A pending or failed read counts as keeping history, as a git-backed server does.
export function useKeepsHistory() {
	const { data } = useQuery(getGetCapabilitiesQueryOptions());
	return data?.network_history.is_available !== false;
}
