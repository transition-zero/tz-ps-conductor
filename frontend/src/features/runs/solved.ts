import { problemSlug, readProblem } from "#/features/forms/problem";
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

export function currentNetworkQueryOptions(solved: Solved) {
	return getGetNetworkQueryOptions(solved.project, solved.network);
}

// On storage that keeps one version, either answer means a later write replaced it.
export function isReplacedProblem(error: unknown): boolean {
	const problem = readProblem(error);
	return (
		problem !== undefined &&
		["version-not-found", "results-expired"].includes(problemSlug(problem))
	);
}

export const REPLACED_NOTE =
	"This storage keeps only the current version of each network, and a later edit replaced this run's results.";
