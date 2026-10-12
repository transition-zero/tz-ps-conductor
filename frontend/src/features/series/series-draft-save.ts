import type { QueryClient } from "@tanstack/react-query";
import { componentRowsQueryOptions } from "#/features/components/rows/component-rows";
import {
	singular,
	type TypeNames,
	typeLabel,
	typeNameOf,
} from "#/features/components/type-label";
import { plural } from "#/lib/format-number";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { Network } from "#/sdk/generated/model/network";
import type { SeriesPatch } from "#/sdk/generated/model/seriesPatch";
import { getGetFrameworkComponentTypeSuspenseQueryOptions } from "#/sdk/generated/registry/registry";
import {
	changedSeries,
	editedSeries,
	fallbackOf,
	type SeriesDraft,
} from "./series-draft";
import { attributeSeriesQueryOptions } from "./series-read";
import { sameValues, type VersionText } from "./series-save";

export type DraftPatch =
	| { patch: SeriesPatch; count: number }
	| { problems: string[] }
	| { stale: true };

// Each edited series in full, since the PATCH replaces a series whole: the values
// held at the draft's base, or the component's fallback where it holds none, with
// the draft's cells over them. A series the edits leave as held is not sent. The
// held values are read afresh: a cached copy can predate the base that Keep my
// changes moved to, and the If-Match would not catch it.
export async function draftPatch(
	queryClient: QueryClient,
	{ project, name, framework }: Network,
	draft: SeriesDraft,
): Promise<DraftPatch> {
	const patch: SeriesPatch = {};
	const problems: string[] = [];
	let count = 0;
	for (const [type, attributes] of Object.entries(draft.changes)) {
		const [description, rows] = await Promise.all([
			queryClient.ensureQueryData(
				getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
			),
			queryClient.ensureQueryData(
				componentRowsQueryOptions(project, name, type),
			),
		]);
		for (const [attribute, components] of Object.entries(attributes)) {
			const field = description.fields.find((item) => item.name === attribute);
			const held = await queryClient.fetchQuery({
				...attributeSeriesQueryOptions(
					{ project, network: name, type, attribute },
					rows.items.length,
				),
				staleTime: 0,
			});
			if (held.version_id !== draft.baseVersion) {
				return { stale: true };
			}
			for (const [component, cells] of Object.entries(components)) {
				const body = rows.items.find((row) => row.name === component);
				if (body === undefined) {
					problems.push(`${component} is no longer in ${name}.`);
					continue;
				}
				const values = editedSeries(
					held.series[component],
					held.timesteps.length,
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
						held.series[component] !== undefined &&
						sameValues(held.series[component], values as ExtendedFloat[])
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
