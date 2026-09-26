import { themeQuartz } from "ag-grid-community";

// Every colour is a shadcn token through var(), so the `dark` class on the root
// restyles the grid with no second theme and no re-render.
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
	rowHoverColor: "var(--muted)",
	oddRowBackgroundColor: "transparent",
	menuBackgroundColor: "var(--popover)",
	menuTextColor: "var(--popover-foreground)",
	borderRadius: "calc(var(--radius) * 0.6)",
	wrapperBorderRadius: "calc(var(--radius) * 0.8)",
	rowHeight: 36,
	headerHeight: 40,
	cellHorizontalPadding: 12,
	columnBorder: false,
	browserColorScheme: "inherit",
});
