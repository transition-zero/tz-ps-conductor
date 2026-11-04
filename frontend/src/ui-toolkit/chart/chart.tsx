import { useTheme } from "@transitionzero/ui/components/theme-provider";
import {
	type AgChartOptions,
	type AgChartTheme,
	AllCommunityModule,
} from "ag-charts-community";
import { AgCharts } from "ag-charts-react";
import { cn } from "cn";
import { useMemo } from "react";

const MODULES = [AllCommunityModule];

const SERIES = [1, 2, 3, 4, 5].map((n) => `var(--chart-${n})`);

// AG Charts resolves a colour var() against its container and redraws when it changes;
// a font var() it does not resolve, so this repeats --font-sans.
function chartTheme(dark: boolean): AgChartTheme {
	return {
		baseTheme: dark ? "ag-default-dark" : "ag-default",
		palette: { fills: SERIES, strokes: SERIES },
		params: {
			fontFamily: "Figtree Variable, sans-serif",
			fontSize: 12,
			backgroundColor: "transparent",
			foregroundColor: "var(--foreground)",
			textColor: "var(--foreground)",
			subtleTextColor: "var(--muted-foreground)",
			axisLineColor: "var(--border)",
			gridLineColor: "var(--border)",
			borderColor: "var(--border)",
			tooltipBackgroundColor: "var(--popover)",
			tooltipTextColor: "var(--popover-foreground)",
		},
	};
}

function Chart({
	options,
	className,
}: {
	options: AgChartOptions;
	className?: string;
}) {
	const { resolvedTheme } = useTheme();
	const themed = useMemo(
		() => ({ ...options, theme: chartTheme(resolvedTheme === "dark") }),
		[options, resolvedTheme],
	);
	return (
		<div
			data-slot="chart"
			className={cn("aspect-video min-h-80 w-full min-w-0", className)}
		>
			<AgCharts options={themed} modules={MODULES} className="size-full" />
		</div>
	);
}

export { Chart };
