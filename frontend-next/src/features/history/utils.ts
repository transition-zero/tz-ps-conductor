import type {
	ComponentTypeSummary,
	FieldChange,
	NetworkVersion,
	NetworkVersionComparison,
} from "@tz-ps-conductor/sdk/generated/model";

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
	const shown = items.find((item) => item.version_id === id);
	if (shown === undefined) return null;
	const parent = items.find(
		(item) => item.version_id === shown.parent_version_id,
	);
	return parent === undefined
		? { from: null, to: shown.version_id }
		: { from: parent.version_id, to: shown.version_id };
}

// `from`/`to` win over `version`, and `version` over Current; an empty `from` or `to`
// is a cleared pick, while an id not in the list is ignored. When `from` or `to` is
// given and names nothing, the default pair applies, not `version`.
export function resolvePair(
	search: HistorySearch,
	items: readonly NetworkVersion[],
	current: string | null | undefined,
): Pair {
	const known = (id: string | undefined) =>
		id !== undefined && items.some((item) => item.version_id === id)
			? id
			: null;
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
): Pair {
	if (pair.from === id) return { ...pair, from: null };
	if (pair.to === id) return { ...pair, to: null };
	if (pair.from === null) return { ...pair, from: id };
	if (pair.to === null) return { ...pair, to: id };
	return oldest === pair.to ? { ...pair, to: id } : { ...pair, from: id };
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

// The accent line joins A and B only along one lane: both on it, and every row
// between them on it too.
export function accentSpan(
	rows: readonly HistoryRow[],
	pair: Pair,
): [number, number] | null {
	if (pair.from === null || pair.to === null || pair.from === pair.to) {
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
// Types follow the framework's rank, then any it does not list in the API's order;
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
		.map(([token, changes], index) => ({ token, changes, index }))
		.sort((a, b) => rank(a.token) - rank(b.token) || a.index - b.index)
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

// Rows each section other than the component types draws when it changed. A time axis
// or weighting that changed with equal summaries is one row: "Labels differ", "Values differ".
function sectionChanges(
	comparison: NetworkVersionComparison,
): Record<CompareSection, number> {
	const { timesteps, snapshot_weightings, series } = comparison;
	const summaries = (["count", "first", "last"] as const).filter(
		(key) => timesteps.from[key] !== timesteps.to[key],
	).length;
	const weightings = snapshot_weightings.weightings.filter(
		({ changed }) => changed,
	).length;
	return {
		timesteps: timesteps.changed ? Math.max(summaries, 1) : 0,
		snapshot_weightings: snapshot_weightings.changed
			? Math.max(weightings, 1)
			: 0,
		description: comparison.description.changed ? 1 : 0,
		constraints: changedFields(comparison.constraints),
		derived_values: changedFields(comparison.derived_values),
		series: series.added.length + series.removed.length + series.changed.length,
	};
}

export function otherChangedSections(
	comparison: NetworkVersionComparison,
): CompareSection[] {
	return Object.entries(sectionChanges(comparison))
		.filter(([, count]) => count > 0)
		.map(([section]) => section as CompareSection);
}

// One per changed component per field, one per added or removed component, and one per
// changed row of every other section.
export function countChanges(comparison: NetworkVersionComparison): number {
	const components = Object.values(comparison.components).reduce(
		(sum, changes) => sum + changedFields(changes),
		0,
	);
	return Object.values(sectionChanges(comparison)).reduce(
		(sum, count) => sum + count,
		components,
	);
}
