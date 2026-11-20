import type { CellClassParams, ColDef } from "ag-grid-community";
import type { CustomCellRendererProps } from "ag-grid-react";
import type { GridEditionName } from "@/components/data-grid/edition";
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
};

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
	{ filter, groupBy, numeric, cellClass, ...column }: DataGridColumn<TRow>,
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
