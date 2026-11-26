import { useQuery } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";
import {
	type ShownResult,
	shownResult,
} from "@/features/constraints/constraint-results";
import { useNetworkResults } from "@/features/constraints/use-network-results";

export interface ConstraintResults {
	// By the constraint's saved name; undefined until read, and where none are read.
	resultOf: (name: string) => ShownResult | undefined;
	// While a read is under way, a retry after a failure among them.
	loading: boolean;
	failure?: { detail?: string };
}

const NOTHING = () => undefined;

/** The custom constraints' results of the version `network` reports, read only while `read`. */
export function useConstraintResults(
	network: Network | undefined,
	read: boolean,
): ConstraintResults {
	const { data, loading, failure } = useNetworkResults(
		network?.project ?? "",
		network?.name ?? "",
		network?.version_id ?? undefined,
		read,
	);
	const capabilities = useQuery({
		...getGetCapabilitiesQueryOptions(),
		enabled: read,
	});
	const runValues = capabilities.data?.run_measures;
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
	return { resultOf, loading, ...(failure !== undefined && { failure }) };
}
