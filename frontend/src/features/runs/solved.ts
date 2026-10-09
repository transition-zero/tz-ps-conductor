import type { Run } from "#/sdk/generated/model/run";
import { getGetNetworkQueryOptions } from "#/sdk/generated/networks/networks";

// The network version a succeeded run wrote its results onto.
export interface Solved {
	project: string;
	network: string;
	version: string;
}

export function solvedFrom(run: Run): Solved | undefined {
	return run.status === "succeeded" &&
		run.network != null &&
		run.output_version_id != null
		? {
				project: run.network.project,
				network: run.network.name,
				version: run.output_version_id,
			}
		: undefined;
}

export function solvedNetworkQueryOptions(solved: Solved) {
	return getGetNetworkQueryOptions(solved.project, solved.network, {
		version: solved.version,
	});
}
