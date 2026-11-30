import { useQuery } from "@tanstack/react-query";
import { getGetNetworkVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";

// Undefined while it is read, and for a version the server no longer holds.
export function useVersionNumber(
	project: string,
	name: string,
	versionId: string | undefined,
): number | undefined {
	return useQuery({
		...getGetNetworkVersionQueryOptions(project, name, versionId ?? ""),
		enabled: versionId !== undefined,
	}).data?.version_number;
}
