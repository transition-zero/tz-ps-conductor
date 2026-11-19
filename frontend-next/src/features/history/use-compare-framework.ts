import { useQueries, useQuery } from "@tanstack/react-query";
import type { NetworkVersionComparison } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";

// The framework's types and the descriptions of the changed ones: their order, glyphs,
// field order and labels. Nothing is read when no component type changed.
export function useCompareFramework(
	framework: string | undefined,
	comparison: NetworkVersionComparison | undefined,
) {
	const tokens = Object.keys(comparison?.components ?? {});
	const needed = tokens.length > 0;
	const enabled = needed && framework !== undefined;
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework ?? ""),
		enabled,
	});
	const descriptions = useQueries({
		queries: tokens.map((token) => ({
			...getGetFrameworkComponentTypeQueryOptions(framework ?? "", token),
			enabled,
		})),
	});
	const reads = needed ? [types, ...descriptions] : [];
	// A failed refresh keeps the data it had, so only a read with none stops the table.
	const failed = reads.filter(
		(read) => read.isError && read.data === undefined,
	);
	return {
		declared: types.data?.items,
		fieldsOf: (token: string) =>
			descriptions[tokens.indexOf(token)]?.data?.fields,
		pending: reads.some((read) => read.isPending),
		error: failed[0]?.error ?? null,
		retry: () => {
			for (const read of failed) void read.refetch();
		},
	};
}
