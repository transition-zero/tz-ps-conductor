import { useQuery } from "@tanstack/react-query";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import { getListNetworkVersionsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { shortId } from "#/lib/short-id";
import { useRunMethod } from "./run-method";

// Named as the version the run wrote is: the method, and the version it solved. Until
// that version's number is known, or where storage holds no such version, the short id.
export function useRunTitle(run: Run): string {
	const method = useRunMethod(run);
	const versions = useQuery({
		...getListNetworkVersionsQueryOptions(
			run.network?.project ?? "",
			run.network?.name ?? "",
		),
		enabled: run.network?.version_id != null,
	});
	const solved = versions.data?.items.find(
		({ version_id }) => version_id === run.network?.version_id,
	);
	if (solved === undefined) {
		return `Run ${shortId(run.id)}`;
	}
	const ran = method === undefined ? "Run" : `${method.label} run`;
	return `${ran} of v${solved.version_number}`;
}
