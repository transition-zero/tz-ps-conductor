import type { QueryClient } from "@tanstack/react-query";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { SeriesPatch } from "@tz-ps-conductor/sdk/generated/model/seriesPatch";
import { getGetNetworkSuspenseQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetFrameworkComponentTypeSuspenseQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { type Draft, deletedBy } from "#/features/components/draft/draft";
import { componentRowsQueryOptions } from "#/features/components/rows/component-rows";
import {
	singular,
	type TypeNames,
	typeLabel,
	typeNameOf,
} from "#/features/components/type-label";
import { plural } from "#/lib/format-number";
import {
	type ChangedSeries,
	changedSeries,
	editedSeries,
	extendedFloat,
	fallbackOf,
	type SeriesDraft,
} from "./series-draft";
import { attributeSeriesQueryOptions } from "./series-read";
import { sameValues, type VersionText } from "./series-save";

type NetworkRef = Pick<Network, "project" | "name" | "framework">;

export type DraftPatch =
	| { patch: SeriesPatch; count: number }
	| { problems: string[] }
	| { stale: true };

function byAttribute(
	draft: SeriesDraft,
): Record<string, Record<string, Record<string, ChangedSeries>>> {
	const grouped: Record<
		string,
		Record<string, Record<string, ChangedSeries>>
	> = {};
	for (const series of changedSeries(draft)) {
		const attributes = grouped[series.type] ?? {};
		attributes[series.attribute] = {
			...attributes[series.attribute],
			[series.component]: series,
		};
		grouped[series.type] = attributes;
	}
	return grouped;
}

// Keyed by the draft's keys, as the draft is; only the edited components are read.
// Each edited series in full, since a series write replaces a series whole: the values
// held at the draft's base, or the component's fallback where it holds none, with the
// draft's cells over them. A component the draft creates holds nothing yet, and takes
// its fallback from the create; one it deletes is left out. A series the edits leave
// as held is not sent. The held values are read afresh: a cached copy can predate the
// base a Re-apply moved the draft to, and the If-Match would not catch it.
export async function draftPatch(
	queryClient: QueryClient,
	{ project, name, framework }: NetworkRef,
	draft: SeriesDraft,
	components: Draft | undefined,
): Promise<DraftPatch> {
	const patch: SeriesPatch = {};
	const problems: string[] = [];
	let count = 0;
	for (const [type, attributes] of Object.entries(byAttribute(draft))) {
		const [description, rows, { timesteps = [] }] = await Promise.all([
			queryClient.ensureQueryData(
				getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
			),
			queryClient.fetchQuery(componentRowsQueryOptions(project, name, type)),
			queryClient.ensureQueryData(
				getGetNetworkSuspenseQueryOptions(project, name),
			),
		]);
		const created = new Map(
			(components?.entries ?? []).flatMap((entry) =>
				entry.op === "create" && entry.type === type
					? [[entry.name, entry.body] as const]
					: [],
			),
		);
		const kept = (component: string) =>
			components === undefined ||
			deletedBy(components, { type, name: component }) === undefined;
		for (const [attribute, edited] of Object.entries(attributes)) {
			const field = description.fields.find((item) => item.name === attribute);
			const saved = Object.keys(edited).filter(
				(component) => !created.has(component) && kept(component),
			);
			const held =
				saved.length === 0
					? undefined
					: await queryClient.fetchQuery({
							...attributeSeriesQueryOptions(
								{
									project,
									network: name,
									type,
									attribute,
									components: saved,
								},
								{ steps: timesteps.length },
							),
							staleTime: 0,
						});
			if (held !== undefined && held.version_id !== draft.baseVersion) {
				return { stale: true };
			}
			for (const [component, { cells, values: whole }] of Object.entries(
				edited,
			)) {
				if (!kept(component)) {
					continue;
				}
				const body =
					created.get(component) ??
					rows.items.find((row) => row.name === component);
				if (body === undefined) {
					problems.push(`${component} is no longer in ${name}.`);
					continue;
				}
				const before = held?.series[component];
				const values = editedSeries(
					whole === undefined ? before : Array.from(whole, extendedFloat),
					held?.timesteps.length ?? timesteps.length,
					field && fallbackOf(field, body[attribute]),
					cells,
				);
				const missing = values.filter((value) => value === undefined).length;
				if (missing > 0) {
					problems.push(
						`${component} ${attribute} has no value at ${plural(missing, "timestep")}.`,
					);
				} else if (
					!(
						before !== undefined &&
						sameValues(before, values as ExtendedFloat[])
					)
				) {
					const typePatch = patch[type] ?? {};
					typePatch[attribute] = {
						...typePatch[attribute],
						[component]: values as ExtendedFloat[],
					};
					patch[type] = typePatch;
					count += 1;
				}
			}
		}
	}
	return problems.length > 0 ? { problems } : { patch, count };
}

function listed(names: readonly string[]): string {
	const shown =
		names.length > 5
			? [...names.slice(0, 4), `${names.length - 4} more`]
			: names;
	return shown.length === 1
		? (shown[0] ?? "")
		: `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

interface SeriesGroup {
	type: string;
	attribute: string;
	components: string[];
}

export function seriesGroups(draft: SeriesDraft | undefined): SeriesGroup[] {
	const groups = new Map<string, SeriesGroup>();
	for (const { type, attribute, component } of changedSeries(draft)) {
		const key = `${type}\u0000${attribute}`;
		const group = groups.get(key) ?? { type, attribute, components: [] };
		group.components.push(component);
		groups.set(key, group);
	}
	return [...groups.values()];
}

export function draftVersionText(
	draft: SeriesDraft,
	typeNames: TypeNames,
): VersionText {
	const groups = seriesGroups(draft);
	const [only] = groups;
	const title =
		groups.length === 1 && only !== undefined
			? `Edit ${only.attribute} for ${plural(
					only.components.length,
					singular(typeNameOf(typeNames, only.type)),
					typeLabel(only.type),
				)}`
			: `Edit ${changedSeries(draft).length} series`;
	const parts = groups.map(
		(group) => `${group.attribute} of ${listed(group.components)}`,
	);
	return { title, description: `Edited ${parts.join("; ")} in the grid.` };
}

export interface SeriesKey {
	type: string;
	attribute: string;
	component: string;
}

// A refusal locates a series as `<ComponentType>.<name>.<attribute>`, and a name may
// itself hold dots. `tokens` maps each type's singular name to its url token.
export function locateSeries(
	location: string,
	tokens: ReadonlyMap<string, string>,
): SeriesKey | undefined {
	const first = location.indexOf(".");
	const last = location.lastIndexOf(".");
	const type = tokens.get(location.slice(0, first));
	if (first === -1 || last <= first || type === undefined) {
		return undefined;
	}
	return {
		type,
		component: location.slice(first + 1, last),
		attribute: location.slice(last + 1),
	};
}
