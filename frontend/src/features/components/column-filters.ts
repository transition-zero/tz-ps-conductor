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
 * What a column's filter hides (`not`, `notKind`), so a value a later edit adds shows, or
 * else what it keeps (`keep`, `keepKind`), so a value a later edit adds is hidden. The URL
 * holds whichever lists fewer, as `filterOf` picks; never both. A number column's filter
 * also holds the numbers it keeps.
 */
export interface ColumnFilter extends NumberFilter {
	not?: string[];
	notKind?: CellKind[];
	keep?: string[];
	keepKind?: CellKind[];
}

/** By column id, as the URL's `filter` holds them. */
export type ColumnFilters = Record<string, ColumnFilter>;

// Own properties only, as a column may be named `constructor`.
export const columnFilterOf = (filters: ColumnFilters, colId: string) =>
	Object.hasOwn(filters, colId) ? filters[colId] : undefined;

export interface FilterColumn {
	label: string;
	cell: (row: DraftRow) => FilterCell;
	valueLabel: (value: string) => string;
	field?: FieldDescription;
	// Set on a number column; `kinds` where it also filters by the kind of cell.
	numbers?: { unit: string | null; kinds: boolean };
	// While its cells have nothing to read: before a solve, while the results load or when
	// they cannot be read. Its filter then hides nothing, and keeps its chip.
	unread?: boolean;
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

const keepsList = ({ keep, keepKind }: ColumnFilter) =>
	keep !== undefined || keepKind !== undefined;

const isColumnFilter = (held: unknown): held is ColumnFilter => {
	if (typeof held !== "object" || held === null || Array.isArray(held))
		return false;
	const { not, notKind, keep, keepKind } = held as Record<string, unknown>;
	if (
		!listOf(not) ||
		!listOf(notKind, CELL_KINDS) ||
		!listOf(keep) ||
		!listOf(keepKind, CELL_KINDS)
	)
		return false;
	if (!isNumberFilter(held as Record<string, unknown>)) return false;
	if (keepsList({ keep, keepKind }))
		return not === undefined && notKind === undefined;
	return (
		(not?.length ?? 0) + (notKind?.length ?? 0) > 0 ||
		filtersNumbers(held as NumberFilter)
	);
};

/**
 * Drops a malformed column, one that lists both what it hides and what it keeps, and one
 * that hides nothing; undefined when none is left.
 */
export function readColumnFilters(value: unknown): ColumnFilters | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return undefined;
	const kept = Object.entries(value).filter(
		(entry): entry is [string, ColumnFilter] => isColumnFilter(entry[1]),
	);
	return kept.length === 0 ? undefined : Object.fromEntries(kept);
}

/** Whether the column can apply the filter, as a range says nothing of text. */
export const fitsColumn = (
	{ numbers }: FilterColumn,
	filter: ColumnFilter,
): boolean =>
	numbers === undefined
		? !filtersNumbers(filter) &&
			filter.notKind?.includes("set") !== true &&
			filter.keepKind?.includes("set") !== true
		: !filter.not?.length &&
			(numbers.kinds ? !filter.keep?.length : filter.keep === undefined) &&
			(numbers.kinds ||
				(!filter.notKind?.length && filter.keepKind === undefined));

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

// What the lists alone leave, as a checklist ticks it.
function listKeeps(filter: ColumnFilter) {
	const kept = keepsList(filter);
	const values = new Set(kept ? filter.keep : filter.not);
	const kinds = new Set(kept ? filter.keepKind : filter.notKind);
	return (cell: FilterCell) =>
		(cell.kind === "value" ? values.has(cell.value) : kinds.has(cell.kind)) ===
		kept;
}

/** Whether a cell shows under its column's filter. */
export function filterKeeps(filter: ColumnFilter) {
	const listed = listKeeps(filter);
	return (cell: FilterCell) =>
		listed(cell) &&
		(cell.kind === "value" ||
			numberPasses(filter, cell.number, cell.kind === "empty"));
}

// One string for each entry of a checklist, so a value "empty" is not the kind.
const entryId = (cell: FilterCell) =>
	cell.kind === "value" ? `value:${cell.value}` : `kind:${cell.kind}`;

const cellOf = (id: string): FilterCell =>
	id.startsWith("value:")
		? { kind: "value", value: id.slice("value:".length) }
		: { kind: id.slice("kind:".length) as CellKind };

const listedIds = (filter: ColumnFilter) => {
	const kept = keepsList(filter);
	return [
		...((kept ? filter.keep : filter.not) ?? []).map((value) =>
			entryId({ kind: "value", value }),
		),
		...((kept ? filter.keepKind : filter.notKind) ?? []).map((kind) =>
			entryId({ kind }),
		),
	];
};

const listing = (
	listed: readonly FilterCell[],
	kept: boolean,
): ColumnFilter => {
	const values = listed.flatMap((cell) =>
		cell.kind === "value" ? [cell.value] : [],
	);
	const kinds = listed.flatMap((cell) =>
		cell.kind === "value" ? [] : [cell.kind],
	);
	if (!kept)
		return {
			...(values.length > 0 && { not: values }),
			...(kinds.length > 0 && { notKind: kinds }),
		};
	return {
		...((values.length > 0 || kinds.length === 0) && { keep: values }),
		...(kinds.length > 0 && { keepKind: kinds }),
	};
};

/**
 * The filter that hides `hidden` of a column's `cells`, as whichever lists fewer: what it
 * hides or, when shorter, what it keeps. Empty when it hides nothing.
 */
export function filterOf(
	cells: readonly FilterCell[],
	hidden: readonly FilterCell[],
): ColumnFilter {
	const hiddenIds = new Set(hidden.map(entryId));
	const kept = [
		...new Set(cells.map(entryId).filter((id) => !hiddenIds.has(id))),
	].map(cellOf);
	const hides = hiddenIds.size <= kept.length;
	return listing(hides ? [...hiddenIds].map(cellOf) : kept, !hides);
}

/**
 * The filter once the entries `ids` are ticked or unticked; undefined hides nothing.
 * `listed`, the entries of every row of the column, are weighed with the filter's own by
 * `filterOf`. Without them, as while the column is unread and each row reads Empty, the
 * filter's own list is edited in place.
 */
export function withTicks(
	filter: ColumnFilter | undefined,
	ids: readonly string[],
	on: boolean,
	listed?: readonly string[],
): ColumnFilter | undefined {
	const kept = filter !== undefined && keepsList(filter);
	if (listed === undefined) {
		const own = new Set(listedIds(filter ?? {}));
		for (const id of ids) {
			if (on === kept) own.add(id);
			else own.delete(id);
		}
		return !kept && own.size === 0
			? undefined
			: listing([...own].map(cellOf), kept);
	}
	const all = [...new Set([...listed, ...listedIds(filter ?? {}), ...ids])].map(
		cellOf,
	);
	const keeps = filter === undefined ? () => true : listKeeps(filter);
	const hidden = new Map(
		all.flatMap((cell) =>
			keeps(cell) ? [] : ([[entryId(cell), cell]] as const),
		),
	);
	for (const id of ids) {
		if (on) hidden.delete(id);
		else hidden.set(id, cellOf(id));
	}
	return hidden.size === 0 ? undefined : filterOf(all, [...hidden.values()]);
}

export interface FilterEntry {
	id: string;
	cell: FilterCell;
	label: string;
	count: number;
}

/**
 * A column's entries, in no order: every one a row holds or its filter lists, each with how
 * many of the rows `counts` takes hold it.
 */
export function filterEntries(
	column: FilterColumn,
	filter: ColumnFilter | undefined,
	rows: readonly DraftRow[],
	counts: (row: DraftRow) => boolean,
): FilterEntry[] {
	const found = new Map<string, number>(
		listedIds(filter ?? {}).map((id) => [id, 0]),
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

const byLabel = new Intl.Collator(undefined, { numeric: true });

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
		(a, b) => rank(a) - rank(b) || byLabel.compare(a.label, b.label),
	);
}

/** Whether the filter leaves the entry ticked. */
export function ticksOf(filter: ColumnFilter | undefined) {
	if (filter === undefined) return () => true;
	const keeps = listKeeps(filter);
	return (id: string) => keeps(cellOf(id));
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
		...(keepsList(filter) || listedIds(filter).length > 0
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

// The values kept or, when those are many, left out, or else how many of either.
function entriesSummary(
	column: FilterColumn,
	entries: readonly FilterEntry[],
	filter: ColumnFilter,
): string {
	const keeps = listKeeps(filter);
	const kept = entries.filter(({ cell }) => keeps(cell));
	const hidden = entries.filter(({ cell }) => !keeps(cell));
	const named = (each: readonly FilterEntry[]) =>
		inReadingOrder(column, each)
			.map(({ label }) => label)
			.join(", ");
	if (kept.length === 0 && keepsList(filter)) return t`every value hidden`;
	if (kept.length > 0 && kept.length <= NAMED) return named(kept);
	if (hidden.length === 0)
		return plural(kept.length, {
			one: "# value kept",
			other: "# values kept",
		});
	if (hidden.length <= NAMED) {
		const values = named(hidden);
		return t`not ${values}`;
	}
	return plural(hidden.length, {
		one: "# value hidden",
		other: "# values hidden",
	});
}
