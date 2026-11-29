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
} from "@/features/map/draft-map";
import { networkMapQueryOptions } from "@/features/map/network";

/**
 * `saved` and `stale` both draw the saved map: there is no draft, or it does not rest
 * on the current version, its series part included.
 */
export type DraftMapRead =
	| { status: "saved" }
	| { status: "stale" }
	| { status: "pending" }
	| { status: "failed"; error: Error }
	| { status: "drafted"; data: DraftMap };

const combineDescriptions = (
	results: UseQueryResult<ComponentTypeDescription>[],
) => ({
	data: results.every((each) => each.data !== undefined)
		? results.map((each) => each.data as ComponentTypeDescription)
		: undefined,
	error: results.find((each) => each.error !== null)?.error ?? null,
});

/** Reads nothing while `enabled` is false, as on an earlier version. */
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
	const framework = rests ? (network.data?.framework ?? "") : "";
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
	const data = useMemo(
		() =>
			map.data === undefined || record === undefined || references === undefined
				? undefined
				: overlayMap(map.data, record, references),
		[map.data, record, references],
	);
	if (record === undefined) return { status: "saved" };
	const error = network.error ?? map.error ?? types.error ?? descriptions.error;
	if (error !== null) return { status: "failed", error };
	if (current == null) return { status: "pending" };
	if (!rests) return { status: "stale" };
	return data === undefined
		? { status: "pending" }
		: { status: "drafted", data };
}
