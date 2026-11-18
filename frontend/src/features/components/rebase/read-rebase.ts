import type { QueryClient } from "@tanstack/react-query";
import { getGetComponentReferrersQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	axisFingerprint,
	changedSeries,
	sameAxis,
} from "#/features/series/series-draft";
import { attributeSeriesQueryOptions } from "#/features/series/series-read";
import { sameValues } from "#/features/series/series-save";
import { isClientError } from "#/lib/client-error";
import { planDeletes } from "../delete/plan";
import { type EntryKey, entryId } from "../draft/draft";
import {
	type AtVersion,
	planRebase,
	type Rebase,
	seriesId,
} from "../draft/rebase";
import type { DraftRecord } from "../draft/record";
import { componentRowsQueryOptions } from "../rows/component-rows";

type Place = { project: string; network: string };

// Reads only the edited series of saved components the target still holds, each at the
// series part's base and at the target. A base the server no longer holds, as on
// storage that keeps one version, leaves every series uncompared, and the axis
// unchanged only where the draft's stored fingerprint matches the target's.
async function readSeriesAt(
	queryClient: QueryClient,
	{ project, network }: Place,
	draft: DraftRecord,
	target: string,
	targetAxis: readonly string[],
	components: ReadonlyMap<string, readonly ComponentBody[]>,
): Promise<AtVersion["series"]> {
	const edited = changedSeries({
		baseVersion: draft.baseVersion,
		changes: draft.series,
		...(draft.values === undefined ? {} : { values: draft.values }),
	});
	if (edited.length === 0) {
		return undefined;
	}
	const base = draft.seriesBaseVersion ?? draft.baseVersion;
	const atBase = await queryClient
		.fetchQuery(getGetNetworkQueryOptions(project, network, { version: base }))
		.catch((error: unknown) => {
			if (isClientError(error)) {
				return undefined;
			}
			throw error;
		});
	const changed = new Map<string, boolean>();
	if (atBase === undefined) {
		const kept = draft.seriesBaseAxis;
		return {
			axisChanged:
				kept === undefined || !sameAxis(kept, axisFingerprint(targetAxis)),
			changed,
		};
	}
	const baseAxis = atBase.timesteps ?? [];
	if (
		baseAxis.length !== targetAxis.length ||
		baseAxis.some((label, index) => label !== targetAxis[index])
	) {
		return { axisChanged: true, changed };
	}
	const created = new Set(
		draft.entries.flatMap((entry) =>
			entry.op === "create" ? [entryId(entry)] : [],
		),
	);
	const groups = new Map<
		string,
		{ type: string; attribute: string; names: string[] }
	>();
	for (const { type, attribute, component } of edited) {
		const saved = components.get(type)?.some((body) => body.name === component);
		if (!saved || created.has(entryId({ type, name: component }))) {
			continue;
		}
		const id = JSON.stringify([type, attribute]);
		const group = groups.get(id) ?? { type, attribute, names: [] };
		group.names.push(component);
		groups.set(id, group);
	}
	const baseName = (type: string, component: string) =>
		draft.seriesBaseNames?.[type]?.[component] ?? component;
	await Promise.all(
		[...groups.values()].map(async ({ type, attribute, names }) => {
			const [before, after] = await Promise.all(
				[
					{
						version: base,
						components: names.map((name) => baseName(type, name)),
					},
					{ version: target, components: names },
				].map(({ version, components }) =>
					queryClient.fetchQuery(
						attributeSeriesQueryOptions(
							{ project, network, type, attribute, version, components },
							{ steps: targetAxis.length },
						),
					),
				),
			);
			for (const component of names) {
				const was = before?.series[baseName(type, component)];
				const now = after?.series[component];
				changed.set(
					seriesId({ type, attribute, component }),
					!(was === undefined && now === undefined) &&
						!(was !== undefined && now !== undefined && sameValues(was, now)),
				);
			}
		}),
	);
	return { axisChanged: false, changed };
}

// Reads the network and every type the draft touches afresh, so the grids show the
// version the draft is re-applied on.
export async function readRebase(
	queryClient: QueryClient,
	{ project, network }: Place,
	draft: DraftRecord,
): Promise<Rebase> {
	const current = await queryClient.fetchQuery({
		...getGetNetworkQueryOptions(project, network),
		staleTime: 0,
	});
	const target = current.version_id ?? draft.baseVersion;
	const types = [
		...new Set([
			...draft.entries.map((entry) => entry.type),
			...Object.keys(draft.series),
			...Object.keys(draft.values ?? {}),
		]),
	];
	const pages = await Promise.all(
		types.map(async (type) => {
			const page = await queryClient.fetchQuery({
				...componentRowsQueryOptions(project, network, type),
				staleTime: 0,
			});
			return [type, page.items] as [string, ComponentBody[]];
		}),
	);
	const components = new Map(pages);

	const cascades = draft.entries.filter(
		(entry) =>
			entry.op === "delete" &&
			entry.cascade &&
			components.get(entry.type)?.some((body) => body.name === entry.name),
	);
	const closures = await Promise.all(
		cascades.map(async (entry): Promise<[string, EntryKey[]]> => {
			const referrers = await queryClient.fetchQuery(
				getGetComponentReferrersQueryOptions(project, network, {
					type: entry.type,
					name: entry.name,
					version: target,
				}),
			);
			const others = {
				...draft,
				entries: draft.entries.filter((other) => other !== entry),
			};
			const [planned] = planDeletes(others, [
				{ key: { type: entry.type, name: entry.name }, referrers },
			]).deletes;
			return [entryId(entry), planned?.referrers ?? []];
		}),
	);

	const series = await readSeriesAt(
		queryClient,
		{ project, network },
		draft,
		target,
		current.timesteps ?? [],
		components,
	);
	const atVersion: AtVersion = {
		target,
		axis: axisFingerprint(current.timesteps ?? []),
		components,
		closures: new Map(closures),
		...(series === undefined ? {} : { series }),
	};
	return planRebase(draft, atVersion);
}
