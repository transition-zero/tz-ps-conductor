import type {
	ExtendedFloat,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { own } from "@/lib/own";

// url token -> attribute -> component -> timestep index -> the text typed into it.
export type SeriesCells = Record<string, string>;
export type SeriesChanges = Record<
	string,
	Record<string, Record<string, SeriesCells>>
>;

// url token -> attribute -> component -> a whole series, under the text cells. Never
// cloned: an edit to the cells leaves it shared with every Undo snapshot.
export type SeriesValues = Record<
	string,
	Record<string, Record<string, Float64Array>>
>;

// url token -> attribute -> component -> a series the draft removes, which a save sends
// as `null`: the attribute is left unset, never uncovering a static value.
export type SeriesRemovals = Record<
	string,
	Record<string, Record<string, true>>
>;

// url token -> the draft's key -> the component's name at the draft's base, for a
// component a save renamed while the series stayed on that base.
export type BaseNames = Record<string, Record<string, string>>;

// `digest` covers every label in order. Without it, the count and the ends cannot tell
// two axes of one span apart.
export interface AxisFingerprint {
	count: number;
	first: string;
	last: string;
	digest?: string;
}

// cyrb53: a 53-bit hash, enough to tell two axes apart without storing either.
function digestOf(labels: readonly string[]): string {
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	const mix = (code: number) => {
		h1 = Math.imul(h1 ^ code, 2654435761);
		h2 = Math.imul(h2 ^ code, 1597334677);
	};
	for (const label of labels) {
		// Its length first, so ["ab", "c"] and ["a", "bc"] differ whatever a label holds.
		mix(label.length);
		for (let index = 0; index < label.length; index += 1) {
			mix(label.charCodeAt(index));
		}
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
	h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
	h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export const axisFingerprint = (
	labels: readonly string[],
): AxisFingerprint => ({
	count: labels.length,
	first: labels[0] ?? "",
	last: labels.at(-1) ?? "",
	digest: digestOf(labels),
});

export type AxisMatch = "same" | "changed" | "unverified";

export function matchAxis(
	kept: AxisFingerprint | undefined,
	target: AxisFingerprint,
): AxisMatch {
	// With no digest the axis cannot be checked, whatever its count and ends say.
	if (kept?.digest === undefined) return "unverified";
	if (
		kept.count !== target.count ||
		kept.first !== target.first ||
		kept.last !== target.last
	) {
		return "changed";
	}
	return kept.digest === target.digest ? "same" : "changed";
}

// A fingerprint with no digest cannot be checked further, but a length or an end that
// differs still shows another axis.
export function axisCompatible(
	kept: AxisFingerprint,
	target: AxisFingerprint,
): boolean {
	return (
		matchAxis(kept, target) !== "changed" &&
		kept.count === target.count &&
		kept.first === target.first &&
		kept.last === target.last
	);
}

/**
 * The series part where it rests on `version` and, where it records an axis and `axis`
 * is known, on that axis; its removals and positions mean nothing on another.
 */
export function seriesPartAt(
	part: SeriesDraft | undefined,
	version: string,
	axis: AxisFingerprint | undefined,
): SeriesDraft | undefined {
	return part?.baseVersion === version &&
		(part.baseAxis === undefined ||
			axis === undefined ||
			axisCompatible(part.baseAxis, axis))
		? part
		: undefined;
}

export interface SeriesDraft {
	baseVersion: string;
	baseAxis?: AxisFingerprint;
	changes: SeriesChanges;
	values?: SeriesValues;
	removed?: SeriesRemovals;
	baseNames?: BaseNames;
}

export interface ChangedSeries {
	type: string;
	attribute: string;
	component: string;
	cells: SeriesCells;
	values?: Float64Array;
	removed?: true;
}

export function changedSeries(draft: SeriesDraft | undefined): ChangedSeries[] {
	const found = new Map<string, ChangedSeries>();
	for (const [type, attributes] of Object.entries(draft?.changes ?? {})) {
		for (const [attribute, components] of Object.entries(attributes)) {
			for (const [component, cells] of Object.entries(components)) {
				if (Object.keys(cells).length > 0) {
					found.set(JSON.stringify([type, attribute, component]), {
						type,
						attribute,
						component,
						cells,
					});
				}
			}
		}
	}
	for (const [type, attributes] of Object.entries(draft?.values ?? {})) {
		for (const [attribute, components] of Object.entries(attributes)) {
			for (const [component, values] of Object.entries(components)) {
				const id = JSON.stringify([type, attribute, component]);
				found.set(id, {
					...(found.get(id) ?? { type, attribute, component, cells: {} }),
					values,
				});
			}
		}
	}
	for (const [type, attributes] of Object.entries(draft?.removed ?? {})) {
		for (const [attribute, components] of Object.entries(attributes)) {
			for (const component of Object.keys(components)) {
				found.set(JSON.stringify([type, attribute, component]), {
					type,
					attribute,
					component,
					cells: {},
					removed: true,
				});
			}
		}
	}
	return [...found.values()];
}

export type SeriesAddress = Pick<
	ChangedSeries,
	"type" | "attribute" | "component"
>;

function without<T>(
	byType: Readonly<Record<string, Record<string, Record<string, T>>>>,
	address: SeriesAddress,
): Record<string, Record<string, Record<string, T>>> {
	if (seriesAt(byType, address) === undefined) return byType;
	return byComponent(
		[...addressed(byType)].filter(
			([{ type, attribute, component }]) =>
				type !== address.type ||
				attribute !== address.attribute ||
				component !== address.component,
		),
	);
}

/**
 * The draft with the series at `address` removed: its cells and values go, and, where
 * the draft's base holds the series (`heldAtBase`), a marker takes their place. A series
 * the base does not hold needs none: a marker would be saved as `null`, which unsets
 * the attribute's static value.
 */
export function removeSeries(
	draft: SeriesDraft,
	address: SeriesAddress,
	heldAtBase: boolean,
): SeriesDraft {
	if (seriesAt(draft.removed, address) !== undefined) return draft;
	const values = draft.values && without(draft.values, address);
	const changes = without(draft.changes, address);
	if (!heldAtBase && changes === draft.changes && values === draft.values)
		return draft;
	return {
		...draft,
		changes,
		...(values === undefined ? {} : { values }),
		...(heldAtBase
			? {
					removed: byComponent([
						...addressed(draft.removed ?? {}),
						[address, true as const],
					]),
				}
			: {}),
	};
}

/** As `removeSeries` at each address with its `heldAtBase`, rebuilding each map once. */
export function removeSeriesEach(
	draft: SeriesDraft,
	removals: readonly (readonly [SeriesAddress, boolean])[],
): SeriesDraft {
	const keyOf = ({ type, attribute, component }: SeriesAddress) =>
		JSON.stringify([type, attribute, component]);
	const wanted = new Map(
		removals
			.filter(([address]) => seriesAt(draft.removed, address) === undefined)
			.map((removal) => [keyOf(removal[0]), removal] as const),
	);
	const held = [...wanted.values()].filter(
		([address]) =>
			seriesAt(draft.changes, address) !== undefined ||
			(draft.values !== undefined &&
				seriesAt(draft.values, address) !== undefined),
	);
	const marked = [...wanted.values()].filter(([, atBase]) => atBase);
	if (held.length === 0 && marked.length === 0) return draft;
	const kept = <T>(
		byType: Readonly<Record<string, Record<string, Record<string, T>>>>,
	) =>
		byComponent(
			[...addressed(byType)].filter(([address]) => !wanted.has(keyOf(address))),
		);
	return {
		...draft,
		changes: kept(draft.changes),
		...(draft.values === undefined ? {} : { values: kept(draft.values) }),
		...(marked.length === 0
			? {}
			: {
					removed: byComponent([
						...addressed(draft.removed ?? {}),
						...marked.map(([address]) => [address, true as const] as const),
					]),
				}),
	};
}

/**
 * The draft without the removal marker at `address` once it holds a cell or a whole
 * series there: a write over a removal takes its place, as a marker left beside it
 * would be saved as `null` and lose the write.
 */
export function writtenOverRemoval(
	draft: SeriesDraft,
	address: SeriesAddress,
): SeriesDraft {
	const cells = seriesAt(draft.changes, address);
	if (
		seriesAt(draft.removed, address) === undefined ||
		(Object.keys(cells ?? {}).length === 0 &&
			seriesAt(draft.values, address) === undefined)
	)
		return draft;
	const removed = without(draft.removed ?? {}, address);
	const { removed: _, ...rest } = draft;
	return Object.keys(removed).length === 0 ? rest : { ...rest, removed };
}

/** Each leaf of a type → attribute → component map, with its address. */
export function* addressed<T>(
	byType: Readonly<Record<string, Record<string, Record<string, T>>>>,
): Generator<readonly [SeriesAddress, T]> {
	for (const [type, attributes] of Object.entries(byType)) {
		for (const [attribute, components] of Object.entries(attributes)) {
			for (const [component, value] of Object.entries(components)) {
				yield [{ type, attribute, component }, value];
			}
		}
	}
}

export function seriesAt<T>(
	byType:
		| Readonly<Record<string, Record<string, Record<string, T>>>>
		| undefined,
	{ type, attribute, component }: SeriesAddress,
): T | undefined {
	return own(own(own(byType, type), attribute), component);
}

// Built once, by `fromEntries`: a spread per item is quadratic, and an assignment to a
// component named `__proto__` sets the prototype instead.
export function byComponent<T>(
	items: Iterable<readonly [SeriesAddress, T]>,
): Record<string, Record<string, Record<string, T>>> {
	const types = new Map<string, Map<string, [string, T][]>>();
	for (const [{ type, attribute, component }, value] of items) {
		const attributes = types.get(type) ?? new Map<string, [string, T][]>();
		types.set(type, attributes);
		const components = attributes.get(attribute) ?? [];
		attributes.set(attribute, components);
		components.push([component, value]);
	}
	return Object.fromEntries(
		Array.from(types, ([type, attributes]) => [
			type,
			Object.fromEntries(
				Array.from(attributes, ([attribute, components]) => [
					attribute,
					Object.fromEntries(components),
				]),
			),
		]),
	);
}

const isRecord = (item: unknown): item is Record<string, unknown> =>
	typeof item === "object" && item !== null && !Array.isArray(item);

function nested(
	item: unknown,
	depth: number,
	leaf: (value: unknown) => boolean,
): boolean {
	return depth === 0
		? leaf(item)
		: isRecord(item) &&
				Object.values(item).every((inner) => nested(inner, depth - 1, leaf));
}

export const isSeriesChanges = (value: unknown): value is SeriesChanges =>
	nested(value, 4, (cell) => typeof cell === "string");

export const isSeriesRemovals = (value: unknown): value is SeriesRemovals =>
	nested(value, 3, (removed) => removed === true);

export const isAxisFingerprint = (value: unknown): value is AxisFingerprint =>
	isRecord(value) &&
	typeof value.count === "number" &&
	typeof value.first === "string" &&
	typeof value.last === "string" &&
	(value.digest === undefined || typeof value.digest === "string");

export const isBaseNames = (value: unknown): value is BaseNames =>
	nested(value, 2, (name) => typeof name === "string");

export const isSeriesValues = (value: unknown): value is SeriesValues =>
	nested(
		value,
		3,
		// A Float64Array read back from IndexedDB can come from another realm.
		(series) =>
			Object.prototype.toString.call(series) === "[object Float64Array]",
	);

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const INFINITY = /^\+?inf(inity)?$/i;
const NEGATIVE_INFINITY = /^-inf(inity)?$/i;

// A typed cell's value; undefined for text that is no number.
export function readValue(cell: string): ExtendedFloat | undefined {
	const text = cell.trim();
	if (NUMBER.test(text)) {
		const value = Number(text);
		return Number.isFinite(value) ? value : undefined;
	}
	if (/^nan$/i.test(text)) return "NaN";
	if (INFINITY.test(text)) return "Infinity";
	return NEGATIVE_INFINITY.test(text) ? "-Infinity" : undefined;
}

export const extendedFloat = (value: number): ExtendedFloat =>
	Number.isFinite(value)
		? value
		: Number.isNaN(value)
			? "NaN"
			: value > 0
				? "Infinity"
				: "-Infinity";

function isExtendedFloat(value: unknown): value is ExtendedFloat {
	return (
		typeof value === "number" ||
		value === "NaN" ||
		value === "Infinity" ||
		value === "-Infinity"
	);
}

// What a component's attribute holds at every timestep while it has no series.
export function fallbackOf(
	field: FieldDescription,
	value: unknown,
): ExtendedFloat | undefined {
	if (value !== undefined && value !== null) {
		return isExtendedFloat(value) ? value : undefined;
	}
	return isExtendedFloat(field.default) ? field.default : undefined;
}

// The series as it will be saved; undefined where a timestep has no value.
export function editedSeries(
	held: readonly ExtendedFloat[] | undefined,
	length: number,
	fallback: ExtendedFloat | undefined,
	cells: SeriesCells,
): (ExtendedFloat | undefined)[] {
	const values = Array.from(
		{ length },
		(_, index) => held?.[index] ?? fallback,
	);
	for (const [key, text] of Object.entries(cells)) {
		const index = Number(key);
		// A cell kept from a longer time axis has no timestep now.
		if (Number.isInteger(index) && index >= 0 && index < length) {
			values[index] = readValue(text);
		}
	}
	return values;
}
