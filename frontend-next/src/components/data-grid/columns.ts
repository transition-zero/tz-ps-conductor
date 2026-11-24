import type { CellClassParams, ColDef, ColGroupDef } from "ag-grid-community";
import type { CustomCellRendererProps } from "ag-grid-react";
import type { ComponentType, ReactNode } from "react";
import type { GridEditionName } from "@/components/data-grid/edition";
import {
	type DataGridEditorProps,
	PopupEditor,
} from "@/components/data-grid/editor";
import { ColumnHeader } from "@/components/data-grid/header";
import { cn } from "@/lib/utils";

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
	headerUnit?: string;
	headerHint?: string;
	headerEnd?: ReactNode;
	exportValue?: (row: TRow) => string | number | boolean | null;
	editable?: boolean | ((row: TRow) => boolean);
	editor?: ComponentType<DataGridEditorProps<TRow>>;
	onSpace?: (row: TRow) => boolean;
	onClear?: (row: TRow) => boolean;
};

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
		editable,
		editor,
		onSpace,
		onClear,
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
					suppressKeyboardEvent: ({ editing, event, data }) => {
						if (editing) return editor !== undefined && event.key === "Enter";
						const onCell =
							event.target instanceof HTMLElement &&
							event.target.classList.contains("ag-cell");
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
							!onCell ||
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
					cellClass: (params: CellClassParams<TRow>) =>
						cn("ag-right-aligned-cell tabular-nums", rowClass(params)),
				}
			: cellClass === undefined
				? {}
				: { cellClass: rowClass }),
	};
}
