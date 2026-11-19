import { getListComponentsSuspenseQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";

// The whole type in one request, since a list sent without a `limit` holds every
// component. Without a version it is the latest.
export function componentRowsQueryOptions(
	project: string,
	network: string,
	type: string,
	version?: string,
) {
	return getListComponentsSuspenseQueryOptions(
		project,
		network,
		type,
		version === undefined ? undefined : { version },
	);
}

// The rows with the outputs of their solve beside them; without a version, the latest.
export function componentRowsWithOutputsQueryOptions(
	project: string,
	network: string,
	type: string,
	version?: string,
) {
	return getListComponentsSuspenseQueryOptions(project, network, type, {
		outputs: true,
		...(version === undefined ? {} : { version }),
	});
}
