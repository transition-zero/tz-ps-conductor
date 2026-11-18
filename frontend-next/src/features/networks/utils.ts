import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";

export const networkRow = (network: Network): NetworkSummary => ({
	project: network.project,
	name: network.name,
	framework: network.framework,
	created_at: network.created_at,
	updated_at: network.updated_at,
	version_id: network.version_id ?? "",
	status: network.status ?? "not_run",
	unfinished_run_status: null,
	component_counts: network.component_counts ?? {},
	snapshot_count: network.timesteps?.length ?? 0,
});
