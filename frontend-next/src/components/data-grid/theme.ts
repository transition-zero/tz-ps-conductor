import { createPart, themeQuartz } from "ag-grid-community";
import {
	CELL_RANGE_CLASS,
	TICKED_CELL_CLASS,
} from "@/components/data-grid/cell-range";

// No literal colours and no second theme for dark: the tokens switch on `.dark`.
// AG Grid mirrors a right-aligned header, which puts its filter button at the left
// edge, beside the previous column's; keep it at the right edge like every other.
const overrides = createPart({
	feature: "overrides",
	css: `.ag-right-aligned-header .ag-cell-label-container { flex-direction: row-reverse; }
.ag-right-aligned-header .ag-header-cell-filter-button { margin-inline-start: 6px; }
.ag-header-cell-text { letter-spacing: 0.02em; }
.ag-overlay-wrapper > .ag-react-container { width: 100%; }
.ag-cell.ag-cell-focus:not(.ag-cell-range-selected):not(:focus-visible) { border-color: transparent; }`,
});

const NO_EDGE = "0 0 transparent";

// The design's range: a light wash of the accent inside a 1.5px accent outline, and a
// 2px ring on the corner that moves.
const cellRange = createPart({
	feature: "cellRange",
	css: `.ag-cell.${CELL_RANGE_CLASS}, .ag-cell.${CELL_RANGE_CLASS}-row, .ag-cell.${TICKED_CELL_CLASS} { background-color: color-mix(in srgb, var(--brand) 7%, var(--card)); }
.ag-cell.${CELL_RANGE_CLASS} { box-shadow: var(--range-top, ${NO_EDGE}), var(--range-bottom, ${NO_EDGE}), var(--range-left, ${NO_EDGE}), var(--range-right, ${NO_EDGE}), var(--range-end, ${NO_EDGE}); }
.${CELL_RANGE_CLASS}-top { --range-top: inset 0 1.5px 0 var(--brand); }
.${CELL_RANGE_CLASS}-bottom { --range-bottom: inset 0 -1.5px 0 var(--brand); }
.${CELL_RANGE_CLASS}-left { --range-left: inset 1.5px 0 0 var(--brand); }
.${CELL_RANGE_CLASS}-right { --range-right: inset -1.5px 0 0 var(--brand); }
.${CELL_RANGE_CLASS}-end { --range-end: inset 0 0 0 2px var(--brand); }`,
});

// For the header of each column the range spans, in a style DataGrid writes, since the
// grid redraws its whole header to apply a new header class.
export const RANGE_HEAD_STYLE =
	"background-color: color-mix(in srgb, var(--brand) 10%, var(--card)); color: var(--brand);";

export const gridTheme = themeQuartz
	.withPart(overrides)
	.withPart(cellRange)
	.withParams({
		fontFamily: "var(--font-sans)",
		fontSize: 14,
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
		checkboxBorderRadius: "calc(var(--radius) * 0.4)",
		checkboxUncheckedBackgroundColor: "var(--card)",
		checkboxUncheckedBorderColor: "var(--border-strong)",
		checkboxCheckedBackgroundColor: "var(--brand)",
		checkboxCheckedBorderColor: "var(--brand)",
		checkboxCheckedShapeColor: "var(--brand-foreground)",
		checkboxIndeterminateBackgroundColor: "var(--brand)",
		checkboxIndeterminateBorderColor: "var(--brand)",
		checkboxIndeterminateShapeColor: "var(--brand-foreground)",
		oddRowBackgroundColor: "transparent",
		menuBackgroundColor: "var(--popover)",
		menuTextColor: "var(--popover-foreground)",
		borderRadius: "calc(var(--radius) * 0.6)",
		wrapperBorder: false,
		rowHeight: 52,
		headerHeight: 44,
		cellHorizontalPadding: 16,
		columnBorder: false,
		browserColorScheme: "inherit",
		autoHeightMinBodyHeight: 0,
	});

export const noRowsGridTheme = gridTheme.withParams({
	autoHeightMinBodyHeight: 240,
});

// The dense look of a spreadsheet: column lines, the header on the page's own colour,
// and a filter button that shows on hover, focus or while it filters.
const sheetOverrides = createPart({
	feature: "sheet",
	css: `.ag-header-cell:not(:hover):not(:focus-within) .ag-header-cell-filter-button:not(.ag-filter-active) { opacity: 0; }
.ag-header-group-cell-label { font-size: 13px; font-weight: 600; color: var(--foreground); }
.ag-header-group-muted .ag-header-group-cell-label { color: var(--muted-foreground); }`,
});

export const sheetGridTheme = gridTheme.withPart(sheetOverrides).withParams({
	fontSize: 13,
	headerFontSize: 12.5,
	headerBackgroundColor: "var(--background)",
	selectedRowBackgroundColor: "transparent",
	rowHeight: 34,
	headerHeight: 34,
	cellHorizontalPadding: 10,
	columnBorder: true,
	headerColumnBorder: true,
	borderRadius: 0,
});
