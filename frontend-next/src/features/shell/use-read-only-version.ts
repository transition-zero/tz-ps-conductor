import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { getGetNetworkVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";

export function useReadOnlyVersion() {
	const { project = "", name = "", version } = useParams({ strict: false });
	const { data } = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, version ?? ""),
		enabled: version !== undefined,
	});
	return version !== undefined && data ? data : null;
}
