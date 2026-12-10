// views.ts must not import this module: a URL helper loads views.ts with the router,
// and the chart modules below must stay out of that load.
import type { Panel, ViewWrite } from "@tz-ps-conductor/sdk/generated/model";
import { settingsOf } from "@/features/visualisation/cards";
import { FACET_LIMIT, GROUPS_KEPT } from "@/features/visualisation/constants";
import { savedFilter } from "@/features/visualisation/filters";
import type { Card, Dashboard, MapValue } from "@/features/visualisation/model";
import { openingTime, windowedQuery } from "@/features/visualisation/utils";
import { DISPLAY, isFields, named } from "@/features/visualisation/views";

const writeMapValue = <V>(value: MapValue<V>) =>
	"view" in value ? { view: value.view } : { formula: { ...value.formula } };

const groupBy = (...keys: (string | null)[]) =>
	keys.filter((key): key is string => key !== null && key !== "");

// A table and a metric send no window, no limits and no sign split, and a saved panel
// holds what it sends.
const NO_WINDOW = { limits: {}, split_by_sign: false } as const;

/**
 * The panel a card is stored as, which reads back as that card. `period` is the network's
 * snapshot labels, which give a chart over time the window it saves.
 */
export function writePanel(card: Card, period: readonly string[]): Panel {
	const { id, cols, rows, cell } = card;
	const placed = {
		v: DISPLAY,
		kind: card.kind,
		cols,
		rows,
		...(cell && { cell }),
	};
	switch (card.kind) {
		case "unreadable":
			return cell && isFields(card.panel.display)
				? { ...card.panel, id, display: { ...card.panel.display, cell } }
				: { ...card.panel, id };
		case "chart": {
			const settings = settingsOf(card);
			return {
				id,
				query: {
					component_type: card.component_type || null,
					...(card.value && { expression: card.value.expression }),
					group_by: groupBy(card.x, card.colour, card.facet),
					aggregate: card.aggregate,
					filter: savedFilter(card.filter),
					...windowedQuery(
						settings,
						openingTime(settings, period),
						FACET_LIMIT,
						GROUPS_KEPT[card.cols],
					),
				},
				display: {
					...placed,
					preset: card.preset,
					result: card.result,
					type: card.type,
					resolution: card.resolution,
					x_limit: card.x_limit,
					x: card.x,
					colour: card.colour,
					facet: card.facet,
					formula: card.value && named(card.value),
				},
			};
		}
		case "table": {
			const expressions = card.columns.map(({ expression }) => expression);
			return {
				id,
				query: {
					component_type: card.component_type || null,
					...(expressions.length === 1
						? { expression: expressions[0] }
						: expressions.length > 1 && { expressions }),
					group_by: groupBy(card.group_by),
					...(card.aggregate && { aggregate: card.aggregate }),
					filter: savedFilter(card.filter),
					...NO_WINDOW,
				},
				display: {
					...placed,
					title: card.title,
					columns: card.columns.map(named),
					sort: card.sort,
					total: card.total,
					...(card.row_filter !== undefined && {
						row_filter: card.row_filter,
					}),
				},
			};
		}
		case "metric": {
			const { label, trend, source } = card;
			return source.kind === "run_fact"
				? {
						id,
						query: null,
						display: { ...placed, label, trend, fact: source.name },
					}
				: {
						id,
						query: {
							component_type: source.component_type,
							expression: source.value.expression,
							aggregate: source.aggregate,
							filter: savedFilter(source.filter),
							...NO_WINDOW,
						},
						display: {
							...placed,
							label,
							trend,
							formula: named(source.value),
						},
					};
		}
		case "markdown":
			return {
				id,
				query: null,
				display: { ...placed, markdown: card.markdown },
			};
		case "merit":
			return {
				id,
				query: null,
				display: {
					...placed,
					map: card.map,
					count: card.count,
					buses: card.buses,
					added: card.added,
					hidden: card.hidden,
				},
			};
		case "map":
			return {
				id,
				query: null,
				display: {
					...placed,
					title: card.title,
					branches: card.branches && writeMapValue(card.branches),
					buses: card.buses && {
						component_type: card.buses.component_type,
						...writeMapValue(card.buses.value),
						aggregate: card.buses.aggregate,
					},
				},
			};
	}
}

export function writeView(
	dashboard: Pick<
		Dashboard,
		"name" | "needs_results" | "layout" | "cards" | "unread" | "link_timelines"
	>,
	period: readonly string[],
): ViewWrite {
	return {
		name: dashboard.name,
		display: dashboard.unread ?? {
			v: DISPLAY,
			needs_results: dashboard.needs_results,
			layout: dashboard.layout,
			link_timelines: dashboard.link_timelines !== false,
		},
		panels: dashboard.cards.map((card) => writePanel(card, period)),
	};
}

/** Whether `cards` are the ones "Restore default" would put back. */
export const holdsDefault = (
	cards: readonly Card[],
	restored: readonly Card[],
) =>
	// Both sides take no period: this compares the cards, not the windows they save.
	JSON.stringify(cards.map((card) => writePanel(card, []))) ===
	JSON.stringify(restored.map((card) => writePanel(card, [])));
