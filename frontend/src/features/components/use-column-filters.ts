import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { useCallback, useMemo, useRef } from "react";
import {
	type BesideFilterColumns,
	type ColumnFilter,
	type ColumnFilters,
	columnFilterOf,
	type FilterColumn,
	fieldFilterColumn,
	filterEntries,
	filterKeeps,
	filterSummary,
	fitsColumn,
	readColumnFilters,
	withTicks,
} from "@/features/components/column-filters";
import { withOutputValues } from "@/features/components/shown-cell";
import {
	type OutputValues,
	readOnlyNames,
	type TypeSeries,
	tickId,
} from "@/features/components/utils";
import type { DraftRow } from "@/features/drafts/draft";
import { sameSet } from "@/lib/same-set";

const NO_FILTERS: ColumnFilters = {};
const NAME: FilterColumn = {
	label: "name",
	cell: (row) => ({ kind: "value", value: row.body.name }),
	valueLabel: (name) => name,
};

export interface ColumnFiltersSource {
	// Empty until the type has loaded.
	fields: readonly FieldDescription[];
	rows: readonly DraftRow[];
	series: TypeSeries;
	outputs: OutputValues;
	// Each exists only while `fields` holds the field it is beside.
	beside: BesideFilterColumns | undefined;
}

/**
 * The column filters of the Components grid, which the URL's `filter` holds. A filter on
 * a column the type does not have, or that does not fit its column, is left out of
 * `filters` and counted in `unknown`.
 */
export function useColumnFilters({
	fields,
	rows: draftRows,
	series,
	outputs,
	beside,
}: ColumnFiltersSource) {
	const navigate = useNavigate();
	const router = useRouter();
	const raw: unknown = useSearch({
		strict: false,
		select: (search: Record<string, unknown>) => search.filter,
	});
	const held = useMemo(() => readColumnFilters(raw) ?? NO_FILTERS, [raw]);
	const columns = useMemo(
		() =>
			new Map<string, FilterColumn>([
				["name", NAME],
				...fields.map(
					(field) => [field.name, fieldFilterColumn(field, series)] as const,
				),
				...fields.flatMap(({ name }) => Object.entries(beside?.[name] ?? {})),
			]),
		[fields, series, beside],
	);
	const rows = useMemo(
		() => withOutputValues(draftRows, outputs),
		[draftRows, outputs],
	);
	const known = useCallback(
		(all: ColumnFilters): ColumnFilters =>
			Object.fromEntries(
				Object.entries(all).filter(([colId, filter]) => {
					const column = columns.get(colId);
					return column !== undefined && fitsColumn(column, filter);
				}),
			),
		[columns],
	);
	const filters = useMemo(() => known(held), [known, held]);
	// By column id, the `tickId`s of the rows its filter hides.
	const hiddenBy = useMemo(
		() =>
			new Map(
				Object.entries(filters).map(([colId, filter]) => {
					const keeps = filterKeeps(filter);
					const column = columns.get(colId);
					const cell = column?.unread ? undefined : column?.cell;
					return [
						colId,
						new Set(
							rows.flatMap((row) =>
								cell === undefined || keeps(cell(row)) ? [] : [tickId(row)],
							),
						),
					] as const;
				}),
			),
		[filters, columns, rows],
	);
	// The same set while it holds the same rows: a new one has the grid filter again,
	// which ends a selected range.
	const lastHidden = useRef<ReadonlySet<string>>(new Set());
	const hidden = useMemo(() => {
		const now = new Set([...hiddenBy.values()].flatMap((keys) => [...keys]));
		if (!sameSet(now, lastHidden.current)) lastHidden.current = now;
		return lastHidden.current;
	}, [hiddenBy]);

	const chips = useMemo(
		() =>
			Object.entries(filters).flatMap(([key, filter]) => {
				const column = columns.get(key);
				return column === undefined
					? []
					: [
							{
								key,
								label: column.label,
								text: filterSummary(column, rows, filter),
							},
						];
			}),
		[filters, columns, rows],
	);

	const change = useCallback(
		(next: (filters: ColumnFilters) => ColumnFilters, replace = false) => {
			// Written back as text: the router would turn a typed `1e3` into `1000`.
			const only = readOnlyNames(router.history.location.search);
			return navigate({
				to: ".",
				search: ({ filter, ...rest }: Record<string, unknown>) => {
					const kept = readColumnFilters(next(readColumnFilters(filter) ?? {}));
					return {
						...rest,
						...(only.length > 0 && {
							only: only.length === 1 ? only[0] : only,
						}),
						...(kept !== undefined && { filter: kept }),
					};
				},
				replace,
				resetScroll: false,
				ignoreBlocker: true,
			});
		},
		[navigate, router],
	);
	const without = useCallback(
		(colId: string) => change(({ [colId]: _, ...rest }) => rest),
		[change],
	);
	// The rows `counts` takes that no other column's filter hides and the draft keeps.
	const countedBeside = useCallback(
		(colId: string, counts: (row: DraftRow) => boolean) => {
			const others = [...hiddenBy].filter(([each]) => each !== colId);
			return (row: DraftRow) =>
				row.status !== "deleted" &&
				counts(row) &&
				others.every(([, keys]) => !keys.has(tickId(row)));
		},
		[hiddenBy],
	);
	const entriesOf = useCallback(
		(colId: string, counts: (row: DraftRow) => boolean) => {
			const column = columns.get(colId);
			if (column === undefined) return [];
			return filterEntries(
				column,
				columnFilterOf(filters, colId),
				rows,
				countedBeside(colId, counts),
			);
		},
		[columns, filters, rows, countedBeside],
	);
	const cellsOf = useCallback(
		(colId: string, counts: (row: DraftRow) => boolean) => {
			const column = columns.get(colId);
			return column === undefined
				? []
				: rows.filter(countedBeside(colId, counts)).map(column.cell);
		},
		[columns, rows, countedBeside],
	);
	const set = useCallback(
		(colId: string, filter: ColumnFilter | undefined, replace: boolean) =>
			change((all) => {
				const { [colId]: _, ...rest } = all;
				return filter === undefined ? rest : { ...all, [colId]: filter };
			}, replace),
		[change],
	);
	const tick = useCallback(
		(
			colId: string,
			ids: readonly string[],
			on: boolean,
			listed: readonly string[],
		) =>
			change((all) => {
				const { [colId]: _, ...rest } = all;
				const filter = withTicks(
					columnFilterOf(all, colId),
					ids,
					on,
					columns.get(colId)?.unread ? undefined : listed,
				);
				return filter === undefined ? rest : { ...all, [colId]: filter };
			}),
		[change, columns],
	);
	const only = useCallback(
		(colId: string, ids: readonly string[], listed: readonly string[]) =>
			change((all) => {
				const { [colId]: _, ...rest } = all;
				const filter = columns.get(colId)?.unread
					? withTicks({ keep: [] }, ids, true)
					: withTicks(
							withTicks(columnFilterOf(all, colId), listed, false, listed),
							ids,
							true,
							listed,
						);
				return filter === undefined ? rest : { ...all, [colId]: filter };
			}),
		[change, columns],
	);

	return {
		columns,
		filters,
		hidden,
		chips,
		unknown: Object.keys(held).length - Object.keys(filters).length,
		/** How many of the rows `counts` takes, and no other column's filter hides, hold each entry. */
		entriesOf,
		/** The cells of the rows `counts` takes and no other column's filter hides. */
		cellsOf,
		set,
		/** `listed` holds the ids the open checklist lists, every row's among them. */
		tick,
		only,
		remove: without,
		clear: () => change(() => NO_FILTERS),
		dropUnknown: () => change(known, true),
	};
}
