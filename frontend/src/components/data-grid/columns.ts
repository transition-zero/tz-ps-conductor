import type { CellClassParams, ColDef, ColGroupDef } from "ag-grid-community";
import type { CustomCellRendererProps } from "ag-grid-react";
import type { ComponentType, ReactNode } from "react";
import { cellControl } from "@/components/data-grid/cell-control";
import { onCellItself } from "@/components/data-grid/cell-range";
import type { GridEditionName } from "@/components/data-grid/edition";
import {
	type DataGridEditorProps,
	focusEditedCell,
	PopupEditor,
} from "@/components/data-grid/editor";
import { ColumnHeader } from "@/components/data-grid/header";
import { cn } from "@/lib/utils";

// An allow-list, not an Omit: most ColDef keys need an enterprise module, and a new
// ag-grid release adds more. Add a key here only if a community module serves it.
type EditionNeutralKeys =
	| "colId"
	| "field"
	| "headerName"
	| "cellRenderer"
	| "cellRendererParams"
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
	| "initialFlex"
	| "width"
	| "initialWidth"
	| "minWidth"
	| "wrapText"
	| "autoHeight"
	| "wrapHeaderText"
	| "autoHeaderHeight"
	| "resizable"
	| "suppressMovable"
	| "lockPosition"
	| "lockPinned"
	| "suppressNavigable"
	| "filterValueGetter";

export type DataGridCellProps<TRow, TValue = unknown> = CustomCellRendererProps<
	TRow,
	TValue
>;

type DataGridFilter = "text" | "number" | "date" | "set";

export type DataGridColumn<TRow> = Pick<ColDef<TRow>, EditionNeutralKeys> & {
	filter?: DataGridFilter | false;
	// The only options the column's filter offers, one at a time; a range takes its ends.
	filterOptions?: readonly string[];
	groupBy?: boolean;
	numeric?: boolean;
	// Keeps a numeric column's name at the start, where its type puts it at the end.
	nameAtStart?: boolean;
	cellClass?: string | ((row: TRow | undefined) => string | undefined);
	// The header's tooltip.
	headerHint?: string;
	// Shown before the name in the header, as a key to a chart's line.
	headerStart?: ReactNode;
	// Shown after the name, before the column's filter.
	headerBadge?: ReactNode;
	// The page's own filter control, after any badge, for a column whose `filter` is off.
	// The sheet look hides it at rest unless it holds `data-filtered` or is open.
	headerFilter?: ReactNode;
	// Shown beside the name, after any badge and filter.
	headerEnd?: ReactNode;
	// The column's CSV cell, in place of its value. Text is guarded against formulas.
	exportValue?: (row: TRow) => string | number | boolean | null;
	// The column's CSV header, in place of `headerName`.
	exportHeader?: string;
	editable?: boolean | ((row: TRow) => boolean);
	editor?: ComponentType<DataGridEditorProps<TRow>>;
	// Space on the cell, not editing; true when it handled the key.
	onSpace?: (row: TRow) => boolean;
	// Delete or Backspace on the cell, not editing; true when it handled the key. A grid
	// with `cellRange` takes those keys first, so it never runs there.
	onClear?: (row: TRow) => boolean;
	// Enter or a double-click on the cell, other than on a control inside it. A click or
	// Enter on the cell never runs the grid's `onRowOpen`.
	onOpen?: (row: TRow) => void;
	// A plain click on the cell, other than on a control inside it, runs `onOpen` in place
	// of a double-click, once. A click with Shift, Ctrl or Cmd is left to the cell range.
	openOnClick?: boolean;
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
		filterOptions,
		groupBy,
		numeric,
		nameAtStart = false,
		cellClass,
		headerHint,
		headerStart,
		headerBadge,
		headerFilter,
		headerEnd,
		exportValue: _exportValue,
		exportHeader: _exportHeader,
		editable,
		editor,
		onSpace,
		onClear,
		onOpen: _onOpen,
		openOnClick: _openOnClick,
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
		...(editor === undefined && onSpace === undefined && onClear === undefined
			? {}
			: {
					suppressKeyboardEvent: ({ api, editing, event, data }) => {
						// `onModelUpdated` comes a task after the rows change, and Tab can come first.
						if (editing && event.key === "Tab") focusEditedCell(api);
						// The editor commits on Enter itself; the grid would only close it.
						if (editing) return editor !== undefined && event.key === "Enter";
						// Enter on a cell that holds a control reaches the control (`DataGrid`'s
						// onCellKeyDown), and does not also open the editor.
						if (
							editor !== undefined &&
							event.key === "Enter" &&
							event.target instanceof Element &&
							onCellItself(event.target) &&
							cellControl(event.target) !== undefined
						)
							return true;
						const handler =
							event.key === " "
								? onSpace
								: event.key === "Delete" || event.key === "Backspace"
									? onClear
									: undefined;
						if (
							handler === undefined ||
							event.type !== "keydown" ||
							data === undefined ||
							!onCellItself(event.target) ||
							!handler(data)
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
		...(filterOptions && {
			filterParams: {
				filterOptions: [...filterOptions],
				maxNumConditions: 1,
				inRangeInclusive: true,
			},
		}),
		...(groupBy && edition === "enterprise" ? { rowGroup: true } : {}),
		...(headerHint === undefined &&
		headerStart === undefined &&
		headerBadge === undefined &&
		headerFilter === undefined &&
		headerEnd === undefined
			? {}
			: {
					headerComponentParams: {
						innerHeaderComponent: ColumnHeader,
						innerHeaderComponentParams: {
							hint: headerHint,
							start: headerStart,
							badge: headerBadge,
							filter: headerFilter,
							end: headerEnd,
						},
					},
				}),
		...(headerBadge === undefined &&
		headerFilter === undefined &&
		headerEnd === undefined
			? {}
			: {
					// The grid's own Tab and Enter would skip the control and sort the column.
					suppressHeaderKeyboardEvent: ({ event }) => {
						const target = event.target;
						if (!(target instanceof Element)) return false;
						const control = target.closest("a, button");
						const headerCell = target.closest<HTMLElement>(".ag-header-cell");
						const controls = [
							...(headerCell?.querySelectorAll("a, button") ?? []),
						];
						if (controls.length === 0) return false;
						if (event.key === "Enter") return control !== null;
						if (event.key !== "Tab") return false;
						if (control === null) return !event.shiftKey;
						const at = controls.indexOf(control) + (event.shiftKey ? -1 : 1);
						if (at === controls.length) return false;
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
					// Replaces the type's ag-right-aligned-header.
					...(nameAtStart && { headerClass: "ag-left-aligned-header" }),
					// A column's cellClass replaces its type's rather than merging with it.
					cellClass: (params: CellClassParams<TRow>) =>
						cn("ag-right-aligned-cell tabular-nums", rowClass(params)),
				}
			: cellClass === undefined
				? {}
				: { cellClass: rowClass }),
	};
}
