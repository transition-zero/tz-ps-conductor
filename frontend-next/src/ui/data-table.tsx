import { useLingui } from "@lingui/react/macro";
import {
	type CellKeyDownEvent,
	CellStyleModule,
	ClientSideRowModelModule,
	type ColDef,
	LocaleModule,
	RenderApiModule,
	type RowClickedEvent,
	RowStyleModule,
	themeQuartz,
} from "ag-grid-community";
import { AgGridReact } from "ag-grid-react";
import { useEffect, useRef } from "react";

const MODULES = [
	ClientSideRowModelModule,
	RowStyleModule,
	CellStyleModule,
	LocaleModule,
	RenderApiModule,
];

// A click on one of these inside a cell is the control's own, not the row's.
const OWN_CLICK =
	"a, button, input, select, textarea, label, [role=button], [role=checkbox], [role=switch], [role=menuitem]";

// No literal colours and no second theme for dark: the tokens switch on `.dark`.
const theme = themeQuartz.withParams({
	fontFamily: "var(--font-sans)",
	fontSize: 13,
	backgroundColor: "var(--card)",
	foregroundColor: "var(--foreground)",
	borderColor: "var(--border)",
	accentColor: "var(--brand)",
	headerBackgroundColor: "var(--card)",
	headerTextColor: "var(--muted-foreground)",
	headerFontSize: 12,
	headerFontWeight: 500,
	rowHoverColor: "var(--accent)",
	oddRowBackgroundColor: "transparent",
	wrapperBorderRadius: "var(--radius-panel)",
	rowHeight: 48,
	headerHeight: 40,
	columnBorder: false,
	browserColorScheme: "inherit",
});

function DataTable<Row>({
	columns,
	rows,
	onRowClick,
	"aria-label": label,
}: {
	columns: ColDef<Row>[];
	rows: Row[];
	onRowClick?: (row: Row) => void;
	"aria-label": string;
}) {
	const { t } = useLingui();
	const grid = useRef<AgGridReact<Row>>(null);

	// The grid's api does not exist yet at the first effect, so onGridReady names it
	// at mount and this follows a later label.
	useEffect(() => {
		grid.current?.api?.setGridAriaProperty("label", label);
	}, [label]);

	return (
		<div data-slot="data-table">
			<AgGridReact<Row>
				ref={grid}
				onGridReady={({ api }) => api.setGridAriaProperty("label", label)}
				modules={MODULES}
				theme={theme}
				columnDefs={columns}
				rowData={rows}
				domLayout="autoHeight"
				localeText={{
					noRowsToShow: t`No rows to show`,
					ariaSortableColumn: t`Press Enter to sort`,
				}}
				rowClass={onRowClick && "cursor-pointer"}
				onRowClicked={
					onRowClick &&
					(({ data, event }: RowClickedEvent<Row>) => {
						const target = event?.target;
						if (
							data !== undefined &&
							!(target instanceof Element && target.closest(OWN_CLICK))
						) {
							onRowClick(data);
						}
					})
				}
				// The keyboard's row click: Enter on a cell follows its link or button,
				// or moves focus into its other control, before it opens the row.
				onCellKeyDown={({ data, event }: CellKeyDownEvent<Row>) => {
					const target = event?.target;
					if (
						!(event instanceof KeyboardEvent) ||
						event.key !== "Enter" ||
						!(target instanceof Element) ||
						target.closest(OWN_CLICK)
					) {
						return;
					}
					const control = target.querySelector(OWN_CLICK);
					if (control instanceof HTMLElement) {
						if (control.matches("a, button")) {
							control.click();
						} else {
							control.focus();
						}
					} else if (data !== undefined) {
						onRowClick?.(data);
					}
				}}
			/>
		</div>
	);
}

export { DataTable };
