import { createPart, themeQuartz } from "ag-grid-community";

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

export const gridTheme = themeQuartz.withPart(overrides).withParams({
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
