import {
	type UseQueryResult,
	useQueries,
	useQuery,
} from "@tanstack/react-query";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useMemo } from "react";
import {
	componentTypeQueryOptions,
	referenceFields,
	typeTokens,
} from "@/features/components/utils";
import type { References } from "@/features/drafts/draft";
import { restsOn } from "@/features/drafts/record";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import {
	type DraftMap,
	MAP_SECTIONS,
	type MapReferences,
	type MapSection,
	overlayMap,
	renamesSaved,
} from "@/features/map/draft-map";
import { networkMapQueryOptions } from "@/features/map/map-reads";

/**
 * `saved` and `stale` both draw the saved map: there is no draft, or it does not rest
 * on the current version, its series part included. `retry` reads again what failed.
 */
export type DraftMapRead =
	| { status: "saved" }
	| { status: "stale" }
	| { status: "pending" }
	| { status: "failed"; error: Error; retry: () => void }
	| { status: "drafted"; data: DraftMap };

// A refetch that fails keeps the data it would replace, which still serves.
const failure = (query: { data: unknown; error: Error | null }) =>
	query.data === undefined ? query.error : null;

const combineDescriptions = (
	results: UseQueryResult<ComponentTypeDescription>[],
) => ({
	data: results.every((each) => each.data !== undefined)
		? results.map((each) => each.data as ComponentTypeDescription)
		: undefined,
	error: results.map(failure).find((error) => error !== null) ?? null,
	retry: () => {
		for (const each of results) if (each.error !== null) void each.refetch();
	},
});

/**
 * Reads nothing while `enabled` is false, as on an earlier version. The framework's
 * types are read only once the base map is, so a network with no map fails with the
 * map's own problem, and only a draft that renames a saved component waits for them.
 */
export function useDraftMap(
	project: string,
	name: string,
	enabled = true,
): DraftMapRead {
	const record = useDraftRecord(project, name, enabled);
	const network = useQuery({
		...getGetNetworkQueryOptions(project, name),
		enabled: record !== undefined,
	});
	const current = network.data?.version_id;
	const rests =
		record !== undefined && current != null && restsOn(record, current);
	const map = useQuery({
		...networkMapQueryOptions(project, name, record?.baseVersion),
		enabled: rests,
	});
	const framework =
		rests && map.data !== undefined ? (network.data?.framework ?? "") : "";
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: framework !== "",
	});
	const descriptions = useQueries({
		queries: MAP_SECTIONS.map((section) => ({
			...componentTypeQueryOptions(framework, section),
			enabled: framework !== "",
		})),
		combine: combineDescriptions,
	});
	const typeItems = types.data?.items;
	const references = useMemo((): MapReferences | undefined => {
		if (typeItems === undefined || descriptions.data === undefined)
			return undefined;
		const tokens = typeTokens(typeItems);
		const each: Partial<Record<MapSection, References>> = {};
		descriptions.data.forEach((description, i) => {
			const section = MAP_SECTIONS[i];
			if (section !== undefined)
				each[section] = { fields: referenceFields(description), tokens };
		});
		return each as MapReferences;
	}, [typeItems, descriptions.data]);
	const renames = record !== undefined && renamesSaved(record);
	const needed = renames ? references : undefined;
	const data = useMemo(
		() =>
			map.data === undefined ||
			record === undefined ||
			(renames && needed === undefined)
				? undefined
				: overlayMap(map.data, record, needed),
		[map.data, record, renames, needed],
	);
	if (record === undefined) return { status: "saved" };
	const retry = () => {
		if (network.error !== null) void network.refetch();
		if (map.error !== null) void map.refetch();
		if (types.error !== null) void types.refetch();
		descriptions.retry();
	};
	if (current != null && !rests) return { status: "stale" };
	const unread = failure(network);
	if (unread !== null) return { status: "failed", error: unread, retry };
	if (current == null) return { status: "pending" };
	const error =
		failure(map) ?? (renames ? (failure(types) ?? descriptions.error) : null);
	if (error !== null) return { status: "failed", error, retry };
	return data === undefined
		? { status: "pending" }
		: { status: "drafted", data };
}
