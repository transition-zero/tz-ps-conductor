import type { ViewPreset } from "@tz-ps-conductor/sdk/generated/model";
import { NO_FILTER } from "@/features/visualisation/constants";
import type {
	Card,
	ChartCard,
	ChartCardCols,
} from "@/features/visualisation/model";
import type { ChartSettings } from "@/features/visualisation/utils";
import { presetContent } from "@/features/visualisation/views";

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

const PRESETS = new WeakMap<readonly ViewPreset[], ChartPreset[]>();

/** A framework's chart presets as settings, each under its preset's id. */
export function chartPresets(presets: readonly ViewPreset[]): ChartPreset[] {
	let charts = PRESETS.get(presets);
	if (!charts) {
		charts = presets.flatMap((preset) => {
			const card = presetContent(preset);
			return card?.kind === "chart"
				? [{ ...settingsOf({ ...card, id: preset.id }), title: preset.title }]
				: [];
		});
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
