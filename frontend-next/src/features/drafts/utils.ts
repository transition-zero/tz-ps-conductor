import { plural, t } from "@lingui/core/macro";
import type { QueryClient } from "@tanstack/react-query";
import type {
	ExtendedFloat,
	Error as Problem,
	SeriesPatch,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	componentRowsQueryOptions,
	componentTypeQueryOptions,
} from "@/features/components/components-page";
import {
	currentName,
	type Draft,
	type DraftEntry,
	deletedBy,
	type EntryKey,
	findEntry,
} from "@/features/drafts/draft";
import { type DraftRecord, seriesPart } from "@/features/drafts/record";
import {
	type ChangedSeries,
	changedSeries,
	editedSeries,
	extendedFloat,
	fallbackOf,
	type SeriesDraft,
} from "@/features/drafts/series-draft";
import { readAttributeSeries } from "@/features/drafts/series-read";
import { networkOverviewQueryOptions } from "@/features/networks/network-overview";
import { typeLabel, typeSingularLabel } from "@/features/networks/utils";

export function changeCount(record: DraftRecord | undefined): number {
	return (
		(record?.entries.length ?? 0) + changedSeries(seriesPart(record)).length
	);
}

// `Generator` -> `generator`, `StorageUnit` -> `storage unit`.
const singular = (componentType: string) =>
	componentType.replace(/(?<=[a-z])(?=[A-Z])/g, " ").toLowerCase();

function counted(
	typeNames: ReadonlyMap<string, string>,
	type: string,
	count: number,
) {
	const componentType = typeNames.get(type);
	const one = (
		typeSingularLabel(type) ??
		(componentType === undefined ? typeLabel(type) : singular(componentType))
	).toLowerCase();
	const other = typeLabel(type).toLowerCase();
	return plural(count, { one: `# ${one}`, other: `# ${other}` });
}

function seriesTitle(
	series: SeriesDraft | undefined,
	typeNames: ReadonlyMap<string, string>,
): string {
	const changed = changedSeries(series);
	const groups = new Map<string, ChangedSeries[]>();
	for (const each of changed) {
		const key = JSON.stringify([each.type, each.attribute]);
		groups.set(key, [...(groups.get(key) ?? []), each]);
	}
	const [only] = groups.values();
	if (only === undefined) return "";
	const [first] = only;
	if (groups.size === 1 && first !== undefined) {
		const parts = counted(typeNames, first.type, only.length);
		return t`edit ${first.attribute} for ${parts}`;
	}
	const count = changed.length;
	return t`edit ${count} series`;
}

// `typeNames` maps each url token to its `component_type`.
export function suggestTitle(
	draft: Draft | undefined,
	series: SeriesDraft | undefined,
	typeNames: ReadonlyMap<string, string>,
): string {
	const verbs: Record<DraftEntry["op"], (parts: string) => string> = {
		create: (parts) => t`add ${parts}`,
		update: (parts) => t`edit ${parts}`,
		delete: (parts) => t`delete ${parts}`,
	};
	const clauses = (["create", "update", "delete"] as const).flatMap((op) => {
		const counts = new Map<string, number>();
		for (const entry of draft?.entries ?? []) {
			if (entry.op === op) {
				counts.set(entry.type, (counts.get(entry.type) ?? 0) + 1);
			}
		}
		if (counts.size === 0) return [];
		const parts = [...counts].map(([type, count]) =>
			counted(typeNames, type, count),
		);
		return [verbs[op](parts.join(", "))];
	});
	const edited = seriesTitle(series, typeNames);
	const title = [...clauses, ...(edited === "" ? [] : [edited])].join("; ");
	return title.charAt(0).toUpperCase() + title.slice(1);
}

export interface BatchRefusal {
	entry: EntryKey;
	field: string | undefined;
	message: string;
	// Whether the batch sent the cell. The server can refuse one it did not, such as a
	// reference to a missing component.
	sent: boolean;
}

function sentCell(
	draft: Draft,
	key: EntryKey,
	field: string | undefined,
): boolean {
	const entry = findEntry(draft, key);
	return (
		entry !== undefined &&
		(entry.op !== "update" ||
			field === undefined ||
			field === "name" ||
			field in entry.patch)
	);
}

export interface MappedBatchProblem {
	refusals: BatchRefusal[];
	title?: string;
	form?: string;
}

const OPERATION = /^operations\[(\d+)\](?:\.([^.]+))?/;
const BODY_OPERATION = /^body\.operations\.(\d+)/;

// A location by type and name uses the type's singular name and the component's name
// after the batch, which may itself hold dots: `Bus.ES3.north.carrier`.
function byTypeAndName(
	location: string,
	draft: Draft,
	tokens: ReadonlyMap<string, string>,
): Pick<BatchRefusal, "entry" | "field"> | undefined {
	const first = location.indexOf(".");
	const last = location.lastIndexOf(".");
	const type = tokens.get(location.slice(0, first));
	if (first === -1 || last <= first || type === undefined) return undefined;
	const name = location.slice(first + 1, last);
	const entry = draft.entries.find(
		(candidate) => candidate.type === type && currentName(candidate) === name,
	);
	return {
		entry: { type, name: entry?.name ?? name },
		field: location.slice(last + 1),
	};
}

// `sources[n]` is the entry operation n came from, as `toBatch` returns them; `tokens`
// maps each `component_type` to its url token. `series` is the series sent, keyed by
// the draft's keys.
export function mapBatchProblem(
	problem: Partial<Problem>,
	sources: readonly EntryKey[],
	draft: Draft,
	tokens: ReadonlyMap<string, string>,
	series?: SeriesPatch,
): MappedBatchProblem {
	const mapped: MappedBatchProblem = { refusals: [] };
	const detail = problem.detail ?? "";
	const errors = problem.errors?.length
		? problem.errors
		: [{ location: detail, message: detail }];
	for (const { location, message } of errors) {
		if (location === "body.title") {
			mapped.title ??= message;
			continue;
		}
		const match = OPERATION.exec(location) ?? BODY_OPERATION.exec(location);
		const entry = match === null ? undefined : sources[Number(match[1])];
		const found =
			match === null
				? byTypeAndName(location, draft, tokens)
				: entry && { entry, field: match[2] };
		if (found === undefined) {
			mapped.form ??= message;
			continue;
		}
		mapped.refusals.push({
			...found,
			message,
			sent:
				sentCell(draft, found.entry, found.field) ||
				(found.field !== undefined &&
					series?.[found.entry.type]?.[found.field]?.[found.entry.name] !==
						undefined),
		});
	}
	return mapped;
}

export type DraftPatch =
	| { patch: SeriesPatch }
	| { problems: string[] }
	| { stale: true };

// Keyed by the draft's keys, as the draft is; only the edited components are read.
// Each edited series in full, since a series write replaces a series whole: the values
// held at the draft's base, or the component's fallback where it holds none, with the
// draft's cells over them. A component the draft creates holds nothing yet, and takes
// its fallback from the create; one it deletes is left out. A series the edits leave
// as held is not sent. The held values are read afresh: a cached copy can predate the
// base, and the If-Match would not catch it.
export async function draftPatch(
	queryClient: QueryClient,
	{
		project,
		name,
		framework,
	}: { project: string; name: string; framework: string },
	draft: SeriesDraft,
	components: Draft | undefined,
): Promise<DraftPatch> {
	const patch: SeriesPatch = {};
	const problems: string[] = [];
	const grouped = new Map<string, Map<string, ChangedSeries[]>>();
	for (const each of changedSeries(draft)) {
		const attributes = grouped.get(each.type) ?? new Map();
		attributes.set(each.attribute, [
			...(attributes.get(each.attribute) ?? []),
			each,
		]);
		grouped.set(each.type, attributes);
	}
	for (const [type, attributes] of grouped) {
		// The rows and the time axis at the base the series were drafted on, which a
		// version's read never changes; the latest's cache can hold another version.
		const [description, rows, network] = await Promise.all([
			queryClient.ensureQueryData(componentTypeQueryOptions(framework, type)),
			queryClient.ensureQueryData(
				componentRowsQueryOptions(project, name, type, draft.baseVersion),
			),
			queryClient.ensureQueryData(
				networkOverviewQueryOptions(project, name, draft.baseVersion),
			),
		]);
		const timesteps = network.timesteps ?? [];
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
		for (const [attribute, edited] of attributes) {
			const field = description.fields.find((item) => item.name === attribute);
			const saved = edited
				.map((each) => each.component)
				.filter((component) => !created.has(component) && kept(component));
			const held =
				saved.length === 0
					? undefined
					: await readAttributeSeries(
							{ project, network: name, type, attribute, components: saved },
							timesteps.length,
						);
			if (held !== undefined && held.version_id !== draft.baseVersion) {
				return { stale: true };
			}
			for (const { component, cells, values: whole } of edited) {
				if (!kept(component)) continue;
				const body =
					created.get(component) ??
					rows.items.find((row) => row.name === component);
				if (body === undefined) {
					problems.push(t`${component} is no longer in ${name}.`);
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
					const at = plural(missing, {
						one: "# timestep",
						other: "# timesteps",
					});
					problems.push(t`${component} ${attribute} has no value at ${at}.`);
				} else if (
					!(
						before !== undefined &&
						before.length === values.length &&
						before.every((value, index) => value === values[index])
					)
				) {
					const typePatch = patch[type] ?? {};
					typePatch[attribute] = {
						...typePatch[attribute],
						[component]: values as ExtendedFloat[],
					};
					patch[type] = typePatch;
				}
			}
		}
	}
	return problems.length > 0 ? { problems } : { patch };
}
