import { plural, t } from "@lingui/core/macro";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import {
	filtersNumbers,
	isNumberFilter,
	type NumberFilter,
	numberPasses,
	numberSummary,
} from "@/features/components/number-filters";
import {
	heldCell,
	isMissing,
	isNumeric,
	seriesShownOn,
} from "@/features/components/shown-cell";
import { isTrueFalse, type TypeSeries } from "@/features/components/utils";
import type { DraftRow } from "@/features/drafts/draft";
import { unboundedAsNumber } from "@/lib/format-number";

// In the order the checklist lists them, after the values. Only a number column tells a
// cell set apart from a default by "set".
export const CELL_KINDS = [
	"set",
	"default",
	"curve",
	"series",
	"empty",
] as const;

// In the order a number column's popover lists them.
export const NUMBER_KINDS: readonly CellKind[] = [
	"series",
	"set",
	"default",
	"curve",
	"empty",
];

export type CellKind = (typeof CELL_KINDS)[number];

/** A cell as a filter reads it: a value, which no language changes, or a kind of cell. */
export type FilterCell =
	| { kind: "value"; value: string }
	// `number` is what a number column's cell holds, which may be infinite.
	| { kind: CellKind; number?: number };

/**
 * What a column's filter hides, so a value a later edit adds shows, and for a number
 * column the numbers it keeps.
 */
export interface ColumnFilter extends NumberFilter {
	not?: string[];
	notKind?: CellKind[];
}

/** By column id, as the URL's `filter` holds them. */
export type ColumnFilters = Record<string, ColumnFilter>;

// Own properties only, as a column may be named `constructor`.
export const filterOf = (filters: ColumnFilters, colId: string) =>
	Object.hasOwn(filters, colId) ? filters[colId] : undefined;

export interface FilterColumn {
	label: string;
	cell: (row: DraftRow) => FilterCell;
	valueLabel: (value: string) => string;
	field?: FieldDescription;
	// Set on a number column; `kinds` where it also filters by the kind of cell.
	numbers?: { unit: string | null; kinds: boolean };
	// While its cells are still being read, when its filter hides nothing.
	pending?: boolean;
}

/** The columns drawn beside a field, by the field's name, then column id. */
export type BesideFilterColumns = Readonly<
	Record<string, Readonly<Record<string, FilterColumn>>>
>;

const listOf = <T extends string>(
	value: unknown,
	allowed?: readonly T[],
): value is T[] | undefined =>
	value === undefined ||
	(Array.isArray(value) &&
		value.every(
			(each) =>
				typeof each === "string" &&
				(allowed === undefined || allowed.includes(each as T)),
		));

/** Drops a malformed column, and one that hides nothing; undefined when none is left. */
export function readColumnFilters(value: unknown): ColumnFilters | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return undefined;
	const kept = Object.entries(value).filter(
		(entry): entry is [string, ColumnFilter] => {
			const held: unknown = entry[1];
			if (typeof held !== "object" || held === null) return false;
			const { not, notKind } = held as Record<string, unknown>;
			return (
				listOf(not) &&
				listOf(notKind, CELL_KINDS) &&
				isNumberFilter(held as Record<string, unknown>) &&
				((not?.length ?? 0) + (notKind?.length ?? 0) > 0 ||
					filtersNumbers(held as NumberFilter))
			);
		},
	);
	return kept.length === 0 ? undefined : Object.fromEntries(kept);
}

/** Whether the column can apply the filter, as a range says nothing of text. */
export const fitsColumn = (
	{ numbers }: FilterColumn,
	filter: ColumnFilter,
): boolean =>
	numbers === undefined
		? !filtersNumbers(filter) && filter.notKind?.includes("set") !== true
		: !filter.not?.length && (numbers.kinds || !filter.notKind?.length);

export const fieldFilterColumn = (
	field: FieldDescription,
	series: TypeSeries,
): FilterColumn => ({
	label: field.name,
	field,
	...(isNumeric(field) && {
		numbers: {
			unit: field.unit,
			kinds: field.series_support !== "none" || field.curve !== null,
		},
	}),
	cell: (row) => {
		if (isMissing(field, row, series)) return { kind: "empty" };
		const held = heldCell(
			field,
			row.body,
			row.key,
			seriesShownOn(series, field, row),
		);
		if (held.kind === "series") return { kind: "series" };
		if (held.kind === "none") return { kind: "empty" };
		if (typeof held.value === "object") return { kind: "curve" };
		if (isNumeric(field)) {
			const number = unboundedAsNumber(held.value);
			return {
				kind: held.kind === "value" ? "set" : "default",
				...(typeof number === "number" && { number }),
			};
		}
		// A default True or False is listed apart from one a row sets.
		if (held.kind === "default" && isTrueFalse(field))
			return { kind: "default" };
		return { kind: "value", value: String(held.value) };
	},
	valueLabel: (value) =>
		!isTrueFalse(field)
			? value
			: value === "true"
				? t`True`
				: value === "false"
					? t`False`
					: value,
});

export const kindLabel = (kind: CellKind) =>
	({
		set: t`Set`,
		default: t`Default`,
		curve: t`Curve`,
		series: t`Series`,
		empty: t`Empty`,
	})[kind];

/** Tells a kind apart from a value that reads the same, where its italics are not seen. */
export const kindName = (kind: CellKind, count: number) =>
	({
		set: plural(count, { one: "Set: # cell", other: "Set: # cells" }),
		default: plural(count, {
			one: "Default: # cell",
			other: "Default: # cells",
		}),
		curve: plural(count, { one: "Curve: # cell", other: "Curve: # cells" }),
		series: plural(count, { one: "Series: # cell", other: "Series: # cells" }),
		empty: plural(count, { one: "Empty: # cell", other: "Empty: # cells" }),
	})[kind];

/** Whether a cell shows under its column's filter. */
export function filterKeeps({ not, notKind, ...numbers }: ColumnFilter) {
	const values = new Set(not);
	return (cell: FilterCell) =>
		cell.kind === "value"
			? !values.has(cell.value)
			: notKind?.includes(cell.kind) !== true &&
				numberPasses(numbers, cell.number, cell.kind === "empty");
}

// One string for each entry of a checklist, so a value "empty" is not the kind.
const entryId = (cell: FilterCell) =>
	cell.kind === "value" ? `value:${cell.value}` : `kind:${cell.kind}`;

const cellOf = (id: string): FilterCell =>
	id.startsWith("value:")
		? { kind: "value", value: id.slice("value:".length) }
		: { kind: id.slice("kind:".length) as CellKind };

const hiddenIds = ({ not = [], notKind = [] }: ColumnFilter) => [
	...not.map((value) => entryId({ kind: "value", value })),
	...notKind.map((kind) => entryId({ kind })),
];

/** The filter once the entries `ids` are ticked or unticked; undefined hides nothing. */
export function withTicks(
	filter: ColumnFilter | undefined,
	ids: readonly string[],
	on: boolean,
): ColumnFilter | undefined {
	const hidden = new Set(hiddenIds(filter ?? {}));
	for (const id of ids) {
		if (on) hidden.delete(id);
		else hidden.add(id);
	}
	if (hidden.size === 0) return undefined;
	const cells = [...hidden].map(cellOf);
	const not = cells.flatMap((each) =>
		each.kind === "value" ? [each.value] : [],
	);
	const notKind = cells.flatMap((each) =>
		each.kind === "value" ? [] : [each.kind],
	);
	return {
		...(not.length > 0 && { not }),
		...(notKind.length > 0 && { notKind }),
	};
}

export interface FilterEntry {
	id: string;
	cell: FilterCell;
	label: string;
	count: number;
}

/**
 * A column's entries, in no order: every one a row holds or its filter hides, each with how many of
 * the rows `counts` takes hold it.
 */
export function filterEntries(
	column: FilterColumn,
	filter: ColumnFilter | undefined,
	rows: readonly DraftRow[],
	counts: (row: DraftRow) => boolean,
): FilterEntry[] {
	const found = new Map<string, number>(
		hiddenIds(filter ?? {}).map((id) => [id, 0]),
	);
	for (const row of rows) {
		const id = entryId(column.cell(row));
		found.set(id, (found.get(id) ?? 0) + (counts(row) ? 1 : 0));
	}
	return [...found].map(([id, count]): FilterEntry => {
		const cell = cellOf(id);
		return {
			id,
			cell,
			count,
			label:
				cell.kind === "value"
					? column.valueLabel(cell.value)
					: kindLabel(cell.kind),
		};
	});
}

/** Sorts in the order a person reads them: True, the other values, then the kinds. */
export function inReadingOrder(
	{ field, numbers }: FilterColumn,
	entries: readonly FilterEntry[],
): FilterEntry[] {
	const kinds = numbers === undefined ? CELL_KINDS : NUMBER_KINDS;
	const trueFirst = field !== undefined && isTrueFalse(field);
	const rank = ({ cell }: FilterEntry) =>
		cell.kind !== "value"
			? 2 + kinds.indexOf(cell.kind)
			: trueFirst && cell.value === "true"
				? 0
				: 1;
	return [...entries].sort(
		(a, b) =>
			rank(a) - rank(b) ||
			a.label.localeCompare(b.label, undefined, { numeric: true }),
	);
}

/** Whether the filter leaves the entry ticked. */
export function ticksOf(filter: ColumnFilter | undefined) {
	const hidden = new Set(hiddenIds(filter ?? {}));
	return (id: string) => !hidden.has(id);
}

// A chip names at most this many values before it counts them.
const NAMED = 2;

/** What a chip says of its filter, such as "coal, wind", "50–600 MW" or both parts. */
export const filterSummary = (
	column: FilterColumn,
	rows: readonly DraftRow[],
	filter: ColumnFilter,
): string =>
	[
		...(hiddenIds(filter).length > 0
			? [
					entriesSummary(
						column,
						filterEntries(column, filter, rows, () => false),
						filter,
					),
				]
			: []),
		...(filtersNumbers(filter)
			? [numberSummary(filter, column.numbers?.unit ?? null)]
			: []),
	].join(" · ");

// The values kept or, when those are many, left out.
function entriesSummary(
	column: FilterColumn,
	entries: readonly FilterEntry[],
	filter: ColumnFilter,
): string {
	const ticked = ticksOf(filter);
	const kept = entries.filter(({ id }) => ticked(id));
	const hidden = entries.filter(({ id }) => !ticked(id));
	const named = (each: readonly FilterEntry[]) =>
		inReadingOrder(column, each)
			.map(({ label }) => label)
			.join(", ");
	if (kept.length > 0 && kept.length <= NAMED) return named(kept);
	if (hidden.length <= NAMED) {
		const values = named(hidden);
		return t`not ${values}`;
	}
	return plural(hidden.length, {
		one: "# value hidden",
		other: "# values hidden",
	});
}
