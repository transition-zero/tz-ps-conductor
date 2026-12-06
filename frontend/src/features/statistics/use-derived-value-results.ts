import { useQuery } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useRef } from "react";
import { derivedValuesQueryOptions } from "@/features/statistics/derived-values";
import {
	BY_COMPONENT_TYPE,
	measuresComputing,
	measuresQueryOptions,
} from "@/features/statistics/utils";

// The cheapest read of the run's measures that holds `measures_computing`: the one the
// built-in table's Component type filter makes.
const COMPUTING_PROBE = { group_by: [BY_COMPONENT_TYPE], filters: {} };

/**
 * The network's derived values worked out from its version's own results. The version read
 * does not report the run's measures still being worked out, so a read of the run's
 * measures does: the values wait on its first answer, are polled while it says computing,
 * and are read afresh once it says done.
 */
export function useDerivedValueResults(network: Network) {
	const runId = network.results_run_id ?? undefined;
	const reading =
		runId !== undefined && (network.derived_values ?? []).length > 0;
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const probed =
		reading && capabilities.data?.run_measures.is_available === true;
	const probe = useQuery({
		...measuresQueryOptions(runId ?? "", COMPUTING_PROBE),
		enabled: probed,
	});
	const computing = measuresComputing(probe.data, probe.error);
	const known =
		(capabilities.data !== undefined || capabilities.error !== null) &&
		(!probed || probe.data !== undefined || probe.error !== null);
	const results = useQuery({
		...derivedValuesQueryOptions(
			network.project,
			network.name,
			network.version_id,
			computing,
		),
		enabled: reading && known,
	});
	const wasComputing = useRef(false);
	const { refetch } = results;
	useEffect(() => {
		if (wasComputing.current && !computing)
			void refetch({ cancelRefetch: true });
		wasComputing.current = computing;
	}, [computing, refetch]);
	return results;
}
