import type { ColDef } from "ag-grid-community";
import type { CustomCellRendererProps } from "ag-grid-react";
import { cn } from "cn";
import type { GridEditionName } from "./edition";
import { SubtitledHeader } from "./header";

// An allow-list, not an Omit: most ColDef keys need an enterprise module, and a new
// ag-grid release adds more. Add a key here only if a community module serves it.
type EditionNeutralKeys =
	| "colId"
	| "field"
	| "headerName"
	| "cellRenderer"
	| "valueGetter"
	| "valueFormatter"
	| "getQuickFilterText"
	| "sort"
	| "sortable"
	| "pinned"
	| "hide"
	| "flex"
	| "width"
	| "minWidth"
	| "wrapText"
	| "autoHeight"
	| "wrapHeaderText"
	| "autoHeaderHeight";

export type DataGridCellProps<TRow, TValue = unknown> = CustomCellRendererProps<
	TRow,
	TValue
>;

export type DataGridFilter = "text" | "number" | "date" | "set";

export type DataGridColumn<TRow> = Pick<ColDef<TRow>, EditionNeutralKeys> & {
	filter?: DataGridFilter | false;
	groupBy?: boolean;
	numeric?: boolean;
	cellClass?: string;
	headerSubtitle?: string;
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
	{
		filter,
		groupBy,
		numeric,
		cellClass,
		headerSubtitle,
		...column
	}: DataGridColumn<TRow>,
	edition: GridEditionName,
): ColDef<TRow> {
	return {
		...column,
		...(filter === undefined
			? {}
			: { filter: filter === false ? false : FILTERS[filter][edition] }),
		...(groupBy && edition === "enterprise" ? { rowGroup: true } : {}),
		...(headerSubtitle === undefined
			? {}
			: {
					headerComponentParams: {
						innerHeaderComponent: SubtitledHeader,
						innerHeaderComponentParams: { subtitle: headerSubtitle },
					},
				}),
		...(numeric
			? {
					type: "rightAligned",
					// A column's cellClass replaces its type's rather than merging with it.
					cellClass: cn("ag-right-aligned-cell tabular-nums", cellClass),
				}
			: { cellClass }),
	};
}
