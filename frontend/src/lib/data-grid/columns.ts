import type { CellClassParams, ColDef } from "ag-grid-community";
import type { CustomCellRendererProps } from "ag-grid-react";
import { cn } from "cn";
import type { ComponentType, ReactNode } from "react";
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
	headerSubtitle?: string;
	headerHint?: string;
	// Shown at the far end of the header, and does not sort the column when clicked.
	headerEnd?: ReactNode;
	editable?: boolean | ((row: TRow) => boolean);
	editor?: ComponentType<DataGridEditorProps<TRow>>;
	// Answers whether it took the key; if not, the grid handles Space as usual.
	onSpace?: (row: TRow) => boolean;
	// False leaves the column out of every CSV export, shown or not.
	exported?: boolean;
	// The column's CSV header; its headerName otherwise.
	exportHeader?: string;
	// The column's CSV cell, in place of its valueFormatter's or valueGetter's.
	exportValue?: (row: TRow) => string | number | boolean | null;
};

export const columnId = <TRow>(column: DataGridColumn<TRow>) =>
	column.colId ?? String(column.field);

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
		headerHint,
		headerEnd,
		editable,
		editor,
		onSpace,
		exported: _exported,
		exportHeader: _exportHeader,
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
						// A control inside the cell, such as a focused checkbox, takes its own Space.
						const onCell =
							event.target instanceof HTMLElement &&
							event.target.classList.contains("ag-cell");
						if (
							onSpace === undefined ||
							event.key !== " " ||
							event.type !== "keydown" ||
							data === undefined ||
							!onCell ||
							!onSpace(data)
						) {
							return false;
						}
						event.preventDefault();
						return true;
					},
				}),
		...(filter === undefined
			? {}
			: { filter: filter === false ? false : FILTERS[filter][edition] }),
		...(groupBy && edition === "enterprise" ? { rowGroup: true } : {}),
		...(headerSubtitle === undefined &&
		headerHint === undefined &&
		headerEnd === undefined
			? {}
			: {
					headerComponentParams: {
						innerHeaderComponent: SubtitledHeader,
						innerHeaderComponentParams: {
							subtitle: headerSubtitle,
							hint: headerHint,
							end: headerEnd,
							wrap: column.wrapHeaderText === true,
						},
					},
				}),
		...(headerEnd === undefined
			? {}
			: {
					// The grid's own Tab and Enter would skip the control and sort the column.
					suppressHeaderKeyboardEvent: ({ event }) => {
						const target = event.target;
						if (!(target instanceof Element)) {
							return false;
						}
						const control = target.closest("a, button");
						const headerCell = target.closest<HTMLElement>(".ag-header-cell");
						const controls = [
							...(headerCell?.querySelectorAll("a, button") ?? []),
						];
						if (controls.length === 0) {
							return false;
						}
						if (event.key === "Enter") {
							return control !== null;
						}
						if (event.key !== "Tab") {
							return false;
						}
						if (control === null) {
							return !event.shiftKey;
						}
						const at = controls.indexOf(control) + (event.shiftKey ? -1 : 1);
						if (at === controls.length) {
							return false;
						}
						// The browser's own Shift+Tab from the first control would leave the grid.
						if (at < 0) {
							headerCell?.focus();
							event.preventDefault();
						}
						return true;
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
