import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import {
	type AxisFingerprint,
	changedSeries,
	type SeriesDraft,
	withoutSeries,
} from "#/features/series/series-draft";
import { nextFreeName } from "../grid/values";
import {
	currentName,
	type DeleteEntry,
	type Draft,
	type DraftEntry,
	deleteComponent,
	deletedBy,
	type EntryKey,
	entryId,
	type IncomingField,
	renameComponent,
	sameValue,
	type UpdateEntry,
} from "./draft";
import {
	componentPart,
	type DraftRecord,
	followCreates,
	recordOf,
	seriesPart,
} from "./record";

export interface AtVersion {
	target: string;
	axis: AxisFingerprint;
	// The touched types' components at the target, by url token.
	components: ReadonlyMap<string, readonly ComponentBody[]>;
	// Each cascade delete's closure at the target, by `entryId`.
	closures: ReadonlyMap<string, readonly EntryKey[]>;
	// Whether the time axis changed, and, by `seriesId`, whether the target holds
	// another series than the base did. A series absent from `changed` could not be
	// compared.
	series?: {
		axisChanged: boolean;
		changed: ReadonlyMap<string, boolean>;
	};
}

export interface FieldConflict {
	field: string;
	before: unknown;
	mine: unknown;
	theirs: unknown;
}

// `entry` is the draft entry less the fields the target already holds at the draft's
// value; a conflicting field still holds mine.
export interface RebaseItem {
	entry: DraftEntry;
	outcome: "carried" | "dropped" | "flagged";
	dropped?: "already-deleted" | "already-applied";
	conflicts: FieldConflict[];
	gone?: boolean;
	taken?: { name: string; suggestion: string };
	grew?: { closure: EntryKey[]; added: EntryKey[] };
}

// `component` is the draft's key for it, as the series draft holds it.
export interface SeriesKey {
	type: string;
	attribute: string;
	component: string;
}

export const seriesId = ({ type, attribute, component }: SeriesKey) =>
	JSON.stringify(["series", type, attribute, component]);

export interface SeriesItem {
	key: SeriesKey;
	cells: number;
	whole: boolean;
	outcome: "carried" | "dropped" | "flagged";
	dropped?: "axis-changed" | "already-deleted";
	gone?: boolean;
	changed?: "differs" | "unknown";
	// The create it rides on; dropping the create drops the series.
	create?: EntryKey;
}

export interface Rebase {
	target: string;
	axis: AxisFingerprint;
	items: RebaseItem[];
	series: SeriesItem[];
}

// `side` is a series' choice: "mine" keeps the edited cells over the target's series.
export interface Choice {
	drop?: boolean;
	keep?: boolean;
	rename?: string;
	fields?: Record<string, "mine" | "theirs">;
	side?: "mine" | "theirs";
}

// By `entryId` of the item's entry, or `seriesId` of a series item's key.
export type Choices = ReadonlyMap<string, Choice>;

export type RebaseSource = Draft & {
	series?: SeriesDraft["changes"];
	values?: SeriesDraft["values"];
};

function carried(entry: DraftEntry): RebaseItem {
	return { entry, outcome: "carried", conflicts: [] };
}

function dropped(
	entry: DraftEntry,
	reason: "already-deleted" | "already-applied",
): RebaseItem {
	return { entry, outcome: "dropped", dropped: reason, conflicts: [] };
}

function planDelete(
	entry: DeleteEntry,
	saved: ReadonlyMap<string, ComponentBody>,
	closures: AtVersion["closures"],
): RebaseItem {
	if (!saved.has(entry.name)) {
		return dropped(entry, "already-deleted");
	}
	if (!entry.cascade) {
		return carried(entry);
	}
	const closure = [...(closures.get(entryId(entry)) ?? entry.referrers)];
	const before = new Set(entry.referrers.map(entryId));
	const added = closure.filter((key) => !before.has(entryId(key)));
	return added.length === 0
		? carried({ ...entry, referrers: closure })
		: {
				entry,
				outcome: "flagged",
				conflicts: [],
				grew: { closure, added },
			};
}

function planUpdate(
	entry: UpdateEntry,
	saved: ReadonlyMap<string, ComponentBody>,
	suggest: (type: string, name: string) => string,
): RebaseItem {
	const body = saved.get(entry.name);
	if (body === undefined) {
		return { entry, outcome: "flagged", conflicts: [], gone: true };
	}
	const patch = { ...entry.patch };
	const before = { ...entry.before };
	const conflicts: FieldConflict[] = [];
	for (const [field, mine] of Object.entries(entry.patch)) {
		if (field === "name") {
			continue;
		}
		const theirs = body[field] ?? null;
		if (sameValue(theirs, entry.before[field])) {
			continue;
		}
		if (sameValue(theirs, mine)) {
			delete patch[field];
			delete before[field];
		} else {
			conflicts.push({ field, before: entry.before[field], mine, theirs });
		}
	}
	if (Object.keys(patch).length === 0) {
		return dropped(entry, "already-applied");
	}
	const next = { ...entry, patch, before };
	const name = currentName(next);
	const taken =
		name !== entry.name && saved.has(name)
			? { name, suggestion: suggest(entry.type, name) }
			: undefined;
	return conflicts.length === 0 && taken === undefined
		? carried(next)
		: {
				entry: next,
				outcome: "flagged",
				conflicts,
				...(taken === undefined ? {} : { taken }),
			};
}

function planSeries(
	draft: RebaseSource,
	atVersion: AtVersion,
	savedOf: (type: string) => ReadonlyMap<string, ComponentBody>,
): SeriesItem[] {
	const held = changedSeries({
		baseVersion: draft.baseVersion,
		changes: draft.series ?? {},
		...(draft.values === undefined ? {} : { values: draft.values }),
	});
	return held.map(
		({ type, attribute, component, cells, values }): SeriesItem => {
			const key = { type, attribute, component };
			const item = {
				key,
				cells: Object.keys(cells).length,
				whole: values !== undefined,
			};
			if (atVersion.series?.axisChanged) {
				return { ...item, outcome: "dropped", dropped: "axis-changed" };
			}
			const entryKey = { type, name: component };
			if (
				draft.entries.some(
					(entry) =>
						entry.op === "create" &&
						entry.type === type &&
						entry.name === component,
				)
			) {
				return { ...item, outcome: "carried", create: entryKey };
			}
			if (!savedOf(type).has(component)) {
				return deletedBy(draft, entryKey) === undefined
					? { ...item, outcome: "flagged", gone: true }
					: { ...item, outcome: "dropped", dropped: "already-deleted" };
			}
			const changed = atVersion.series?.changed.get(seriesId(key));
			return changed === false
				? { ...item, outcome: "carried" }
				: {
						...item,
						outcome: "flagged",
						changed: changed === true ? "differs" : "unknown",
					};
		},
	);
}

export function planRebase(draft: RebaseSource, atVersion: AtVersion): Rebase {
	const savedOf = (type: string) =>
		new Map(
			(atVersion.components.get(type) ?? []).map((body) => [body.name, body]),
		);
	const suggest = (type: string, name: string) =>
		nextFreeName(name, [
			...savedOf(type).keys(),
			...draft.entries.filter((entry) => entry.type === type).map(currentName),
		]);

	const items = draft.entries.map((entry): RebaseItem => {
		const saved = savedOf(entry.type);
		if (entry.op === "delete") {
			return planDelete(entry, saved, atVersion.closures);
		}
		if (entry.op === "create") {
			return saved.has(entry.name)
				? {
						entry,
						outcome: "flagged",
						conflicts: [],
						taken: {
							name: entry.name,
							suggestion: suggest(entry.type, entry.name),
						},
					}
				: carried(entry);
		}
		return planUpdate(entry, saved, suggest);
	});
	return {
		target: atVersion.target,
		axis: atVersion.axis,
		items,
		series: planSeries(draft, atVersion, savedOf),
	};
}

function resolved(item: RebaseItem, choice: Choice | undefined): boolean {
	if (item.outcome !== "flagged" || choice?.drop === true) {
		return true;
	}
	return (
		item.gone !== true &&
		item.conflicts.every(
			(conflict) => choice?.fields?.[conflict.field] !== undefined,
		) &&
		(item.taken === undefined ||
			(choice?.rename !== undefined &&
				choice.rename !== "" &&
				choice.rename !== item.taken.name)) &&
		(item.grew === undefined || choice?.keep === true)
	);
}

function seriesResolved(item: SeriesItem, choice: Choice | undefined) {
	if (item.outcome !== "flagged" || choice?.drop === true) {
		return true;
	}
	return item.gone !== true && choice?.side !== undefined;
}

export function unresolved(rebase: Rebase, choices: Choices): number {
	return (
		rebase.items.filter(
			(item) => !resolved(item, choices.get(entryId(item.entry))),
		).length +
		rebase.series.filter(
			(item) => !seriesResolved(item, choices.get(seriesId(item.key))),
		).length
	);
}

// Whether a series is left out by its own outcome or choice, or by its create's.
export function seriesDropped(item: SeriesItem, choices: Choices): boolean {
	const choice = choices.get(seriesId(item.key));
	return (
		item.outcome === "dropped" ||
		item.gone === true ||
		choice?.drop === true ||
		choice?.side === "theirs" ||
		(item.create !== undefined &&
			choices.get(entryId(item.create))?.drop === true)
	);
}

function chooseFields(
	item: RebaseItem,
	choice: Choice | undefined,
): DraftEntry | undefined {
	const { entry } = item;
	if (entry.op !== "update" || item.conflicts.length === 0) {
		return entry;
	}
	const patch = { ...entry.patch };
	const before = { ...entry.before };
	for (const conflict of item.conflicts) {
		if (choice?.fields?.[conflict.field] === "theirs") {
			delete patch[conflict.field];
			delete before[conflict.field];
		} else {
			before[conflict.field] = conflict.theirs;
		}
	}
	return Object.keys(patch).length === 0
		? undefined
		: { ...entry, patch, before };
}

// `incoming` lists, by url token, the fields that can name a component of that type,
// so that a rename chosen here follows into the other entries.
export function applyRebase(
	draft: Draft,
	rebase: Rebase,
	choices: Choices,
	incoming: ReadonlyMap<string, readonly IncomingField[]>,
): Draft {
	const entries: DraftEntry[] = [];
	const renames: [EntryKey, string][] = [];
	const cascades: [EntryKey, EntryKey[]][] = [];
	for (const item of rebase.items) {
		const choice = choices.get(entryId(item.entry));
		if (item.outcome === "dropped" || item.gone || choice?.drop) {
			continue;
		}
		const entry = chooseFields(item, choice);
		if (entry === undefined) {
			continue;
		}
		entries.push(entry);
		const key = { type: entry.type, name: entry.name };
		if (item.taken !== undefined && choice?.rename !== undefined) {
			renames.push([key, choice.rename]);
		}
		if (item.grew !== undefined) {
			cascades.push([key, item.grew.closure]);
		}
	}
	let next: Draft = { ...draft, baseVersion: rebase.target, entries };
	for (const [key, name] of renames) {
		next = renameComponent(
			next,
			key,
			name,
			undefined,
			incoming.get(key.type) ?? [],
		);
	}
	for (const [key, referrers] of cascades) {
		next = deleteComponent(
			next,
			key,
			{ cascade: true, referrers },
			incoming.get(key.type) ?? [],
		);
	}
	return next;
}

// The whole draft on the target. A created component's series follow its create
// through a rename or a drop chosen here.
export function applyRecordRebase(
	record: DraftRecord,
	rebase: Rebase,
	choices: Choices,
	incoming: ReadonlyMap<string, readonly IncomingField[]>,
): DraftRecord | undefined {
	const component = applyRebase(record, rebase, choices, incoming);
	let series: SeriesDraft | undefined = {
		baseVersion: rebase.target,
		baseAxis: rebase.axis,
		changes: record.series,
		...(record.values === undefined ? {} : { values: record.values }),
	};
	for (const item of rebase.series) {
		if (seriesDropped(item, choices)) {
			const { type, attribute, component: name } = item.key;
			series = withoutSeries(series, type, attribute, name);
		}
	}
	const next = followCreates(
		record,
		recordOf(
			{ baseVersion: rebase.target, entries: component.entries },
			series,
		),
	);
	return recordOf(componentPart(next), seriesPart(next));
}
