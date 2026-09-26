import { themeQuartz } from "ag-grid-community";

// No literal colours and no second theme for dark: the tokens already switch on the
// root's `dark` class.
export const gridTheme = themeQuartz.withParams({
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
