import { getListComponentsSuspenseQueryOptions } from "#/sdk/generated/components/components";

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

// The latest version's rows with the outputs of its solve beside them.
export function componentRowsWithOutputsQueryOptions(
	project: string,
	network: string,
	type: string,
) {
	return getListComponentsSuspenseQueryOptions(project, network, type, {
		outputs: true,
	});
}
