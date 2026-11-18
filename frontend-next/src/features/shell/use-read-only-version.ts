import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { getGetNetworkVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";

// The network's own URL is the only address of its current version: the version layout's
// `beforeLoad` redirects the current id there, so a `versions/$version` URL is always an
// earlier, read-only version, and that `beforeLoad` has already fetched this query.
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
