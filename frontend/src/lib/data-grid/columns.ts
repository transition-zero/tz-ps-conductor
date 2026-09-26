import type { ColDef } from "ag-grid-community";
import type { CustomCellRendererProps } from "ag-grid-react";
import { cn } from "cn";
import type { GridEditionName } from "./edition";

type EditionSpecificKeys =
	| "rowGroup"
	| "rowGroupIndex"
	| "initialRowGroup"
	| "initialPivot"
	| "enableRowGroup"
	| "pivot"
	| "pivotIndex"
	| "enablePivot"
	| "aggFunc"
	| "enableValue"
	| "allowedAggFuncs"
	| "filter"
	| "filterParams"
	| "type"
	| "cellClass";

export type DataGridCellProps<TRow, TValue = unknown> = CustomCellRendererProps<
	TRow,
	TValue
>;

export type DataGridFilter = "text" | "number" | "date" | "set";

export type DataGridColumn<TRow> = Omit<ColDef<TRow>, EditionSpecificKeys> & {
	filter?: DataGridFilter | false;
	groupBy?: boolean;
	numeric?: boolean;
	cellClass?: string;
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
					cellClass: cn("ag-right-aligned-cell tabular-nums", cellClass),
				}
			: { cellClass }),
	};
}
