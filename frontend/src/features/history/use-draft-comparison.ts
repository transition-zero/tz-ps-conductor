import {
	type UseQueryResult,
	useQueries,
	useQuery,
} from "@tanstack/react-query";
import type {
	ComponentPage,
	ComponentTypeDescription,
	NetworkVersion,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useMemo } from "react";
import {
	componentSeriesQueryOptions,
	componentTypeQueryOptions,
	incomingFields,
	referenceRowsQueryOptions,
	typeTokens,
} from "@/features/components/utils";
import type { DraftRecord } from "@/features/drafts/record";
import {
	draftComparison,
	draftReads,
	type RenamedTypes,
} from "@/features/history/draft-comparison";

const datas = <T>(results: UseQueryResult<T>[]) => ({
	data: results.map((result) => result.data),
	results,
});

// A version never changes, so what is read at the base is read once.
const once = { staleTime: "static" as const };

/**
 * The draft compared with its base, built in the client from the draft and the base's
 * reads, and built again on each edit. Undefined while those are read or without a
 * draft to compare.
 */
export function useDraftComparison(
	project: string,
	name: string,
	record: DraftRecord | undefined,
	base: NetworkVersion | undefined,
) {
	const version = record?.baseVersion ?? "";
	const enabled = record !== undefined && base !== undefined;
	const reads = useMemo(
		() => (record === undefined ? undefined : draftReads(record)),
		[record],
	);
	const network = useQuery({
		...getGetNetworkQueryOptions(project, name, { version }),
		...once,
		enabled,
	});
	const index = useQuery({
		...componentSeriesQueryOptions(project, name, version),
		...once,
		enabled,
	});
	const framework = network.data?.framework ?? "";
	const renamedTokens = reads?.renamed ?? [];
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: enabled && framework !== "" && renamedTokens.length > 0,
	});
	const descriptions = useQueries({
		queries: renamedTokens.map((type) => ({
			...componentTypeQueryOptions(framework, type),
			enabled: enabled && framework !== "",
		})),
		combine: datas<ComponentTypeDescription>,
	});
	const renamed = useMemo((): RenamedTypes | undefined => {
		if (renamedTokens.length === 0) return new Map();
		const items = types.data?.items;
		if (items === undefined || descriptions.data.includes(undefined))
			return undefined;
		const tokens = typeTokens(items);
		return new Map(
			descriptions.data.flatMap((description) =>
				description === undefined
					? []
					: [
							[
								description.url_token,
								{
									componentType: description.component_type,
									incoming: incomingFields(description.referenced_by, tokens),
								},
							] as const,
						],
			),
		);
	}, [renamedTokens.length, types.data, descriptions.data]);
	const rowTypes = useMemo(
		() =>
			reads === undefined || renamed === undefined ? [] : reads.rows(renamed),
		[reads, renamed],
	);
	const rows = useQueries({
		queries: rowTypes.map((type) => ({
			...referenceRowsQueryOptions(project, name, type, version),
			...once,
			enabled,
		})),
		combine: datas<ComponentPage>,
	});
	const comparison = useMemo(() => {
		if (
			record === undefined ||
			base === undefined ||
			network.data === undefined ||
			index.data === undefined ||
			renamed === undefined ||
			rows.data.length !== rowTypes.length ||
			rows.data.includes(undefined)
		)
			return undefined;
		return draftComparison(record, {
			version: base,
			network: network.data,
			series: index.data.series,
			rows: new Map(
				rowTypes.map((type, at) => [type, rows.data[at]?.items ?? []]),
			),
			renamed,
		});
	}, [record, base, network.data, index.data, renamed, rows.data, rowTypes]);
	const all = [network, index, types, ...descriptions.results, ...rows.results];
	const failed = all.filter((read) => read.isError && read.data === undefined);
	return {
		data: comparison,
		error: failed[0]?.error ?? null,
		retry: () => {
			for (const read of failed) void read.refetch();
		},
	};
}
