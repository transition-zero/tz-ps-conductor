import type { CellClassParams, ColDef, ColGroupDef } from "ag-grid-community";
import type { CustomCellRendererProps } from "ag-grid-react";
import type { ReactNode } from "react";
import type { GridEditionName } from "@/components/data-grid/edition";
import { ColumnHeader } from "@/components/data-grid/header";
import { cn } from "@/lib/utils";

// An allow-list, not an Omit: most ColDef keys need an enterprise module, and a new
// ag-grid release adds more. Add a key here only if a community module serves it.
type EditionNeutralKeys =
	| "colId"
	| "field"
	| "headerName"
	| "cellRenderer"
	| "valueGetter"
	| "valueFormatter"
	| "equals"
	| "getQuickFilterText"
	| "comparator"
	| "sort"
	| "sortable"
	| "sortingOrder"
	| "pinned"
	| "hide"
	| "flex"
	| "width"
	| "initialWidth"
	| "minWidth"
	| "wrapText"
	| "autoHeight"
	| "wrapHeaderText"
	| "autoHeaderHeight"
	| "resizable"
	| "suppressMovable"
	| "suppressNavigable";

export type DataGridCellProps<TRow, TValue = unknown> = CustomCellRendererProps<
	TRow,
	TValue
>;

type DataGridFilter = "text" | "number" | "date" | "set";

export type DataGridColumn<TRow> = Pick<ColDef<TRow>, EditionNeutralKeys> & {
	filter?: DataGridFilter | false;
	groupBy?: boolean;
	numeric?: boolean;
	cellClass?: string | ((row: TRow | undefined) => string | undefined);
	// Shown after the name in the header, in smaller, fainter type.
	headerUnit?: string;
	// The header's tooltip.
	headerHint?: string;
	// Shown beside the name in the header.
	headerEnd?: ReactNode;
	// The column's CSV cell, in place of its value. Text is guarded against formulas.
	exportValue?: (row: TRow) => string | number | boolean | null;
};

// A band of the CSS colour `band` along the foot of the group's header; `muted` draws
// its label in the muted colour.
export interface DataGridColumnGroup<TRow> {
	groupId: string;
	headerName: string;
	band?: string;
	muted?: boolean;
	children: DataGridColumn<TRow>[];
}

export type DataGridColumnOrGroup<TRow> =
	| DataGridColumn<TRow>
	| DataGridColumnGroup<TRow>;

export const isColumnGroup = <TRow>(
	column: DataGridColumnOrGroup<TRow>,
): column is DataGridColumnGroup<TRow> => "children" in column;

export const columnId = <TRow>(column: DataGridColumn<TRow>) =>
	column.colId ?? String(column.field);

// Gives a column with neither `colId` nor `field` an id of its own, so the grid and
// the wrapper's lookups by id name it alike; the grid would otherwise number it.
export function withColumnIds<TRow>(
	columns: readonly DataGridColumnOrGroup<TRow>[],
): DataGridColumnOrGroup<TRow>[] {
	const taken = new Set(
		leafColumns(columns)
			.filter(
				(column) => column.colId !== undefined || column.field !== undefined,
			)
			.map(columnId),
	);
	let unnamed = 0;
	const freeId = () => {
		while (taken.has(`column-${unnamed}`)) unnamed++;
		return `column-${unnamed++}`;
	};
	const named = (column: DataGridColumn<TRow>): DataGridColumn<TRow> =>
		column.colId !== undefined || column.field !== undefined
			? column
			: { ...column, colId: freeId() };
	return columns.map((column) =>
		isColumnGroup(column)
			? { ...column, children: column.children.map(named) }
			: named(column),
	);
}

export function leafColumns<TRow>(
	columns: readonly DataGridColumnOrGroup<TRow>[],
): DataGridColumn<TRow>[] {
	return columns.flatMap((column) =>
		isColumnGroup(column) ? column.children : [column],
	);
}

export function toColDefs<TRow>(
	columns: readonly DataGridColumnOrGroup<TRow>[],
	edition: GridEditionName,
	each: (def: ColDef<TRow>) => ColDef<TRow> = (def) => def,
): (ColDef<TRow> | ColGroupDef<TRow>)[] {
	return columns.map((column) =>
		isColumnGroup(column)
			? {
					// A group shares its ids with the columns, so a column may take the same name.
					groupId: `group:${column.groupId}`,
					headerName: column.headerName,
					...(column.muted ? { headerClass: "ag-header-group-muted" } : {}),
					...(column.band === undefined
						? {}
						: { headerStyle: { boxShadow: `inset 0 -3px 0 ${column.band}` } }),
					children: column.children.map((child) =>
						each(toColDef(child, edition)),
					),
				}
			: each(toColDef(column, edition)),
	);
}

const FILTERS: Record<DataGridFilter, Record<GridEditionName, string>> = {
	text: { community: "agTextColumnFilter", enterprise: "agTextColumnFilter" },
	number: {
		community: "agNumberColumnFilter",
		enterprise: "agNumberColumnFilter",
	},
	date: { community: "agDateColumnFilter", enterprise: "agDateColumnFilter" },
	set: { community: "agTextColumnFilter", enterprise: "agSetColumnFilter" },
};

export function toColDef<TRow>(
	{
		filter,
		groupBy,
		numeric,
		cellClass,
		headerUnit,
		headerHint,
		headerEnd,
		exportValue: _exportValue,
		...column
	}: DataGridColumn<TRow>,
	edition: GridEditionName,
): ColDef<TRow> {
	const rowClass =
		typeof cellClass === "function"
			? ({ data }: CellClassParams<TRow>) => cellClass(data)
			: () => cellClass;
	return {
		...column,
		...(filter === undefined
			? {}
			: { filter: filter === false ? false : FILTERS[filter][edition] }),
		...(groupBy && edition === "enterprise" ? { rowGroup: true } : {}),
		...(headerUnit === undefined &&
		headerHint === undefined &&
		headerEnd === undefined
			? {}
			: {
					headerComponentParams: {
						innerHeaderComponent: ColumnHeader,
						innerHeaderComponentParams: {
							unit: headerUnit,
							hint: headerHint,
							end: headerEnd,
						},
					},
				}),
		...(numeric
			? {
					type: "rightAligned",
					// A column's cellClass replaces its type's rather than merging with it.
					cellClass: (params: CellClassParams<TRow>) =>
						cn("ag-right-aligned-cell tabular-nums", rowClass(params)),
				}
			: cellClass === undefined
				? {}
				: { cellClass: rowClass }),
	};
}
