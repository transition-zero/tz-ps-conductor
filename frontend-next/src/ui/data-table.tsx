import {
	AllCommunityModule,
	type ColDef,
	type RowClickedEvent,
	themeQuartz,
} from "ag-grid-community";
import { AgGridReact } from "ag-grid-react";

const MODULES = [AllCommunityModule];

// A click on one of these inside a cell is the control's own, not the row's.
const OWN_CLICK = "a, button, input, label, [role=menuitem], [role=checkbox]";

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
	return (
		<section aria-label={label} data-slot="data-table">
			<AgGridReact<Row>
				modules={MODULES}
				theme={theme}
				columnDefs={columns}
				rowData={rows}
				domLayout="autoHeight"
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
			/>
		</section>
	);
}

export { DataTable };
