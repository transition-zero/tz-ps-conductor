import { useQuery } from "@tanstack/react-query";
import type { NetworkResults } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkResultsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { problemOf } from "@/lib/errors";

export interface NetworkResultsRead {
	// Undefined until read, while the last read failed, and while `read` is off, though
	// an earlier answer stays cached.
	data?: NetworkResults;
	// While a read is under way, a retry after a failure or one waiting for the
	// connection among them.
	loading: boolean;
	// Where the read failed other than for want of a solve, with the problem's detail
	// when it has one.
	failure?: { detail?: string };
}

/** The results of `versionId`, without series, read only while `read`: the caller's word that they are shown and the version is solved. */
export function useNetworkResults(
	project: string,
	name: string,
	versionId: string | undefined,
	read: boolean,
): NetworkResultsRead {
	const query = useQuery({
		...getGetNetworkResultsQueryOptions(project, name, {
			series: false,
			...(versionId !== undefined && { version: versionId }),
		}),
		enabled: read && versionId !== undefined,
	});
	const problem = problemOf(query.error);
	return {
		loading: query.isFetching || query.isPaused,
		// A read that fails after one that answered keeps that answer, which is no longer
		// the version's to show.
		...(read &&
			!query.isError &&
			query.data !== undefined && { data: query.data }),
		...(query.error !== null &&
			problem?.type !== "/problems/network-not-solved" && {
				failure: problem?.detail ? { detail: problem.detail } : {},
			}),
	};
}
