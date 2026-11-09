import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { getGetNetworkVersionQueryOptions } from "@tz-ps-composer/sdk/generated/networks/networks";

// A `versions/$version` URL is always an earlier version: its `beforeLoad` redirects the
// current one away and has already fetched this query.
export function useReadOnlyVersion() {
	const { project = "", name = "", version } = useParams({ strict: false });
	const { data } = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, version ?? ""),
		enabled: version !== undefined,
	});
	return version !== undefined && data
		? { version_id: data.version_id, version_number: data.version_number }
		: null;
}
