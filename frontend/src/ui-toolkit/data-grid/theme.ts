import { createPart, themeQuartz } from "ag-grid-community";
import { CELL_RANGE_CLASS } from "./cell-range";

// No literal colours and no second theme for dark: the tokens already switch on the
// root's `dark` class. The sizes are the toolkit Table's.
// AG Grid mirrors a right-aligned header, which puts its filter button at the left
// edge, beside the previous column's; keep it at the right edge like every other.
const rightAlignedHeaders = createPart({
	feature: "rightAlignedHeaders",
	css: `.ag-right-aligned-header .ag-cell-label-container { flex-direction: row-reverse; }
.ag-right-aligned-header .ag-header-cell-filter-button { margin-inline-start: 6px; }`,
});

const cellRange = createPart({
	feature: "cellRange",
	css: `.ag-cell.${CELL_RANGE_CLASS} { background-color: var(--brand-soft); }`,
});

// AG Grid pads a cell the same at both ends, less a pixel each for the cell's focus
// border.
const tableSpacing = createPart({
	feature: "tableSpacing",
	css: `.ag-row .ag-cell:not(.ag-cell-inline-editing) { padding-inline: 11px 15px; }
.ag-header-row .ag-header-cell { padding-inline: 12px 16px; }
.ag-row .ag-cell[col-id="ag-Grid-SelectionColumn"], .ag-header-row .ag-header-cell[col-id="ag-Grid-SelectionColumn"] { padding-inline: 16px 0; }`,
});

const quartz = themeQuartz
	.withPart(rightAlignedHeaders)
	.withPart(cellRange)
	.withPart(tableSpacing);

export const gridTheme = quartz.withParams({
	fontFamily: "var(--font-sans)",
	fontSize: 13,
	backgroundColor: "var(--card)",
	foregroundColor: "var(--foreground)",
	borderColor: "var(--border)",
	accentColor: "var(--brand)",
	chromeBackgroundColor: "var(--card)",
	headerBackgroundColor: "var(--card)",
	headerTextColor: "var(--foreground-secondary)",
	headerFontSize: 13,
	headerFontWeight: 600,
	headerColumnResizeHandleColor: "transparent",
	rowHoverColor: "var(--accent)",
	selectedRowBackgroundColor:
		"color-mix(in srgb, var(--brand) 7%, transparent)",
	oddRowBackgroundColor: "transparent",
	menuBackgroundColor: "var(--popover)",
	menuTextColor: "var(--popover-foreground)",
	checkboxBorderRadius: 4,
	checkboxUncheckedBackgroundColor: "var(--card)",
	checkboxUncheckedBorderColor: "var(--input)",
	checkboxCheckedBackgroundColor: "var(--brand)",
	checkboxCheckedBorderColor: "var(--brand)",
	checkboxCheckedShapeColor: "var(--brand-foreground)",
	checkboxIndeterminateBackgroundColor: "var(--brand)",
	checkboxIndeterminateBorderColor: "var(--brand)",
	checkboxIndeterminateShapeColor: "var(--brand-foreground)",
	borderRadius: "var(--radius-sm)",
	wrapperBorder: false,
	rowHeight: 52,
	headerHeight: 44,
	cellHorizontalPadding: 12,
	columnBorder: false,
	pinnedColumnBorder: false,
	browserColorScheme: "inherit",
});
