import { useQuery } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { getListNetworkVersionsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { isApiNotFound } from "@/lib/errors";

// The listing is oldest first.
export function useNetworkVersions(project: string, name: string) {
	const versions = useQuery(getListNetworkVersionsQueryOptions(project, name));
	if (isApiNotFound(versions.error)) throw notFound();
	return versions;
}
