import type {
	ComparedSeries,
	ComponentBody,
	ComponentTypeComparison,
	Constraint,
	FieldChange,
	Network,
	NetworkSeriesIndexSeries,
	NetworkVersion,
	NetworkVersionComparison,
} from "@tz-ps-conductor/sdk/generated/model";
import { constraintsAfter } from "@/features/constraints/constraint-draft";
import {
	type Draft,
	deletedBy,
	findEntry,
	type IncomingField,
	nameIn,
	namesThrough,
	sameValue,
	type UpdateEntry,
} from "@/features/drafts/draft";
import {
	componentPart,
	constraintPart,
	type DraftRecord,
	seriesPart,
} from "@/features/drafts/record";
import { changedSeries } from "@/features/drafts/series-draft";
import { seriesKept } from "@/features/drafts/utils";

// Each type the draft renames, by url token: its `component_type`, and the fields of
// any type that can name one of its components.
export type RenamedTypes = ReadonlyMap<
	string,
	{ componentType: string; incoming: readonly IncomingField[] }
>;

// What the draft's base holds that the comparison reads. `rows` holds the types
// `draftReads` names.
export interface DraftBase {
	version: NetworkVersion;
	network: Network;
	series: NetworkSeriesIndexSeries;
	rows: ReadonlyMap<string, readonly ComponentBody[]>;
	renamed: RenamedTypes;
}

const NO_ENTRIES: Draft = { baseVersion: "", entries: [] };

const renamesOf = (draft: Draft) =>
	draft.entries.filter(
		(entry): entry is UpdateEntry =>
			entry.op === "update" && typeof entry.patch.name === "string",
	);

// Each component's attributes whose series the draft writes, by type, then the draft's
// key for it (its saved name, or a create's name): a written series replaces the
// attribute's static value.
function seriesWrites(
	record: DraftRecord,
	draft: Draft,
): Map<string, Map<string, Set<string>>> {
	const writes = new Map<string, Map<string, Set<string>>>();
	for (const edit of changedSeries(seriesPart(record))) {
		if (edit.removed || !seriesKept(draft, edit.type, edit.component)) continue;
		const names = at(writes, edit.type);
		names.set(
			edit.component,
			(names.get(edit.component) ?? new Set()).add(edit.attribute),
		);
	}
	return writes;
}

/**
 * The types the draft renames; whether the base's series index is needed; and, once
 * the renamed types' references are known, the types whose saved rows the comparison
 * reads: those it renames, deletes from or writes saved components' series of, and
 * those whose rows can name a renamed component. A created component's series need
 * neither read.
 */
export function draftReads(record: DraftRecord): {
	renamed: string[];
	series: boolean;
	rows: (renamed: RenamedTypes) => string[];
} {
	const draft = componentPart(record) ?? NO_ENTRIES;
	const saved = (type: string, name: string) =>
		findEntry(draft, { type, name })?.op !== "create";
	const renamed = [...new Set(renamesOf(draft).map(({ type }) => type))];
	const removing = draft.entries.flatMap((entry) =>
		entry.op !== "delete"
			? []
			: [
					entry.type,
					...(entry.cascade ? entry.referrers.map(({ type }) => type) : []),
				],
	);
	return {
		renamed,
		series:
			renamed.length > 0 ||
			removing.length > 0 ||
			changedSeries(seriesPart(record)).some(({ type, component }) =>
				saved(type, component),
			),
		rows: (types) =>
			[
				...new Set([
					...renamed,
					...removing,
					...[...seriesWrites(record, draft)].flatMap(([type, names]) =>
						[...names.keys()].some((name) => saved(type, name)) ? [type] : [],
					),
					...[...types.values()].flatMap(({ incoming }) =>
						incoming.map((field) => field.type),
					),
				]),
			].sort(),
	};
}

// By UTF-16 code unit, which agrees with the server's code-point order below U+10000.
const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const byName = <T extends { name: string }>(a: T, b: T) => text(a.name, b.name);

// As the server compares a stored component: the attributes it sets, without its
// identity and without a value left unset.
function compared(body: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(body).filter(
			([field, value]) =>
				field !== "name" &&
				field !== "component_type" &&
				value !== null &&
				value !== undefined,
		),
	);
}

function fieldChanges(
	before: Record<string, unknown>,
	after: Record<string, unknown>,
): FieldChange[] {
	return [...new Set([...Object.keys(before), ...Object.keys(after)])]
		.sort()
		.flatMap((field) => {
			const from = before[field] ?? null;
			const to = after[field] ?? null;
			return sameValue(from, to) ? [] : [{ field, from, to }];
		});
}

type Changes = Map<string, Map<string, Record<string, unknown>>>;

const at = <T>(map: Map<string, Map<string, T>>, type: string) => {
	const held = map.get(type) ?? new Map<string, T>();
	map.set(type, held);
	return held;
};

// Each saved reference a rename rewrites, by referring type, then name: the attribute
// and the name it takes. A field the referrer's own update sets is left to it.
function followed(draft: Draft, base: DraftBase): Changes {
	const renames = new Map<string, Map<string, string>>();
	for (const rename of renamesOf(draft))
		at(renames, rename.type).set(rename.name, String(rename.patch.name));
	const fields = new Map<
		string,
		{ field: IncomingField; type: string; componentType: string }[]
	>();
	for (const [type, { componentType, incoming }] of base.renamed) {
		if (!renames.has(type)) continue;
		for (const field of incoming) {
			const held = fields.get(field.type) ?? [];
			held.push({ field, type, componentType });
			fields.set(field.type, held);
		}
	}
	const rewritten: Changes = new Map();
	for (const [holder, naming] of fields) {
		for (const row of base.rows.get(holder) ?? []) {
			for (const [attribute, value] of Object.entries(row)) {
				if (typeof value !== "string") continue;
				const match = naming.find(
					({ field, type, componentType }) =>
						renames.get(type)?.has(value) === true &&
						namesThrough(row, attribute, field, componentType),
				);
				if (match === undefined) continue;
				const own = findEntry(draft, { type: holder, name: row.name });
				if (own?.op === "update" && attribute in own.patch) continue;
				const names = at(rewritten, holder);
				names.set(row.name, {
					...names.get(row.name),
					[attribute]: renames.get(match.type)?.get(value),
				});
			}
		}
	}
	return rewritten;
}

function components(
	record: DraftRecord,
	draft: Draft,
	base: DraftBase,
): NetworkVersionComparison["components"] {
	const rewritten = followed(draft, base);
	const writes = seriesWrites(record, draft);
	const unset = (type: string, name: string) =>
		Object.fromEntries(
			[...(writes.get(type)?.get(name) ?? [])].map((field) => [field, null]),
		);
	const byType = new Map(
		[...base.rows].map(([type, rows]) => [
			type,
			new Map(rows.map((row) => [row.name, row])),
		]),
	);
	const saved = (type: string, name: string) => byType.get(type)?.get(name);
	const added = new Map<string, Map<string, Record<string, unknown>>>();
	const removed = new Map<string, Map<string, Record<string, unknown>>>();
	const changed = new Map<string, Map<string, FieldChange[]>>();
	const gone = (type: string, name: string) =>
		deletedBy(draft, { type, name }) !== undefined;
	// A saved component the draft updates, whose references a rename rewrites, or whose
	// series it writes.
	const edit = (type: string, name: string, entry?: UpdateEntry) => {
		if (gone(type, name)) return;
		const follows = { ...rewritten.get(type)?.get(name), ...unset(type, name) };
		const { name: to, ...patch } = entry?.patch ?? {};
		const row = saved(type, name);
		if (typeof to === "string") {
			at(removed, type).set(name, compared(row ?? {}));
			at(added, type).set(to, compared({ ...row, ...patch, ...follows }));
			return;
		}
		const { name: _, ...before } = entry?.before ?? {};
		for (const field of Object.keys(follows)) before[field] = row?.[field];
		at(changed, type).set(name, fieldChanges(before, { ...patch, ...follows }));
	};
	for (const entry of draft.entries) {
		if (entry.op === "create") {
			if (!gone(entry.type, entry.name))
				at(added, entry.type).set(
					entry.name,
					compared({ ...entry.body, ...unset(entry.type, entry.name) }),
				);
		} else if (entry.op === "delete") {
			for (const each of [entry, ...(entry.cascade ? entry.referrers : [])]) {
				const row = saved(each.type, each.name);
				if (row !== undefined)
					at(removed, each.type).set(each.name, compared(row));
			}
		} else {
			edit(entry.type, entry.name, entry);
		}
	}
	for (const held of [rewritten, writes])
		for (const [type, names] of held)
			for (const name of names.keys())
				if (findEntry(draft, { type, name }) === undefined) edit(type, name);
	// A stale draft's cascade can remove a name that the current version no longer holds,
	// which the editor then lets another component be renamed onto: one changed component.
	for (const [type, names] of removed)
		for (const [name, body] of names) {
			const after = added.get(type)?.get(name);
			if (after === undefined) continue;
			names.delete(name);
			added.get(type)?.delete(name);
			at(changed, type).set(name, fieldChanges(body, after));
		}
	const types = new Set([
		...added.keys(),
		...removed.keys(),
		...changed.keys(),
	]);
	const result: Record<string, ComponentTypeComparison> = {};
	for (const type of [...types].sort()) {
		const comparison: ComponentTypeComparison = {
			added: [...(added.get(type) ?? [])]
				.map(([name, body]) => ({ name, body }))
				.sort(byName),
			removed: [...(removed.get(type) ?? [])]
				.map(([name, body]) => ({ name, body }))
				.sort(byName),
			changed: [...(changed.get(type) ?? [])]
				.map(([name, fields]) => ({ name, fields }))
				.filter(({ fields }) => fields.length > 0)
				.sort(byName),
		};
		if (
			comparison.added.length > 0 ||
			comparison.removed.length > 0 ||
			comparison.changed.length > 0
		)
			result[type] = comparison;
	}
	return result;
}

const settled = (constraint: Constraint) => ({
	expression: constraint.expression,
	description: constraint.description ?? "",
});

function constraints(
	record: DraftRecord,
	saved: readonly Constraint[],
): NetworkVersionComparison["constraints"] {
	const after = constraintsAfter(constraintPart(record), saved);
	const before = new Map(saved.map((each) => [each.name, each]));
	const kept = new Map(after.map((each) => [each.name, each]));
	return {
		added: after.filter(({ name }) => !before.has(name)).sort(byName),
		removed: saved.filter(({ name }) => !kept.has(name)).sort(byName),
		changed: after
			.flatMap((each) => {
				const was = before.get(each.name);
				return was === undefined
					? []
					: [
							{
								name: each.name,
								fields: fieldChanges(settled(was), settled(each)),
							},
						];
			})
			.filter(({ fields }) => fields.length > 0)
			.sort(byName),
	};
}

type SeriesKey = { type: string; attribute: string; component: string };

const keyOf = ({ type, attribute, component }: SeriesKey) =>
	JSON.stringify([type, component, attribute]);

const seriesOrder = (a: SeriesKey, b: SeriesKey) =>
	text(a.type, b.type) ||
	text(a.component, b.component) ||
	text(a.attribute, b.attribute);

// The series the draft leaves: a deleted component's go, a renamed one's move, and an
// edited series not held is added at the base's length. Matched by identity and
// length, as the server compares them, so an edit of a held series is no difference.
function series(
	record: DraftRecord,
	draft: Draft,
	base: DraftBase,
): NetworkVersionComparison["series"] {
	const before = new Map<string, ComparedSeries>();
	for (const [type, attributes] of Object.entries(base.series))
		for (const [attribute, components] of Object.entries(attributes))
			for (const [component, length] of Object.entries(components))
				before.set(keyOf({ type, attribute, component }), {
					type,
					attribute,
					component,
					length,
				});
	const after = new Map<string, ComparedSeries>();
	for (const held of before.values()) {
		const key = { type: held.type, name: held.component };
		if (deletedBy(draft, key) !== undefined) continue;
		const moved = { ...held, component: nameIn(draft, key) };
		after.set(keyOf(moved), moved);
	}
	const length = base.network.timesteps?.length ?? 0;
	for (const edit of changedSeries(seriesPart(record))) {
		if (!seriesKept(draft, edit.type, edit.component)) continue;
		const moved = {
			type: edit.type,
			attribute: edit.attribute,
			component: nameIn(draft, { type: edit.type, name: edit.component }),
		};
		if (edit.removed) after.delete(keyOf(moved));
		else if (!after.has(keyOf(moved)))
			after.set(keyOf(moved), { ...moved, length });
	}
	const ordered = (items: Iterable<ComparedSeries>) =>
		[...items].sort(seriesOrder);
	return {
		added: ordered(
			[...after.values()].filter((each) => !before.has(keyOf(each))),
		),
		removed: ordered(
			[...before.values()].filter((each) => !after.has(keyOf(each))),
		),
		changed: ordered(
			[...after.values()].filter(
				(each) =>
					before.has(keyOf(each)) &&
					before.get(keyOf(each))?.length !== each.length,
			),
		).map(({ length, ...each }) => ({
			...each,
			from_length: before.get(keyOf(each))?.length ?? length,
			to_length: length,
		})),
	};
}

/**
 * The comparison the server would answer between the draft's base and the version a
 * Save of the draft writes, built from the draft and what `base` read.
 */
export function draftComparison(
	record: DraftRecord,
	base: DraftBase,
): NetworkVersionComparison {
	const draft = componentPart(record) ?? NO_ENTRIES;
	const timesteps = base.network.timesteps ?? [];
	const span = {
		count: timesteps.length,
		first: timesteps[0] ?? null,
		last: timesteps.at(-1) ?? null,
	};
	const described = base.network.description ?? "";
	const parts = {
		components: components(record, draft, base),
		constraints: constraints(record, base.network.constraints ?? []),
	};
	const counted = Object.values(parts.components);
	return {
		from: base.version,
		to: base.version,
		timesteps: { changed: false, from: span, to: span },
		description: { changed: false, from: described, to: described },
		...parts,
		series: series(record, draft, base),
		derived_values: { added: [], removed: [], changed: [] },
		snapshot_weightings: { changed: false, weightings: [] },
		summary: {
			added: counted.reduce((sum, each) => sum + each.added.length, 0),
			removed: counted.reduce((sum, each) => sum + each.removed.length, 0),
			changed: counted.reduce((sum, each) => sum + each.changed.length, 0),
		},
	};
}
