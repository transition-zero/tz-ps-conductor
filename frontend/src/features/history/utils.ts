import { linkOptions } from "@tanstack/react-router";
import type {
	ComponentTypeSummary,
	FieldChange,
	NetworkVersion,
	NetworkVersionComparison,
	WeightingSummary,
} from "@tz-ps-conductor/sdk/generated/model";
import { type DraftRecord, restsOn } from "@/features/drafts/record";
import { changeCount } from "@/features/drafts/utils";
import { DRAFT_PICK } from "@/features/history/constants";

export interface HistorySearch {
	from?: string;
	to?: string;
	version?: string;
}

export interface Pair {
	from: string | null;
	to: string | null;
}

// The router parses `?from=2` as a number, and a warehouse may number its version ids.
export function readHistorySearch(
	search: Record<string, unknown>,
): HistorySearch {
	const read = (key: string) => {
		const value = search[key];
		return typeof value === "string" || typeof value === "number"
			? { [key]: String(value) }
			: {};
	};
	return { ...read("from"), ...read("to"), ...read("version") };
}

export function isPinned(search: HistorySearch) {
	return (
		search.from !== undefined &&
		search.to !== undefined &&
		search.version === undefined
	);
}

export function pinnedPair({ from, to }: HistorySearch): Pair {
	const base = from || null;
	const compare = to || null;
	return { from: base, to: compare === base ? null : compare };
}

function pairEnding(
	items: readonly NetworkVersion[],
	id: string | null | undefined,
): Pair | null {
	const shown =
		id === DRAFT_PICK
			? undefined
			: items.find((item) => item.version_id === id);
	if (shown === undefined) return null;
	const parent = items.find(
		(item) =>
			item.version_id === shown.parent_version_id &&
			item.version_id !== DRAFT_PICK,
	);
	return parent === undefined
		? { from: null, to: shown.version_id }
		: { from: parent.version_id, to: shown.version_id };
}

export function changesLink(
	project: string,
	name: string,
	pair: { from: string; to: string },
	compareFrom?: "overview" | "breadcrumb" | "network_menu",
) {
	return linkOptions({
		to: "/projects/$project/networks/$name/versions",
		params: { project, name },
		search: pair,
		state: { canGoBack: true, compareFrom },
	});
}

export function changesPair(
	items: readonly NetworkVersion[],
	id: string | null | undefined,
): { from: string; to: string } | null {
	const parent = items.find(
		(item) => item.version_id === id,
	)?.parent_version_id;
	return id == null ||
		parent == null ||
		!items.some((item) => item.version_id === parent)
		? null
		: { from: parent, to: id };
}

// The version a draft can be compared with: its base, while the whole draft rests on
// Current, holds a change and `items` lists Current under an id other than the token.
// Null when the draft cannot be picked.
export function draftPickBase(
	record: DraftRecord | undefined,
	current: string | null | undefined,
	items: readonly NetworkVersion[],
): string | null {
	return record !== undefined &&
		current != null &&
		current !== DRAFT_PICK &&
		changeCount(record) > 0 &&
		restsOn(record, current) &&
		items.some((item) => item.version_id === current)
		? record.baseVersion
		: null;
}

// `from`/`to` win over `version`, and `version` over Current; an empty `from` or `to`
// is a cleared pick, while an id not in the list is ignored. When `from` or `to` is
// given and names nothing, the default pair applies, not `version`. `to` naming the
// draft pairs it with `draftBase`, whatever `from` says; without one it is unknown.
export function resolvePair(
	search: HistorySearch,
	items: readonly NetworkVersion[],
	current: string | null | undefined,
	draftBase: string | null = null,
): Pair {
	const known = (id: string | undefined) =>
		id !== undefined &&
		id !== DRAFT_PICK &&
		items.some((item) => item.version_id === id)
			? id
			: null;
	if (search.to === DRAFT_PICK && known(draftBase ?? undefined) !== null) {
		return { from: draftBase, to: DRAFT_PICK };
	}
	if (search.from !== undefined || search.to !== undefined) {
		const from = known(search.from);
		const to = known(search.to);
		if (from !== null || to !== null || (!search.from && !search.to)) {
			return from === to ? { from, to: null } : { from, to };
		}
	} else {
		const asked = pairEnding(items, search.version);
		if (asked !== null) return asked;
	}
	const latest = pairEnding(items, current);
	return latest?.from == null ? { from: null, to: null } : latest;
}

export function pairSearch({ from, to }: Pair) {
	return { from: from ?? "", to: to ?? "" };
}

export function pickVersion(
	pair: Pair,
	oldest: string | null,
	id: string,
	draftBase: string | null = null,
): Pair {
	if (id === DRAFT_PICK) {
		return pair.to === DRAFT_PICK
			? { ...pair, to: null }
			: { from: draftBase, to: DRAFT_PICK };
	}
	if (pair.to === DRAFT_PICK) {
		return { from: pair.from, to: pair.from === id ? null : id };
	}
	if (pair.from === id) return { ...pair, from: null };
	if (pair.to === id) return { ...pair, to: null };
	if (pair.from === null) return { ...pair, from: id };
	if (pair.to === null) return { ...pair, to: id };
	return oldest === pair.to ? { ...pair, to: id } : { ...pair, from: id };
}

/**
 * The pair with the one lower in `order`, the panel's rows newest first, as Base, so two
 * versions of the same time and number are ordered as the panel shows them.
 */
export function orderByAge(pair: Pair, order: readonly string[]): Pair {
	const { from, to } = pair;
	if (from === null || to === null) return pair;
	const base = order.indexOf(from);
	const compare = order.indexOf(to);
	return base !== -1 && compare !== -1 && base < compare
		? { from: to, to: from }
		: pair;
}

/**
 * The pair one step newer (`by` -1) or older (1) through `order`, the panel's rows newest
 * first: Base alone, or both when Base would land on Compare. From the draft, which is
 * Compare only beside its own base, only Older moves, making that base Compare. Base
 * never lands on the draft. Null when there is no such step.
 */
export function stepPair(
	pair: Pair,
	order: readonly string[],
	draftBase: string | null,
	by: -1 | 1,
): { from: string; to: string } | null {
	const { from, to } = pair;
	if (from === null || to === null) return null;
	const base = order.indexOf(from);
	const compare = order.indexOf(to);
	if (base === -1 || compare === -1) return null;
	const next =
		to === DRAFT_PICK
			? { from: by === 1 ? order[base + 1] : undefined, to: from }
			: {
					from: order[base + by],
					to: base + by === compare ? order[compare + by] : to,
				};
	if (
		next.from === undefined ||
		next.to === undefined ||
		next.from === DRAFT_PICK ||
		(next.to === DRAFT_PICK && next.from !== draftBase)
	)
		return null;
	return { from: next.from, to: next.to };
}

export interface HistoryRow {
	version: NetworkVersion;
	lane: number;
	above: number[];
	below: number[];
	joining: number[];
	restoredFrom: { number: number } | { id: string } | undefined;
	overtaken: boolean;
}

export interface History {
	rows: HistoryRow[];
	laneCount: number;
}

function newestFirst(a: NetworkVersion, b: NetworkVersion) {
	return (
		Date.parse(b.created_at) - Date.parse(a.created_at) ||
		b.version_number - a.version_number
	);
}

function activeLanes(lanes: (string | null)[]) {
	return lanes.flatMap((id, lane) => (id === null ? [] : [lane]));
}

// Each lane waits for the version its line leads to, as `git log --graph` does.
export function buildHistory(
	versions: readonly NetworkVersion[],
	currentId: string | null | undefined,
): History {
	const byId = new Map(versions.map((item) => [item.version_id, item]));
	const currentLine = new Set<string>();
	for (
		let at = byId.get(currentId ?? "");
		at !== undefined && !currentLine.has(at.version_id);
		at = byId.get(at.parent_version_id ?? "")
	) {
		currentLine.add(at.version_id);
	}

	const lanes: (string | null)[] = [];
	let laneCount = 1;
	const rows = [...versions]
		.reverse()
		.sort(newestFirst)
		.map((version): HistoryRow => {
			const waiting = activeLanes(lanes).filter(
				(lane) => lanes[lane] === version.version_id,
			);
			let lane = waiting[0] ?? lanes.indexOf(null);
			if (lane === -1) {
				lane = lanes.length;
			}
			const above = activeLanes(lanes).filter(
				(other) => !waiting.includes(other) || other === lane,
			);
			for (const other of waiting) {
				lanes[other] = null;
			}
			const parent = version.parent_version_id ?? null;
			lanes[lane] = parent !== null && byId.has(parent) ? parent : null;
			while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
				lanes.pop();
			}
			laneCount = Math.max(laneCount, lane + 1, lanes.length);
			const restored = version.restored_from;
			const listed = restored == null ? undefined : byId.get(restored);
			return {
				version,
				lane,
				above,
				below: activeLanes(lanes),
				joining: waiting.filter((other) => other !== lane),
				restoredFrom:
					restored == null
						? undefined
						: listed === undefined
							? { id: restored }
							: { number: listed.version_number },
				overtaken:
					currentLine.size > 0 &&
					version.authoring_run_id != null &&
					!currentLine.has(version.version_id),
			};
		});
	return { rows, laneCount };
}

export interface DraftRail {
	lane: number;
	laneCount: number;
	rows: readonly HistoryRow[];
	// -1 when the base is not in the list, which leaves `rows` as they were.
	base: number;
}

// The draft row sits above the first row. Its line runs down the base's own lane, or
// down a lane of its own, joined into the base, when a row above the base uses that lane.
export function railToDraft(
	{ rows, laneCount }: History,
	baseId: string | null | undefined,
): DraftRail {
	const base = rows.findIndex((row) => row.version.version_id === baseId);
	const target = rows[base];
	if (target === undefined) return { lane: 0, laneCount, rows, base: -1 };
	const taken = rows
		.slice(0, base)
		.some(
			(row) =>
				row.lane === target.lane ||
				[row.above, row.below, row.joining].some((lanes) =>
					lanes.includes(target.lane),
				),
		);
	const lane = taken ? laneCount : target.lane;
	const added = (lanes: number[]) =>
		lanes.includes(lane) ? lanes : [...lanes, lane];
	return {
		lane,
		laneCount: Math.max(laneCount, lane + 1),
		base,
		rows: rows.map((row, index) =>
			index > base
				? row
				: index < base
					? { ...row, above: added(row.above), below: added(row.below) }
					: taken
						? { ...row, joining: added(row.joining) }
						: { ...row, above: added(row.above) },
		),
	};
}

// The accent line joins A and B only along one lane: both on it, and every row
// between them on it too. The draft's own line carries its accent.
export function accentSpan(
	rows: readonly HistoryRow[],
	pair: Pair,
): [number, number] | null {
	if (
		pair.from === null ||
		pair.to === null ||
		pair.from === pair.to ||
		pair.to === DRAFT_PICK ||
		pair.from === DRAFT_PICK
	) {
		return null;
	}
	const ends = [pair.from, pair.to].map((id) =>
		rows.findIndex((row) => row.version.version_id === id),
	);
	if (ends.includes(-1)) return null;
	const first = Math.min(...ends);
	const last = Math.max(...ends);
	const lane = rows[first]?.lane;
	const sameLane = rows
		.slice(first, last + 1)
		.every(
			(row, step, span) =>
				row.lane === lane &&
				(step === span.length - 1 || row.below.includes(row.lane)),
		);
	return sameLane ? [first, last] : null;
}

export interface CompareAttribute {
	field: string;
	rows: { name: string; from: unknown; to: unknown }[];
}

export interface CompareGroup {
	token: string;
	glyph: string;
	attributes: CompareAttribute[];
	added: string[];
	removed: string[];
}

// The API groups a type by component, then field; the table by field, then component.
// Types follow the framework's rank, then url token, as its contract orders a list;
// fields follow `fieldOrder` where it names them, then first seen.
export function compareGroups(
	components: NetworkVersionComparison["components"],
	declared: readonly ComponentTypeSummary[] | undefined,
	fieldOrder: (token: string) => readonly string[] | undefined,
): CompareGroup[] {
	const rank = (token: string) =>
		declared?.find((type) => type.url_token === token)?.display.rank ??
		Number.POSITIVE_INFINITY;
	return Object.entries(components)
		.map(([token, changes]) => ({ token, changes }))
		.sort(
			(a, b) =>
				rank(a.token) - rank(b.token) ||
				(a.token < b.token ? -1 : a.token > b.token ? 1 : 0),
		)
		.map(({ token, changes }) => {
			const byField = new Map<string, CompareAttribute>();
			for (const component of changes.changed) {
				for (const { field, from, to } of component.fields) {
					const attribute = byField.get(field) ?? { field, rows: [] };
					attribute.rows.push({ name: component.name, from, to });
					byField.set(field, attribute);
				}
			}
			const order = fieldOrder(token) ?? [];
			const place = (field: string) => {
				const at = order.indexOf(field);
				return at === -1 ? Number.POSITIVE_INFINITY : at;
			};
			const seen = [...byField.keys()];
			const attributes = [...byField.values()].sort(
				(a, b) =>
					place(a.field) - place(b.field) ||
					seen.indexOf(a.field) - seen.indexOf(b.field),
			);
			return {
				token,
				glyph:
					declared?.find((type) => type.url_token === token)?.display.glyph ??
					"generic",
				attributes,
				added: changes.added.map(({ name }) => name),
				removed: changes.removed.map(({ name }) => name),
			};
		});
}

export type CompareSection =
	| "timesteps"
	| "snapshot_weightings"
	| "description"
	| "constraints"
	| "derived_values"
	| "series";

export type PlainRow = { key: string; counted: boolean } & (
	| {
			kind: "timesteps";
			field: "count" | "first" | "last";
			from: number | string | null;
			to: number | string | null;
	  }
	| { kind: "labels-differ" }
	| {
			kind: "weighting";
			name: string;
			from: WeightingSummary;
			to: WeightingSummary;
	  }
	| { kind: "values-differ"; name: string | undefined }
	| { kind: "description"; from: string; to: string }
);

export type ListSection = "constraints" | "derived_values" | "series";

export interface SectionListRow {
	key: string;
	name: string;
	from?: unknown;
	to?: unknown;
	series?: { type: string; component: string; attribute: string };
	length?: number;
}

export interface SectionList {
	id: string;
	section: ListSection;
	kind: "added" | "removed" | "field" | "length";
	field?: string;
	rows: SectionListRow[];
}

export interface SectionGroup {
	section: CompareSection;
	plain: PlainRow[];
	lists: SectionList[];
}

const LISTED_FIELDS = ["expression", "unit", "description"];

function sameWeighting(a: WeightingSummary, b: WeightingSummary) {
	const sorted = ({ values }: WeightingSummary) =>
		[...values].sort((x, y) => x.value - y.value || x.snapshots - y.snapshots);
	const left = sorted(a);
	const right = sorted(b);
	return (
		a.other_snapshots === b.other_snapshots &&
		left.length === right.length &&
		left.every(
			({ value, snapshots }, index) =>
				value === right[index]?.value && snapshots === right[index]?.snapshots,
		)
	);
}

function namedLists(
	section: "constraints" | "derived_values",
	changes: {
		added: readonly { name: string }[];
		removed: readonly { name: string }[];
		changed: readonly { name: string; fields: readonly FieldChange[] }[];
	},
): SectionList[] {
	const byField = new Map<string, SectionListRow[]>();
	for (const { name, fields } of changes.changed) {
		for (const { field, from, to } of fields) {
			const rows = byField.get(field) ?? [];
			rows.push({ key: name, name, from, to });
			byField.set(field, rows);
		}
	}
	const place = (field: string) => {
		const at = LISTED_FIELDS.indexOf(field);
		return at === -1 ? LISTED_FIELDS.length : at;
	};
	const named = ({ name }: { name: string }) => ({ key: name, name });
	const lists: SectionList[] = [
		{
			id: `section:${section}|added`,
			section,
			kind: "added",
			rows: changes.added.map(named),
		},
		{
			id: `section:${section}|removed`,
			section,
			kind: "removed",
			rows: changes.removed.map(named),
		},
		...[...byField]
			.sort(([a], [b]) => place(a) - place(b))
			.map(([field, rows]) => ({
				id: `section:${section}|field:${field}`,
				section,
				kind: "field" as const,
				field,
				rows,
			})),
	];
	return lists.filter(({ rows }) => rows.length > 0);
}

function seriesLists({ series }: NetworkVersionComparison): SectionList[] {
	const row = (
		entry: { type: string; component: string; attribute: string },
		rest: Pick<SectionListRow, "from" | "to" | "length">,
	): SectionListRow => ({
		key: JSON.stringify([entry.type, entry.component, entry.attribute]),
		name: entry.component,
		series: entry,
		...rest,
	});
	const lists: SectionList[] = [
		{
			id: "section:series|added",
			section: "series",
			kind: "added",
			rows: series.added.map((entry) => row(entry, { length: entry.length })),
		},
		{
			id: "section:series|removed",
			section: "series",
			kind: "removed",
			rows: series.removed.map((entry) => row(entry, { length: entry.length })),
		},
		{
			id: "section:series|changed",
			section: "series",
			kind: "length",
			rows: series.changed.map((entry) =>
				row(entry, { from: entry.from_length, to: entry.to_length }),
			),
		},
	];
	return lists.filter(({ rows }) => rows.length > 0);
}

function timeAxisRows({ timesteps }: NetworkVersionComparison): PlainRow[] {
	if (!timesteps.changed) return [];
	const rows = (["count", "first", "last"] as const).map((field) => ({
		key: field,
		counted: timesteps.from[field] !== timesteps.to[field],
		kind: "timesteps" as const,
		field,
		from: timesteps.from[field],
		to: timesteps.to[field],
	}));
	return rows.some(({ counted }) => counted)
		? rows
		: [{ key: "labels", counted: true, kind: "labels-differ" }];
}

function weightingRows({
	snapshot_weightings: { changed, weightings },
}: NetworkVersionComparison): PlainRow[] {
	if (!changed) return [];
	const rows = weightings
		.filter((weighting) => weighting.changed)
		.map((weighting): PlainRow => {
			const { name, from, to } = weighting;
			return sameWeighting(from, to)
				? { key: name, counted: true, kind: "values-differ", name }
				: { key: name, counted: true, kind: "weighting", name, from, to };
		});
	return rows.length > 0
		? rows
		: [
				{
					key: "values",
					counted: true,
					kind: "values-differ",
					name: undefined,
				},
			];
}

// The groups for each section other than the component types, in drawing order; one
// that did not change is absent. The header's count equals the changed rows drawn: a
// time axis that changed draws its unchanged rows as context, and one whose count,
// start and end agree is a single "Labels differ" row, as a weighting with equal
// summaries is "Values differ".
export function sectionGroups(
	comparison: NetworkVersionComparison,
): SectionGroup[] {
	const { description } = comparison;
	const groups: SectionGroup[] = [
		{ section: "timesteps", plain: timeAxisRows(comparison), lists: [] },
		{
			section: "snapshot_weightings",
			plain: weightingRows(comparison),
			lists: [],
		},
		{
			section: "description",
			plain: description.changed
				? [
						{
							key: "description",
							counted: true,
							kind: "description",
							from: description.from,
							to: description.to,
						},
					]
				: [],
			lists: [],
		},
		{
			section: "constraints",
			plain: [],
			lists: namedLists("constraints", comparison.constraints),
		},
		{
			section: "derived_values",
			plain: [],
			lists: namedLists("derived_values", comparison.derived_values),
		},
		{ section: "series", plain: [], lists: seriesLists(comparison) },
	];
	return groups.filter(
		({ plain, lists }) => plain.length > 0 || lists.length > 0,
	);
}

function changedFields(changes: {
	added: readonly unknown[];
	removed: readonly unknown[];
	changed: readonly { fields: readonly FieldChange[] }[];
}) {
	return (
		changes.added.length +
		changes.removed.length +
		changes.changed.reduce((sum, { fields }) => sum + fields.length, 0)
	);
}

export function countChanges(
	comparison: NetworkVersionComparison,
	sections: readonly SectionGroup[],
): number {
	const components = Object.values(comparison.components).reduce(
		(sum, changes) => sum + changedFields(changes),
		0,
	);
	return sections.reduce(
		(sum, { plain, lists }) =>
			sum +
			plain.filter(({ counted }) => counted).length +
			lists.reduce((rows, list) => rows + list.rows.length, 0),
		components,
	);
}
