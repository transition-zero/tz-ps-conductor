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
	// While a read is under way, a retry after a failure among them.
	loading: boolean;
	// Where the read failed other than for want of a solve, with the problem's detail
	// when it has one.
	failure?: { detail?: string };
}

const NOTHING = () => undefined;

/** The results of the version `network` reports, read only while `read`: the caller's word that they are shown and the version is solved. */
export function useConstraintResults(
	network: Network | undefined,
	read: boolean,
): ConstraintResults {
	const versionId = network?.version_id ?? undefined;
	const query = useQuery({
		...getGetNetworkResultsQueryOptions(
			network?.project ?? "",
			network?.name ?? "",
			{ series: false, ...(versionId !== undefined && { version: versionId }) },
		),
		enabled: read && versionId !== undefined,
	});
	const capabilities = useQuery({
		...getGetCapabilitiesQueryOptions(),
		enabled: read,
	});
	const runValues = capabilities.data?.run_measures;
	// A read that fails after one that answered keeps that answer, which is no longer
	// the version's to show.
	const data = query.isError ? undefined : query.data;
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
		loading: query.isFetching,
		...(query.error !== null &&
			problem?.status !== 409 && {
				failure: problem?.detail ? { detail: problem.detail } : {},
			}),
	};
}
