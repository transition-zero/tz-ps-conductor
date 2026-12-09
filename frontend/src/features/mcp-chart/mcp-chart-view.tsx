import { useLingui } from "@lingui/react/macro";
import { App } from "@modelcontextprotocol/ext-apps";
import type { GroupedValues } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useMemo, useState } from "react";
import { Chart, type ChartType } from "@/components/chart";
import { NO_FILTER } from "@/features/visualisation/constants";
import {
	type ChartSettings,
	captionOf,
	chartView,
	type Formula,
	limitTexts,
	lookOf,
	plainAttribute,
	titleOf,
} from "@/features/visualisation/utils";

/** What the show_chart tool answers as its structured content. */
export interface McpChartData {
	project: string;
	name: string;
	chart_type: ChartType;
	group_by: string[];
	values: GroupedValues & { aggregate: ChartSettings["aggregate"] };
	bucket_labels: string[] | null;
	/** Absent from a chart an older server answered, which a chat may still hold. */
	looks?: {
		key: string;
		name: string;
		color: string | null;
		label: string | null;
	}[];
	notes: string[];
}

const isChartData = (content: unknown): content is McpChartData =>
	typeof content === "object" &&
	content !== null &&
	"values" in content &&
	"chart_type" in content;

// A marker, not a message: the effect that sets it runs once, outside any render.
const NO_DATA = "no-data";

const ONE_MEASURE = /^\w+\(\w+\)$/;

// The id is what the Value list gives a measure, so the title takes the measure's label.
function formulaOf({ expression, unit }: GroupedValues): Formula {
	return {
		id: ONE_MEASURE.test(expression) ? `measure:${expression}` : "mcp",
		name: plainAttribute(expression) ?? expression,
		expression,
		unit,
	};
}

function settingsOf(data: McpChartData): ChartSettings {
	const [x, colour, facet] = data.group_by;
	return {
		id: "mcp",
		preset: null,
		result: data.values.results_run_id !== null,
		componentType: data.values.component_types[0] ?? "",
		value: formulaOf(data.values),
		x: x ?? "",
		colour: colour ?? null,
		facet: facet ?? null,
		aggregate: data.values.aggregate,
		resolution: "as-modelled",
		type: data.chart_type,
		// The view lays out no grid of cards, so nothing reads the size.
		cols: 12,
		rows: 7,
		xLimit: "largest",
		filter: NO_FILTER,
	};
}

// The answer labels only the snapshot each bucket starts at, so the rest stay empty.
function periodOf(data: McpChartData): string[] {
	const period: string[] = [];
	data.values.time?.starts?.forEach((index, at) => {
		period[index] = data.bucket_labels?.[at] ?? String(index);
	});
	return period;
}

function looksOf({ looks = [] }: McpChartData) {
	const byKey = new Map<string, Map<string, ReturnType<typeof lookOf>>>();
	for (const { key, name, color, label } of looks) {
		const held = byKey.get(key) ?? new Map();
		byKey.set(key, held.set(name, lookOf(color, label)));
	}
	return byKey;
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
		// The callback takes only the fields that changed, so a change of another field
		// holds no theme. The app merges each change before the callback runs.
		const followTheme = () => applyTheme(app.getHostContext()?.theme);
		app.onhostcontextchanged = followTheme;
		// A host that sends no theme leaves the choice to the system's own setting.
		const system = matchMedia("(prefers-color-scheme: dark)");
		system.addEventListener("change", followTheme);
		app
			.connect()
			.then(followTheme)
			.catch((error: unknown) => setFailure(String(error)));
		return () => {
			system.removeEventListener("change", followTheme);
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
			looksOf(data),
		);
		const title = titleOf(i18n, settings, {
			descriptions: [],
			carriers: new Map(),
			framework: "",
			presets: [],
		});
		return { settings, view, title };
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
	const { settings, view, title } = drawn;
	const time = view.time;
	const bucketed = time?.starts && time.starts.length < time.limit;
	const count = i18n.number(time?.starts?.length ?? 0);
	const steps = i18n.number(time?.limit ?? 0);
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
						{captionOf(
							i18n,
							// The caption's time clause names a resolution, and the buckets
							// are none of them: a bucketed chart takes the caption of a chart
							// with no time axis, and the line below says how it is bucketed.
							bucketed ? { ...settings, x: "" } : settings,
							settings.value,
							"as-modelled",
						)}
					</p>
				)}
				{bucketed && (
					<>
						<span>
							{time.reduced_by === "mean"
								? t`Each point is the mean of one of ${count} buckets, over ${steps} time steps`
								: t`Each point is the sum of one of ${count} buckets, over ${steps} time steps`}
						</span>
						<span>{t`The buckets split the time steps by count, not by the time each one covers`}</span>
					</>
				)}
				{data.notes.map((note) => (
					<span key={note}>{note}</span>
				))}
			</div>
		</section>
	);
}
