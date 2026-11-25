import { useQuery } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { keepsNetworkHistory } from "@/features/shell/keeps-history";

// Storage that keeps no history holds only the current version, so a run's results
// are gone once another version replaces the one it wrote. Only a network read after
// the run finished can say so: one read before still holds the version the run solved.
export function useResultsReplaced(run: Run, project: string, name: string) {
	const keepsHistory = keepsNetworkHistory(
		useQuery(getGetCapabilitiesQueryOptions()).data,
	);
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	const current = network.data?.version_id;
	const finished =
		run.finished_at == null ? Number.NaN : Date.parse(run.finished_at);
	return (
		!keepsHistory &&
		run.output_version_id != null &&
		current !== undefined &&
		current !== run.output_version_id &&
		network.dataUpdatedAt > finished
	);
}
