import {
	getGetNetworkQueryOptions,
	getGetNetworkSuspenseQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";

export interface VersionRef {
	project: string;
	network: string;
	version: string;
}

// A stored version never changes, so its body is read once.
export function versionBodyQueryOptions(ref: VersionRef) {
	return getGetNetworkQueryOptions(
		ref.project,
		ref.network,
		{ version: ref.version },
		{ query: { staleTime: Number.POSITIVE_INFINITY } },
	);
}

export function versionBodySuspenseQueryOptions(ref: VersionRef) {
	return getGetNetworkSuspenseQueryOptions(
		ref.project,
		ref.network,
		{ version: ref.version },
		{ query: { staleTime: Number.POSITIVE_INFINITY } },
	);
}
