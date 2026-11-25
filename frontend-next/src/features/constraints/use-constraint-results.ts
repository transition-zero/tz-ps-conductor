import { useQuery } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkResultsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useMemo } from "react";
import {
	type ShownResult,
	shownResult,
} from "@/features/constraints/constraint-results";
import { problemOf } from "@/lib/errors";

export interface ConstraintResults {
	// By the constraint's saved name; undefined until read, and where none are read.
	resultOf: (name: string) => ShownResult | undefined;
	// The problem's detail where the read failed other than for want of a solve.
	failure?: string;
}

const NOTHING = () => undefined;

/** The results of the version `network` reports, read only while `shown` and only where it holds a solve. */
export function useConstraintResults(
	network: Network | undefined,
	shown: boolean,
): ConstraintResults {
	const versionId = network?.version_id ?? undefined;
	const query = useQuery({
		...getGetNetworkResultsQueryOptions(
			network?.project ?? "",
			network?.name ?? "",
			{ series: false, ...(versionId !== undefined && { version: versionId }) },
		),
		enabled:
			shown && versionId !== undefined && network?.results_run_id != null,
	});
	const capabilities = useQuery({
		...getGetCapabilitiesQueryOptions(),
		enabled: shown,
	});
	const runValues = capabilities.data?.run_measures;
	const data = query.data;
	const resultOf = useMemo(() => {
		if (data === undefined) return NOTHING;
		const byName = new Map(
			(data.constraints ?? []).map((each) => [
				each.name,
				shownResult(each, data.snapshots),
			]),
		);
		// A constraint with a row per cell is left out where the storage keeps no run
		// values.
		const missing: ShownResult | undefined =
			runValues?.is_available === false
				? { kind: "note", text: runValues.detail }
				: undefined;
		return (name: string) => byName.get(name) ?? missing;
	}, [data, runValues]);
	const problem = problemOf(query.error);
	return {
		resultOf,
		...(query.error !== null &&
			problem?.status !== 409 && {
				failure: problem?.detail ?? "",
			}),
	};
}
