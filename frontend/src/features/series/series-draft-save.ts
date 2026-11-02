import type { QueryClient } from "@tanstack/react-query";
import { componentRowsQueryOptions } from "#/features/components/rows/component-rows";
import {
	singular,
	type TypeNames,
	typeLabel,
	typeNameOf,
} from "#/features/components/type-label";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { plural } from "#/lib/format-number";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { Network } from "#/sdk/generated/model/network";
import type { SeriesPatch } from "#/sdk/generated/model/seriesPatch";
import { updateNetworkSeries } from "#/sdk/generated/networks/networks";
import { getGetFrameworkComponentTypeSuspenseQueryOptions } from "#/sdk/generated/registry/registry";
import {
	changedSeries,
	editedSeries,
	fallbackOf,
	type SeriesDraft,
} from "./series-draft";
import { loadSeriesDraft, writeSeriesDraft } from "./series-draft-store";
import {
	type AttributeAddress,
	type AttributeSeries,
	attributeSeriesQueryOptions,
} from "./series-read";
import { sameValues, type VersionText } from "./series-save";
import { ifMatch, settle } from "./series-write";

type NetworkRef = Pick<Network, "project" | "name" | "framework">;

export type DraftPatch =
	| { patch: SeriesPatch; count: number }
	| { problems: string[] }
	| { stale: true };

const READ_BUDGET = 6000;

function partsWithin(names: readonly string[]): string[][] {
	const parts: string[][] = [];
	let used = 0;
	for (const name of names) {
		const cost = encodeURIComponent(name).length + "&component=".length;
		if (parts.length === 0 || used + cost > READ_BUDGET) {
			parts.push([]);
			used = 0;
		}
		parts.at(-1)?.push(name);
		used += cost;
	}
	return parts;
}

// Reads in parts whose names stay within READ_BUDGET characters of the query, so the
// URL stays under common proxy limits. The later parts read together at the first's
// version, so the series all come from one.
async function readHeld(
	queryClient: QueryClient,
	address: AttributeAddress & { components: string[] },
): Promise<AttributeSeries> {
	const read = (names: string[], version?: string) =>
		queryClient.fetchQuery({
			...attributeSeriesQueryOptions(
				{ ...address, components: names, version },
				names.length,
			),
			staleTime: 0,
		});
	const [firstPart = [], ...rest] = partsWithin(address.components);
	const first = await read(firstPart);
	const later = await Promise.all(
		rest.map((names) => read(names, first.version_id)),
	);
	const series = { ...first.series };
	for (const part of later) {
		Object.assign(series, part.series);
	}
	return { ...first, series };
}

// Only the edited components are read. Each edited series in full, since the PATCH replaces a series whole: the values
// held at the draft's base, or the component's fallback where it holds none, with
// the draft's cells over them. A series the edits leave as held is not sent. The
// held values are read afresh: a cached copy can predate the base that Keep my
// changes moved to, and the If-Match would not catch it. The rows are read again once
// invalidated, since a component save can have just created the component.
export async function draftPatch(
	queryClient: QueryClient,
	{ project, name, framework }: NetworkRef,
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
			queryClient.fetchQuery(componentRowsQueryOptions(project, name, type)),
		]);
		for (const [attribute, components] of Object.entries(attributes)) {
			const field = description.fields.find((item) => item.name === attribute);
			if (Object.keys(components).length === 0) {
				continue;
			}
			const held = await readHeld(queryClient, {
				project,
				network: name,
				type,
				attribute,
				components: Object.keys(components),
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

export type FollowingSave =
	| { kind: "saved"; version: string; count: number }
	| { kind: "unchanged" }
	| { kind: "kept"; reason: string };

/**
 * Saves the series draft as the version after `version`, which a component save has
 * just written from `from`. A series draft on another base is left alone, as is one
 * that cannot be saved: it keeps its own Save bar, rebased onto `version` unless the
 * network moved on again.
 */
export async function saveSeriesDraftAfter(
	queryClient: QueryClient,
	network: NetworkRef,
	from: string,
	version: string,
	typeNames: TypeNames,
): Promise<FollowingSave | undefined> {
	const { project, name } = network;
	const draft = await loadSeriesDraft(project, name);
	if (draft === undefined || draft.baseVersion !== from) {
		return undefined;
	}
	const rebased = { ...draft, baseVersion: version };
	const keep = (reason: string): FollowingSave => {
		writeSeriesDraft(project, name, rebased);
		return { kind: "kept", reason };
	};
	try {
		const built = await draftPatch(queryClient, network, rebased);
		if ("stale" in built) {
			return { kind: "kept", reason: `${name} changed after the save.` };
		}
		if ("problems" in built) {
			return keep(built.problems.join(" "));
		}
		if (built.count === 0) {
			writeSeriesDraft(project, name, undefined);
			return { kind: "unchanged" };
		}
		const { title, description } = draftVersionText(rebased, typeNames);
		const written = await updateNetworkSeries(
			project,
			name,
			built.patch,
			{ title, description },
			{ headers: ifMatch(version) },
		);
		writeSeriesDraft(project, name, undefined);
		if (!written.created) {
			return { kind: "unchanged" };
		}
		await settle(queryClient, network);
		return { kind: "saved", version: written.version_id, count: built.count };
	} catch (error) {
		const problem = readProblem(error);
		const slug = problem === undefined ? undefined : problemSlug(problem);
		if (slug === "precondition-failed" || slug === "version-conflict") {
			return { kind: "kept", reason: `${name} changed after the save.` };
		}
		return keep(problem?.detail ?? "Could not save the series.");
	}
}
