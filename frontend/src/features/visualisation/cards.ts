import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type {
	Card,
	CardPreset,
	ChartCard,
	ChartCardCols,
	ComponentTypeDescription,
	FilterCondition,
	MetricCard,
	RunFact,
	TableCard,
	ValueQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import type { ChartWindow } from "@/components/chart";
import { NO_FILTER } from "@/features/visualisation/constants";
import {
	type ChartSettings,
	groupingsOf,
	nameOf,
} from "@/features/visualisation/utils";

export type ChartPreset = ChartSettings & { title: string };

// A card read twice must give the same settings: a chart redraws for new ones, and a
// filter row is keyed by the id made here.
const SETTINGS = new WeakMap<ChartCard, ChartSettings>();
// A card read anew with the filter it had keeps its rows' ids, so a row being typed in
// stays mounted when the card changes elsewhere.
const FILTERS = new Map<string, ChartSettings["filter"]>();

const conditionsOf = (filter: ChartSettings["filter"]) =>
	JSON.stringify([
		filter.match,
		filter.conditions.map(({ id: _, ...condition }) => condition),
	]);

/** A stored chart card as the chart reads it; the same object for the same card. */
export function settingsOf(card: ChartCard): ChartSettings {
	const held = SETTINGS.get(card);
	if (held) return held;
	const { kind: _, component_type, x_limit, filter, ...rest } = card;
	const made: ChartSettings["filter"] = filter?.conditions?.length
		? {
				match: filter.match ?? "all",
				conditions: filter.conditions.map((condition) => ({
					...condition,
					id: crypto.randomUUID(),
				})),
			}
		: NO_FILTER;
	const before = FILTERS.get(card.id);
	const settings: ChartSettings = {
		...rest,
		componentType: component_type,
		xLimit: x_limit,
		filter:
			before && conditionsOf(before) === conditionsOf(made) ? before : made,
	};
	FILTERS.set(card.id, settings.filter);
	SETTINGS.set(card, settings);
	return settings;
}

/** The card a chart's settings are stored as, which reads back as those settings. */
export function cardOf(settings: ChartSettings): ChartCard {
	const { componentType, xLimit, filter, ...rest } = settings;
	const card: ChartCard = {
		kind: "chart",
		...rest,
		component_type: componentType,
		x_limit: xLimit,
		filter:
			filter.conditions.length === 0
				? null
				: {
						component_type: componentType,
						match: filter.match,
						conditions: filter.conditions.map(({ id: _, ...condition }) => ({
							...condition,
							values: [...condition.values],
						})),
					},
	};
	FILTERS.set(card.id, settings.filter);
	SETTINGS.set(card, settings);
	return card;
}

const PRESETS = new WeakMap<readonly CardPreset[], ChartPreset[]>();

/** A framework's chart presets as settings, each under its preset's id. */
export function chartPresets(presets: readonly CardPreset[]): ChartPreset[] {
	let charts = PRESETS.get(presets);
	if (!charts) {
		charts = presets.flatMap(({ id, title, card }) =>
			card.kind === "chart" ? [{ ...settingsOf({ ...card, id }), title }] : [],
		);
		PRESETS.set(presets, charts);
	}
	return charts;
}

const changed = (
	cards: readonly Card[],
	id: string,
	change: (settings: ChartSettings) => ChartSettings,
): Card[] =>
	cards.map((card) => {
		if (card.id !== id || card.kind !== "chart") return card;
		const settings = settingsOf(card);
		const next = change(settings);
		return next === settings ? card : cardOf(next);
	});

/**
 * On an `earlier` version the change never writes the filter: it keeps the one saved,
 * and a card with rows keeps its component type, as those rows cannot change.
 */
export function updateChart(
	cards: readonly Card[],
	id: string,
	change: Partial<ChartSettings>,
	earlier = false,
): Card[] {
	return changed(cards, id, (chart) =>
		earlier
			? chart.filter.conditions.length > 0 &&
				change.componentType !== undefined &&
				change.componentType !== chart.componentType
				? chart
				: { ...chart, ...change, filter: chart.filter }
			: {
					...chart,
					...change,
					...(change.filter === undefined &&
						change.componentType !== undefined &&
						change.componentType !== chart.componentType && {
							filter: NO_FILTER,
						}),
				},
	);
}

/**
 * Puts a preset chart's options, long x axis and filter back; its size stays. On an
 * `earlier` version a card with filter rows stays as it is, as those rows cannot change.
 */
export function resetChart(
	cards: readonly Card[],
	id: string,
	presets: readonly ChartPreset[],
	earlier = false,
): Card[] {
	return changed(cards, id, (chart) => {
		const preset = presets.find((each) => each.id === chart.preset);
		if (!preset || (earlier && chart.filter.conditions.length > 0))
			return chart;
		const { title: _, ...settings } = preset;
		return { ...settings, id: chart.id, cols: chart.cols, rows: chart.rows };
	});
}

/** A chart with nothing picked, at the size a new chart starts at. */
export function blankChart(): ChartCard {
	return {
		kind: "chart",
		id: crypto.randomUUID(),
		cols: 6,
		rows: 7,
		preset: null,
		result: false,
		component_type: "",
		value: null,
		x: "",
		colour: null,
		facet: null,
		aggregate: "sum",
		resolution: "as-modelled",
		type: "column",
		x_limit: "largest",
		filter: null,
	};
}

/** A card of `kind` with nothing picked, at the size a new one starts at. */
export function newCard(kind: Card["kind"]): Card {
	const id = crypto.randomUUID();
	switch (kind) {
		case "chart":
			return blankChart();
		case "metric":
			return {
				kind,
				id,
				cols: 3,
				rows: 2,
				label: "",
				source: { kind: "run_fact", name: "objective" },
				trend: false,
			};
		case "text":
			return { kind, id, cols: 12, rows: 1, heading: "", note: "" };
		case "table":
			return {
				kind,
				id,
				cols: 6,
				rows: 7,
				title: null,
				component_type: "",
				group_by: "carrier",
				columns: [],
				sort: null,
				total: false,
				filter: null,
			};
	}
}

/** Inserts a copy directly after, with no preset behind a chart's. */
export function duplicateCard(cards: readonly Card[], id: string): Card[] {
	return cards.flatMap((card) =>
		card.id === id
			? [
					card,
					{
						...card,
						id: crypto.randomUUID(),
						...(card.kind === "chart" && { preset: null }),
					},
				]
			: [card],
	);
}

/** Puts `id` where `to` is among the `shown` cards; a card the version hides keeps its slot. */
export function moveCard(
	cards: readonly Card[],
	id: string,
	to: string,
	shown: readonly string[],
): Card[] {
	const index = shown.indexOf(to);
	if (!shown.includes(id) || index < 0) return [...cards];
	const order = shown.filter((each) => each !== id);
	order.splice(index, 0, id);
	const byId = new Map(cards.map((card) => [card.id, card]));
	const slots = order.values();
	return cards.map((card) =>
		shown.includes(card.id)
			? (byId.get(slots.next().value ?? "") ?? card)
			: card,
	);
}

/** Gives a card of any kind a new width or height; its place stays. */
export function sizeCard(
	cards: readonly Card[],
	id: string,
	size: { cols?: ChartCardCols; rows?: number },
): Card[] {
	return cards.map((card) =>
		card.id === id ? ({ ...card, ...size } as Card) : card,
	);
}

const VIEWS = new WeakMap<MetricCard | TableCard, ChartSettings>();

/**
 * A formula metric or a table as chart settings, for the controls and the filter rows a
 * chart has: its first column is the value, and its rows the x axis. A formula with no
 * expression reads as no value.
 */
export function formulaSettings(card: MetricCard | TableCard): ChartSettings {
	const held = VIEWS.get(card);
	if (held) return held;
	const formula =
		card.kind === "metric" && card.source.kind === "formula"
			? card.source
			: undefined;
	const value = card.kind === "table" ? card.columns[0] : formula?.value;
	const settings = settingsOf({
		kind: "chart",
		id: card.id,
		cols: card.cols,
		rows: card.rows,
		preset: null,
		result: false,
		component_type:
			card.kind === "table"
				? card.component_type
				: (formula?.component_type ?? ""),
		value: value?.expression ? value : null,
		x: card.kind === "table" ? card.group_by : "",
		colour: null,
		facet: null,
		aggregate:
			formula && formula.aggregate !== "count" ? formula.aggregate : "sum",
		resolution: "as-modelled",
		type: "column",
		x_limit: "largest",
		filter: card.kind === "table" ? card.filter : (formula?.filter ?? null),
	});
	VIEWS.set(card, settings);
	return settings;
}

/** A filter as a card stores it: null for no rows. */
export const storedFilter = (settings: ChartSettings) =>
	cardOf(settings).filter;

/** The label a metric takes from its fact or formula until one is typed. */
export function metricLabel(
	i18n: I18n,
	card: MetricCard,
	facts: readonly RunFact[],
) {
	const { source } = card;
	return source.kind === "run_fact"
		? (facts.find(({ name }) => name === source.name)?.label ?? source.name)
		: source.value.expression === ""
			? ""
			: nameOf(i18n, source.value);
}

/** The request a formula metric reads its number with, or with `trend` its course over `time`. */
export function metricQuery(
	card: MetricCard,
	{ time, trend = false }: { time?: ValueQuery["time"]; trend?: boolean } = {},
): ValueQuery | undefined {
	const { source } = card;
	if (source.kind !== "formula" || source.value.expression === "")
		return undefined;
	return {
		expression: source.value.expression,
		group_by: trend ? ["time"] : [],
		aggregate: source.aggregate,
		...(source.filter && { filter: source.filter }),
		...(time && { time }),
	};
}

/**
 * The one request a table reads all its columns with: `expressions` for two or more,
 * over its rows' grouping, under its filter on a framework that takes one.
 */
export function tableQuery(
	card: TableCard,
	framework: string,
	page: { conditions: readonly FilterCondition[]; window: ChartWindow | null },
): ValueQuery | undefined {
	const [first, ...more] = card.columns;
	if (first === undefined || card.group_by === "") return undefined;
	const filtered = framework.toLowerCase() === "pypsa" && card.filter;
	return {
		...(more.length === 0
			? { expression: first.expression }
			: {
					expressions: card.columns.map(({ expression }) => expression),
					...(page.window && {
						time: { offset: page.window.offset, limit: page.window.length },
					}),
				}),
		group_by: [card.group_by],
		...(filtered && { filter: filtered }),
		...(page.conditions.length > 0 && {
			page_conditions: [...page.conditions],
		}),
	};
}

/**
 * A table's columns with one taken out or moved, its sort following the formula it
 * sorted by; a new table, and one whose sorted column goes, sorts by its rows, A to Z.
 */
export function withColumns(
	card: TableCard,
	columns: TableCard["columns"],
): TableCard {
	const byRows = card.sort !== null && card.sort.column === null;
	const sorted =
		card.sort?.column != null ? card.columns[card.sort.column] : undefined;
	const at = sorted ? columns.indexOf(sorted) : -1;
	return {
		...card,
		columns,
		sort:
			columns.length === 0
				? null
				: byRows
					? card.sort
					: at >= 0 && card.sort
						? { ...card.sort, column: at }
						: { column: null, descending: false },
	};
}

/** A table's title: its own, or "<first> and <n> more by <rows>" while it holds none. */
export function tableTitle(
	i18n: I18n,
	card: TableCard,
	descriptions: readonly ComponentTypeDescription[],
): string {
	if (card.title) return card.title;
	const [first, ...more] = card.columns;
	if (!first) return i18n._(msg`New table`);
	const rows = (
		groupingsOf(i18n, [card.component_type], descriptions, true).find(
			({ key }) => key === card.group_by,
		)?.label ?? card.group_by
	).toLocaleLowerCase();
	const name = nameOf(i18n, first);
	const count = more.length;
	return count === 0
		? i18n._(msg`${name} by ${rows}`)
		: i18n._(msg`${name} and ${count} more by ${rows}`);
}
