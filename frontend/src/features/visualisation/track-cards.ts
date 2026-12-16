import type { UsageEvents } from "@/features/product-tips/events";
import { track } from "@/features/product-tips/track";
import { trackSettled } from "@/features/product-tips/track-settled";
import type {
	Card,
	MetricCard,
	TableCard,
} from "@/features/visualisation/model";
import type { ChartSettings } from "@/features/visualisation/utils";

type CardKind = UsageEvents["card_added"]["kind"];
type Setting = UsageEvents["card_edited"]["what"];
type Resize = UsageEvents["card_resized"]["via"];

/** Undefined for a card this build cannot read. */
export const kindOf = (card: Card | ChartSettings): CardKind | undefined =>
	!("kind" in card)
		? "chart"
		: card.kind === "unreadable"
			? undefined
			: card.kind;

const CHART_SETTINGS: Partial<Record<keyof ChartSettings, Setting>> = {
	preset: "preset",
	result: "source",
	componentType: "component_type",
	value: "value",
	x: "x_axis",
	colour: "colour",
	facet: "facet",
	aggregate: "aggregate",
	resolution: "resolution",
	type: "chart_type",
	xLimit: "x_limit",
	filter: "filter",
};

const differs = (a: unknown, b: unknown) =>
	JSON.stringify(a) !== JSON.stringify(b);

// A change's first key is the one picked: the rest follow from it.
const chartSetting = (change: Partial<ChartSettings>) =>
	Object.keys(change).flatMap(
		(key) => CHART_SETTINGS[key as keyof ChartSettings] ?? [],
	)[0];

function metricSetting(before: MetricCard, after: MetricCard) {
	const was = before.source;
	const now = after.source;
	if (was.kind !== now.kind) return "source";
	if (was.kind === "run_fact" && now.kind === "run_fact") {
		if (was.name !== now.name) return "value";
	} else if (was.kind === "formula" && now.kind === "formula") {
		if (was.component_type !== now.component_type) return "component_type";
		if (differs(was.value, now.value)) return "value";
		if (was.aggregate !== now.aggregate) return "aggregate";
		if (differs(was.filter, now.filter)) return "filter";
	}
	return before.label === after.label ? undefined : "label";
}

// A table's title, rows, sort and total are not in the catalogue.
function tableSetting(before: TableCard, after: TableCard) {
	if (before.component_type !== after.component_type) return "component_type";
	if (differs(before.columns, after.columns)) return "columns";
	if (differs(before.filter, after.filter)) return "filter";
	if (before.aggregate !== after.aggregate) return "aggregate";
	return undefined;
}

function settingOf(before: Card, after: Card): Setting | undefined {
	if (before.kind === "metric" && after.kind === "metric")
		return metricSetting(before, after);
	if (before.kind === "table" && after.kind === "table")
		return tableSetting(before, after);
	if (before.kind === "markdown" && after.kind === "markdown")
		return before.markdown === after.markdown ? undefined : "text";
	return undefined;
}

export function trackChartEdited(change: Partial<ChartSettings>) {
	const what = chartSetting(change);
	if (what) trackSettled("card_edited", { kind: "chart", what });
}

/** For a table, metric or Markdown card; a chart's change goes to `trackChartEdited`. */
export function trackCardEdited(before: Card, after: Card) {
	const kind = kindOf(after);
	const what = settingOf(before, after);
	if (kind && what) trackSettled("card_edited", { kind, what });
}

export function trackCardAdded(card: Card) {
	const kind = kindOf(card);
	if (kind === undefined) return;
	track(
		"card_added",
		card.kind === "chart"
			? {
					kind,
					chart_type: card.type.replace(
						"-",
						"_",
					) as UsageEvents["card_added"]["chart_type"],
				}
			: { kind },
	);
}

export function trackCardResized(card: Card | ChartSettings, via: Resize) {
	const kind = kindOf(card);
	if (kind) trackSettled("card_resized", { kind, via });
}

export function trackCard(
	event: "card_duplicated" | "card_reset",
	card: Card | ChartSettings,
) {
	const kind = kindOf(card);
	if (kind) track(event, { kind });
}
