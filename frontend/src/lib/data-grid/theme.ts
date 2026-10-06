import { createPart, themeQuartz } from "ag-grid-community";

// No literal colours and no second theme for dark: the tokens already switch on the
// root's `dark` class.
// AG Grid mirrors a right-aligned header, which puts its filter button at the left
// edge, beside the previous column's; keep it at the right edge like every other.
const rightAlignedHeaders = createPart({
	feature: "rightAlignedHeaders",
	css: `.ag-right-aligned-header .ag-cell-label-container { flex-direction: row-reverse; }
.ag-right-aligned-header .ag-header-cell-filter-button { margin-inline-start: 6px; }`,
});

export const gridTheme = themeQuartz.withPart(rightAlignedHeaders).withParams({
	fontFamily: "var(--font-sans)",
	fontSize: 13,
	backgroundColor: "var(--background)",
	foregroundColor: "var(--foreground)",
	borderColor: "var(--border)",
	accentColor: "var(--primary)",
	chromeBackgroundColor: "var(--background)",
	headerBackgroundColor: "var(--background)",
	headerTextColor: "var(--muted-foreground)",
	headerFontSize: 12,
	headerFontWeight: 400,
	headerColumnResizeHandleColor: "transparent",
	rowHoverColor: "var(--muted)",
	oddRowBackgroundColor: "transparent",
	menuBackgroundColor: "var(--popover)",
	menuTextColor: "var(--popover-foreground)",
	borderRadius: "calc(var(--radius) * 0.6)",
	wrapperBorder: false,
	rowHeight: 36,
	headerHeight: 40,
	cellHorizontalPadding: 12,
	columnBorder: false,
	browserColorScheme: "inherit",
});
