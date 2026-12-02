import {
	type UseQueryResult,
	useQueries,
	useQuery,
} from "@tanstack/react-query";
import type {
	ComponentPage,
	ComponentTypeDescription,
	NetworkVersion,
	NetworkVersionComparison,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useMemo, useState } from "react";
import {
	componentSeriesQueryOptions,
	incomingFields,
	referenceRowsQueryOptions,
	typedFields,
	typeTokens,
} from "@/features/components/utils";
import { type DraftRecord, restsOn } from "@/features/drafts/record";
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
 * The draft compared with `base`, built in the client from the draft and the base's
 * reads, and built again on each edit. Nothing is read for a draft resting elsewhere.
 * While an edit's new reads load, the last comparison on the same base stands; it is
 * dropped once there is no draft to compare, so a fresh pick waits for its own.
 * Undefined until the first is built.
 */
export function useDraftComparison(
	project: string,
	name: string,
	record: DraftRecord | undefined,
	base: NetworkVersion | undefined,
) {
	const version = base?.version_id ?? "";
	const drafted =
		record !== undefined && base !== undefined && restsOn(record, version)
			? record
			: undefined;
	const enabled = drafted !== undefined;
	const reads = useMemo(
		() => (drafted === undefined ? undefined : draftReads(drafted)),
		[drafted],
	);
	const network = useQuery({
		...getGetNetworkQueryOptions(project, name, { version }),
		...once,
		enabled,
	});
	const needsSeries = reads?.series === true;
	const index = useQuery({
		...componentSeriesQueryOptions(project, name, version),
		...once,
		enabled: enabled && needsSeries,
	});
	const framework = network.data?.framework ?? "";
	const renamedTokens = reads?.renamed ?? [];
	const renaming = enabled && framework !== "" && renamedTokens.length > 0;
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: renaming,
	});
	const descriptions = useQueries({
		queries: renamedTokens.map((type) => ({
			...getGetFrameworkComponentTypeQueryOptions(framework, type),
			enabled: renaming,
		})),
		combine: datas<ComponentTypeDescription>,
	});
	const tokens = useMemo(
		() => (types.data === undefined ? undefined : typeTokens(types.data.items)),
		[types.data],
	);
	const holders = useMemo(
		() =>
			tokens === undefined
				? []
				: [
						...new Set(
							descriptions.data.flatMap((description) =>
								description === undefined
									? []
									: incomingFields(description.referenced_by, tokens).map(
											({ type }) => type,
										),
							),
						),
					],
		[tokens, descriptions.data],
	);
	// A referring type's own description says which of its references take their type
	// from another field, as a Shape's `idx` does.
	const referring = useQueries({
		queries: holders.map((type) => ({
			...getGetFrameworkComponentTypeQueryOptions(framework, type),
			enabled: renaming,
		})),
		combine: datas<ComponentTypeDescription>,
	});
	const renamed = useMemo((): RenamedTypes | undefined => {
		if (renamedTokens.length === 0) return new Map();
		if (
			tokens === undefined ||
			descriptions.data.includes(undefined) ||
			referring.data.length !== holders.length ||
			referring.data.includes(undefined)
		)
			return undefined;
		const typed = holders.flatMap((holder, index) => {
			const description = referring.data[index];
			return description === undefined ? [] : typedFields(description, holder);
		});
		return new Map(
			descriptions.data.flatMap((description) =>
				description === undefined
					? []
					: [
							[
								description.url_token,
								{
									componentType: description.component_type,
									incoming: incomingFields(
										description.referenced_by,
										tokens,
									).map((field) => ({
										...field,
										typeFromField:
											typed.find(
												(each) =>
													each.type === field.type &&
													each.field === field.field &&
													each.pattern === field.pattern,
											)?.typeFromField ?? null,
									})),
								},
							] as const,
						],
			),
		);
	}, [
		renamedTokens.length,
		tokens,
		descriptions.data,
		holders,
		referring.data,
	]);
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
			drafted === undefined ||
			base === undefined ||
			network.data === undefined ||
			(needsSeries && index.data === undefined) ||
			renamed === undefined ||
			rows.data.length !== rowTypes.length ||
			rows.data.includes(undefined)
		)
			return undefined;
		return draftComparison(drafted, {
			version: base,
			network: network.data,
			series: needsSeries ? (index.data?.series ?? {}) : {},
			rows: new Map(
				rowTypes.map((type, at) => [type, rows.data[at]?.items ?? []]),
			),
			renamed,
		});
	}, [
		drafted,
		base,
		network.data,
		needsSeries,
		index.data,
		renamed,
		rows.data,
		rowTypes,
	]);
	// Only the reads this draft needs: one another draft needed may hold a failure.
	const all = [
		network,
		...(needsSeries ? [index] : []),
		...(renamedTokens.length > 0
			? [types, ...descriptions.results, ...referring.results]
			: []),
		...rows.results,
	];
	const failed = all.filter((read) => read.isError && read.data === undefined);
	const [last, setLast] = useState<{
		base: string;
		comparison: NetworkVersionComparison;
	}>();
	if (!enabled && last !== undefined) setLast(undefined);
	else if (comparison !== undefined && last?.comparison !== comparison)
		setLast({ base: version, comparison });
	return {
		data:
			comparison ??
			(enabled && last?.base === version ? last.comparison : undefined),
		error: failed[0]?.error ?? null,
		retry: () => {
			for (const read of failed) void read.refetch();
		},
	};
}
