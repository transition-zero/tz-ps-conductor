// PROTOTYPE, not to merge.
import { useLingui } from "@lingui/react/macro";
import { App } from "@modelcontextprotocol/ext-apps";
import type {
	ComponentBody,
	GroupedValues,
} from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useMemo, useState } from "react";
import { Chart, type ChartType } from "@/components/chart";
import {
	type ChartSettings,
	captionOf,
	carrierLooks,
	chartView,
	limitTexts,
	titleOf,
} from "@/features/visualisation/utils";

/** What the show_chart tool answers as its structured content. */
export interface McpChartData {
	project: string;
	name: string;
	chart_type: ChartType;
	group_by: string[];
	values: GroupedValues;
	timesteps: string[] | null;
	carriers: { name: string; color: string | null; nice_name: string | null }[];
}

const isChartData = (content: unknown): content is McpChartData =>
	typeof content === "object" &&
	content !== null &&
	"values" in content &&
	"chart_type" in content;

// A marker, not a message: the effect that sets it runs once, outside any render.
const NO_DATA = "no-data";

function settingsOf(data: McpChartData): ChartSettings {
	const [x, colour, facet] = data.group_by;
	return {
		id: "mcp",
		preset: null,
		result: data.values.results_run_id !== null,
		componentType: data.values.component_types[0] ?? "",
		value: {
			id: "mcp",
			name: data.values.expression,
			expression: data.values.expression,
			unit: data.values.unit,
		},
		x: x ?? "",
		colour: colour ?? null,
		facet: facet ?? null,
		aggregate: data.values.aggregate,
		resolution: "as-modelled",
		type: data.chart_type,
		width: "full",
		xLimit: "largest",
	};
}

// The answer labels only the snapshot each bucket starts at, so the rest stay empty.
function periodOf(data: McpChartData): string[] {
	const period: string[] = [];
	data.values.time?.starts?.forEach((index, at) => {
		period[index] = data.timesteps?.[at] ?? String(index);
	});
	return period;
}

function applyTheme(theme: string | undefined) {
	const dark =
		theme === "dark" ||
		(theme === undefined && matchMedia("(prefers-color-scheme: dark)").matches);
	document.documentElement.classList.toggle("dark", dark);
	document.documentElement.classList.toggle("light", !dark);
}

export function McpChartView() {
	const { t, i18n } = useLingui();
	const [data, setData] = useState<McpChartData | null>(null);
	const [failure, setFailure] = useState<string | null>(null);

	useEffect(() => {
		const app = new App({ name: "Conductor chart", version: "0.0.0" });
		app.ontoolresult = (result) => {
			if (isChartData(result.structuredContent))
				setData(result.structuredContent);
			else setFailure(NO_DATA);
		};
		app.onhostcontextchanged = (context) => applyTheme(context.theme);
		app
			.connect()
			.then(() => applyTheme(app.getHostContext()?.theme))
			.catch((error: unknown) => setFailure(String(error)));
		return () => {
			void app.close();
		};
	}, []);

	const drawn = useMemo(() => {
		if (data === null) return null;
		const settings = settingsOf(data);
		const view = chartView(
			i18n,
			data.values,
			settings,
			periodOf(data),
			carrierLooks(data.carriers as unknown as ComponentBody[]),
		);
		return { settings, view };
	}, [data, i18n]);

	if (failure !== null)
		return (
			<p className="p-4 text-destructive text-sm">
				{failure === NO_DATA ? t`The tool answered no chart data.` : failure}
			</p>
		);
	if (data === null || drawn === null)
		return (
			<p className="p-4 text-muted-foreground text-sm">{t`Waiting for the chart's data`}</p>
		);
	const { settings, view } = drawn;
	const time = view.time;
	const buckets =
		time?.starts && time.starts.length < time.limit
			? { count: time.starts.length, steps: time.limit }
			: null;
	const title = titleOf(i18n, settings);
	return (
		<section className="flex min-w-0 flex-col gap-2 bg-background p-4 text-foreground">
			<header className="flex min-w-0 flex-col">
				<h1 className="truncate font-medium text-sm">{title}</h1>
				<p className="truncate text-muted-foreground text-xs">
					{data.project} / {data.name}
				</p>
			</header>
			{view.empty ? (
				<p className="text-muted-foreground text-sm">{t`No values to draw.`}</p>
			) : (
				<Chart type={settings.type} title={title} {...view.props} />
			)}
			<div className="flex min-w-0 flex-col gap-0.5 text-muted-foreground text-xs">
				{limitTexts(i18n, view.keys).map((line) => (
					<span key={line}>{line}</span>
				))}
				{settings.value && (
					<p className="truncate">
						{captionOf(i18n, settings, settings.value, "as-modelled")}
					</p>
				)}
				{buckets !== null && (
					<span>{t`${buckets.count} equal time buckets over ${buckets.steps} time steps`}</span>
				)}
			</div>
		</section>
	);
}
