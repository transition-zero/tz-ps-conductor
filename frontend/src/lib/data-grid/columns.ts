import type { CellClassParams, ColDef } from "ag-grid-community";
import type { CustomCellRendererProps } from "ag-grid-react";
import { cn } from "cn";
import type { ComponentType } from "react";
import type { GridEditionName } from "./edition";
import { type DataGridEditorProps, PopupEditor } from "./editor";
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
	| "equals"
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

type DataGridFilter = "text" | "number" | "date" | "set";

export type DataGridColumn<TRow> = Pick<ColDef<TRow>, EditionNeutralKeys> & {
	filter?: DataGridFilter | false;
	groupBy?: boolean;
	numeric?: boolean;
	cellClass?: string | ((row: TRow | undefined) => string | undefined);
	headerSubtitle?: string;
	editable?: boolean | ((row: TRow) => boolean);
	editor?: ComponentType<DataGridEditorProps<TRow>>;
	// Space on the focused cell, with no editor open.
	onSpace?: (row: TRow) => void;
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
		editable,
		editor,
		onSpace,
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
		...(editable === undefined
			? {}
			: {
					editable:
						typeof editable === "function"
							? ({ data }) => data !== undefined && editable(data)
							: editable,
				}),
		...(editor === undefined
			? {}
			: {
					cellEditor: PopupEditor,
					cellEditorParams: { editor },
					cellEditorPopup: true,
				}),
		...(editor === undefined && onSpace === undefined
			? {}
			: {
					suppressKeyboardEvent: ({ editing, event, data }) => {
						// The editor commits on Enter itself; the grid would only close it.
						if (editing) {
							return editor !== undefined && event.key === "Enter";
						}
						if (
							onSpace === undefined ||
							event.key !== " " ||
							data === undefined
						) {
							return false;
						}
						if (event.type === "keydown") {
							event.preventDefault();
							onSpace(data);
						}
						return true;
					},
				}),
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
					cellClass: (params: CellClassParams<TRow>) =>
						cn("ag-right-aligned-cell tabular-nums", rowClass(params)),
				}
			: cellClass === undefined
				? {}
				: { cellClass: rowClass }),
	};
}
