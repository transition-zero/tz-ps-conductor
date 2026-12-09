import { createPart, themeQuartz } from "ag-grid-community";
import {
	CELL_RANGE_CLASS,
	OUTPUT_CELL_CLASS,
	TICKED_CELL_CLASS,
} from "@/components/data-grid/cell-range";

export const HEADER_END_ON_HOVER_CLASS = "column-header-end-on-hover";

// No literal colours and no second theme for dark: the tokens switch on `.dark`.
// AG Grid mirrors a right-aligned header, which puts its filter button at the left
// edge, beside the previous column's; keep it at the right edge like every other.
const overrides = createPart({
	feature: "overrides",
	css: `.ag-right-aligned-header .ag-cell-label-container { flex-direction: row-reverse; }
.ag-right-aligned-header .ag-header-cell-filter-button { margin-inline-start: 6px; }
.ag-header-cell-text { letter-spacing: 0.02em; }
.ag-header-cell .ag-cell-label-container:has(.column-header-end) { flex-direction: row; align-items: center; }
.ag-cell-label-container:has(.column-header-end) :is(.ag-header-cell-label, .ag-header-cell-text, .ag-react-container, .column-header-end) { display: contents; }
.column-header-name { order: 0; flex: 1 1 auto; min-width: 0; }
.ag-right-aligned-header .column-header-name { text-align: right; }
.column-header-badge { order: 1; display: flex; flex: none; margin-inline: 6px auto; }
.ag-cell-label-container:has(.column-header-badge) .column-header-name { flex: 0 1 auto; }
.column-header-filter { order: 2; display: flex; flex: none; margin-inline: 6px auto; }
.ag-cell-label-container:has(.column-header-filter) .column-header-name { flex: 0 1 auto; }
.ag-cell-label-container:has(.column-header-filter) .column-header-badge { margin-inline-end: 0; }
.column-header-help { order: 3; display: flex; flex: none; margin-inline-start: 6px; }
.ag-header-cell:is(.${HEADER_END_ON_HOVER_CLASS} *):not(:hover):not(:focus-within) .column-header-help:not(:has([data-popup-open])) { width: 0; margin: 0; overflow: hidden; opacity: 0; }
.ag-cell-label-container:has(.column-header-end) .ag-header-cell-filter-button { order: 4; margin-inline: 6px 0; }
.ag-cell-label-container:has(.column-header-end) .ag-sort-indicator-container { order: 5; }
.ag-cell-label-container:has(.column-header-end) .ag-sort-indicator-icon:not(.ag-hidden) { margin-inline-start: 6px; }
.ag-overlay-wrapper > .ag-react-container { width: 100%; }
.ag-cell.ag-cell-focus:not(.ag-cell-range-selected):not(:focus-visible):not([data-revealed] *) { border-color: transparent; }
:is(.ag-header-cell, .ag-header-group-cell):hover .ag-header-cell-resize::after, .ag-header-cell-resize:hover::after { background-color: var(--border-strong); }`,
});

// Before `cellRange`, and at its specificity, so a range paints over it. A cell's own
// background hides the row washes AG Grid draws beneath the cells: the hover, which the
// second rule restores, and a list look's ticked row, which no rule restores yet.
const outputFill = createPart({
	feature: "outputFill",
	css: `.ag-cell.${OUTPUT_CELL_CLASS} { background-color: var(--output-fill); }
:where(.ag-row-hover) .ag-cell.${OUTPUT_CELL_CLASS} { background-color: color-mix(in srgb, var(--foreground) 8%, var(--output-fill)); }`,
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
	.withPart(outputFill)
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
		// Drawn only under the pointer, by the hover rule in `overrides` above.
		headerColumnResizeHandleColor: "transparent",
		headerColumnResizeHandleHeight: "50%",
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

// The dense look of a spreadsheet: column lines, column names on the page's own colour
// under a group row on the card's, and a filter button that shows on hover, focus or
// while it filters. Beside a column's help it takes no room until the header is hovered
// or holds focus. Shown or filtering,
// it sits after the badge and before the help, so the help stays at the edge of a column
// that neither filters nor sorts and does not move under the pointer. A clicked cell
// hides its focus outline but keeps its column line. The tick box column's empty value
// and header slots would push its box off centre.
const sheetOverrides = createPart({
	feature: "sheet",
	css: `.ag-header-cell:not(:hover):not(:focus-within) .ag-header-cell-filter-button:not(.ag-filter-active) { opacity: 0; }
.ag-header-cell .ag-cell-label-container:has(.column-header-end) .ag-header-cell-filter-button { order: 2; }
.ag-cell-label-container:has(.column-header-end) .ag-header-cell-filter-button:not(.ag-filter-active) { width: 0; margin: 0; overflow: hidden; }
:is(.ag-header-cell:hover, .ag-header-cell:focus-within) .ag-cell-label-container:has(.column-header-end) .ag-header-cell-filter-button:not(.ag-filter-active) { width: auto; margin-inline-start: 6px; }
.ag-header-cell:not(:hover):not(:focus-within) .column-header-filter:not(:has([data-filtered], [data-popup-open])) { width: 0; margin-inline-start: 0; overflow: hidden; opacity: 0; }
.ag-header-group-cell { background-color: var(--card); }
.ag-header-cell .ag-header-cell-text { letter-spacing: normal; }
.ag-header-group-cell-label { font-size: 13px; font-weight: 600; color: var(--foreground); }
.ag-header-group-muted .ag-header-group-cell-label { color: var(--muted-foreground); }
.ag-cell.ag-cell-focus:not(.ag-cell-range-selected):not(:focus-visible):not([data-revealed] *) { border-right: var(--ag-column-border); }
:is(.ag-cell, .ag-header-cell)[col-id="ag-Grid-SelectionColumn"] { padding-inline: 0; justify-content: center; }
.ag-cell[col-id="ag-Grid-SelectionColumn"] .ag-cell-wrapper { justify-content: center; }
.ag-cell[col-id="ag-Grid-SelectionColumn"] .ag-selection-checkbox { margin-inline: 0; }
:is(.ag-cell[col-id="ag-Grid-SelectionColumn"] .ag-cell-value, .ag-header-cell[col-id="ag-Grid-SelectionColumn"] .ag-header-cell-comp-wrapper) { display: none; }`,
});

// Shown while DataGrid marks its root scrolled: a shadow on the pinned columns' edge
// once columns pass under them, and under the header once rows do. Black in both
// themes, as the design draws it. AG Grid draws on the pinned cells' own ::before and
// ::after and clips what overflows them.
const scrollEdges = createPart({
	feature: "scrollEdges",
	css: `.ag-row > .ag-grid-pinned-left-cells { overflow: visible; }
.ag-has-left-pinned-cols :is(.ag-row, .ag-header-row-column) > .ag-grid-pinned-left-cells > .ag-grid-container-wrapper::after { content: ""; position: absolute; top: 0; bottom: -1px; left: 100%; width: 10px; pointer-events: none; background: linear-gradient(to right, rgb(0 0 0 / 0.09), rgb(0 0 0 / 0)); opacity: 0; transition: opacity 0.2s ease; }
.ag-header::after { content: ""; position: absolute; top: 100%; left: 0; right: 0; height: 12px; pointer-events: none; background: linear-gradient(to bottom, rgb(0 0 0 / 0.07), rgb(0 0 0 / 0)); opacity: 0; transition: opacity 0.2s ease; }
.ag-has-left-pinned-cols:is([data-scrolled-x] *) :is(.ag-row, .ag-header-row-column) > .ag-grid-pinned-left-cells > .ag-grid-container-wrapper::after, .ag-header:is([data-scrolled-y] *)::after { opacity: 1; }`,
});

const sheetBase = gridTheme.withPart(scrollEdges);

export const sheetGridTheme = sheetBase.withPart(sheetOverrides).withParams({
	fontSize: 13,
	headerFontSize: 14,
	headerBackgroundColor: "var(--background)",
	selectedRowBackgroundColor: "transparent",
	rowHeight: 34,
	headerHeight: 34,
	cellHorizontalPadding: 10,
	columnBorder: true,
	headerColumnBorder: true,
	borderRadius: 0,
});
