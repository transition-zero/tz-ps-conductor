import {
	getCreateNetworkDashboardMockHandler,
	getDeleteNetworkDashboardMockHandler,
	getGetNetworkDashboardMockHandler,
	getListNetworkDashboardsMockHandler,
	getReorderNetworkDashboardsMockHandler,
	getRestoreDefaultNetworkDashboardMockHandler,
	getWriteNetworkDashboardMockHandler,
} from "@tz-ps-conductor/sdk/generated/dashboards/dashboards.msw";
import type {
	Card,
	CardPreset,
	ChartCard,
	ChartCardContent,
	Dashboard,
	DashboardWrite,
	Formula,
	MetricCard,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkCardPresetsMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse } from "msw";

const EMISSIONS =
	"where(Generator.efficiency > 0, supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions)";

const plain = (expression: string): Formula => ({
	id: `attribute:${expression}`,
	name: expression.split(".").at(-1) ?? "",
	expression,
	unit: null,
});

const measure = (name: string): Formula => ({
	id: `measure:${name}(Generator)`,
	name,
	expression: `${name}(Generator)`,
	unit: null,
});

function preset(
	id: string,
	title: string,
	component_type: string,
	value: Formula,
	x: string,
	type: ChartCardContent["type"],
	result: boolean,
	rest: Partial<ChartCardContent> = {},
): CardPreset {
	return {
		id,
		title,
		card: {
			kind: "chart",
			cols: x === "time" ? 12 : 6,
			rows: x === "time" ? 9 : 7,
			preset: id,
			result,
			component_type,
			value,
			x,
			colour: null,
			facet: null,
			aggregate: "sum",
			resolution: "as-modelled",
			type,
			x_limit: "largest",
			filter: null,
			...rest,
		},
	};
}

/** The PyPSA presets as the backend declares them. */
export const PRESETS: readonly CardPreset[] = [
	preset(
		"dispatch",
		"Dispatch over time by carrier",
		"Generator",
		plain("Generator.p"),
		"time",
		"stacked-column",
		true,
		{ colour: "carrier" },
	),
	preset(
		"generation-share",
		"Generation share by carrier",
		"Generator",
		measure("supply"),
		"carrier",
		"pie",
		true,
	),
	preset(
		"nodal-prices",
		"Nodal prices over time by bus",
		"Bus",
		plain("Bus.marginal_price"),
		"time",
		"line",
		true,
		{ colour: "component", aggregate: "mean" },
	),
	preset(
		"state-of-charge",
		"Storage state of charge over time",
		"StorageUnit",
		plain("StorageUnit.state_of_charge"),
		"time",
		"line",
		true,
	),
	preset(
		"curtailment",
		"Curtailment by carrier",
		"Generator",
		measure("curtailment"),
		"carrier",
		"column",
		true,
	),
	preset(
		"emissions",
		"Emissions by carrier",
		"Generator",
		{
			id: "calculated:emissions",
			name: "Emissions",
			expression: EMISSIONS,
			unit: "t",
		},
		"carrier",
		"column",
		true,
	),
	preset(
		"line-loading",
		"Line loading",
		"Line",
		{
			id: "calculated:line-loading",
			name: "Line loading",
			expression:
				"where(Line.s_nom_opt > 0, max(abs(Line.p0), over=time) / Line.s_nom_opt)",
			unit: null,
		},
		"component",
		"bar",
		true,
	),
	preset(
		"investment-cost",
		"Investment cost by carrier",
		"Generator",
		measure("capex"),
		"carrier",
		"column",
		true,
	),
	preset(
		"operating-cost",
		"Operating cost by carrier",
		"Generator",
		measure("opex"),
		"carrier",
		"column",
		true,
	),
	preset(
		"installed-capacity",
		"Installed capacity by carrier",
		"Generator",
		plain("Generator.p_nom"),
		"carrier",
		"column",
		false,
	),
	preset(
		"capacity-by-bus",
		"Capacity by bus, coloured by carrier",
		"Generator",
		plain("Generator.p_nom"),
		"bus",
		"stacked-column",
		false,
		{ colour: "carrier" },
	),
	preset(
		"demand",
		"Demand over time",
		"Load",
		plain("Load.p_set"),
		"time",
		"line",
		false,
	),
	preset(
		"availability",
		"Availability over time by carrier",
		"Generator",
		plain("Generator.p_max_pu"),
		"time",
		"line",
		false,
		{ colour: "carrier", aggregate: "mean", resolution: "daily" },
	),
	preset(
		"line-capacity",
		"Line capacity",
		"Line",
		plain("Line.s_nom"),
		"component",
		"bar",
		false,
	),
	preset(
		"link-capacity",
		"Link capacity",
		"Link",
		plain("Link.p_nom"),
		"component",
		"bar",
		false,
	),
	preset(
		"storage-power",
		"Storage power by carrier",
		"StorageUnit",
		plain("StorageUnit.p_nom"),
		"carrier",
		"column",
		false,
	),
	preset(
		"storage-energy",
		"Storage energy by carrier",
		"StorageUnit",
		{
			id: "calculated:storage-energy",
			name: "Energy capacity",
			expression: "StorageUnit.p_nom * StorageUnit.max_hours",
			unit: "MWh",
		},
		"carrier",
		"column",
		false,
	),
	preset(
		"marginal-cost",
		"Marginal cost by carrier",
		"Generator",
		plain("Generator.marginal_cost"),
		"carrier",
		"column",
		false,
		{ aggregate: "mean" },
	),
	preset(
		"capital-cost",
		"Capital cost by carrier",
		"Generator",
		plain("Generator.capital_cost"),
		"carrier",
		"column",
		false,
		{ aggregate: "mean" },
	),
];

/** A chart card made from a preset, as the default dashboard holds it. */
export function presetCard(
	id: string,
	change: Partial<ChartCard> = {},
): ChartCard {
	const found = PRESETS.find((each) => each.id === id);
	if (found?.card.kind !== "chart") throw new Error(`no chart preset ${id}`);
	return { ...found.card, id, ...change };
}

export const OBJECTIVE_CARD: MetricCard = {
	kind: "metric",
	id: "objective",
	cols: 3,
	rows: 2,
	label: "Objective",
	source: { kind: "run_fact", name: "objective" },
	trend: false,
};

export const DEFAULT_CARDS: readonly Card[] = PRESETS.map(({ id }) =>
	presetCard(id),
);

/** The presets that read the network's inputs, which its Overview holds. */
export const INPUT_CARDS = DEFAULT_CARDS.filter(
	(card) => card.kind === "chart" && !card.result,
);

/** The presets that read a solve's results, which its Results holds. */
export const RESULT_CARDS = DEFAULT_CARDS.filter(
	(card) => card.kind === "chart" && card.result,
);

/** Every preset on one dashboard, for a test of the cards rather than the dashboards. */
export const ALL_ON_ONE = [
	{ id: "default", name: "Overview", cards: [...DEFAULT_CARDS] },
];

/** The two dashboards a PyPSA network starts with. */
export const DEFAULT_DASHBOARDS = [
	{ id: "default", name: "Overview", cards: [...INPUT_CARDS] },
	{
		id: "results",
		name: "Results",
		cards: [...RESULT_CARDS],
		needs_results: true,
	},
];

function problem(status: number, slug: string, detail: string) {
	return HttpResponse.json(
		{ type: `/problems/${slug}`, title: "Refused", status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}

export interface DashboardRequest {
	method: string;
	dashboard?: string;
	body?: unknown;
	ifMatch: string | null;
}

/**
 * A network's dashboards as the server keeps them: the framework's default until
 * `items` is given, revisions that move on each write, and the refusals the contract
 * names. `requests` holds each write as it arrived.
 */
export function dashboardsServer(
	items: readonly (Pick<Dashboard, "id" | "name" | "cards"> &
		Partial<Pick<Dashboard, "needs_results">>)[] = DEFAULT_DASHBOARDS,
) {
	let revision = 0;
	let made = 0;
	const stamp = () => `r${++revision}`;
	const state = {
		dashboards: items.map(
			(each): Dashboard => ({
				needs_results: false,
				...each,
				is_default: each.id === "default" || each.id === "results",
				revision: stamp(),
			}),
		),
		requests: [] as DashboardRequest[],
	};
	const find = (id: string) => {
		const found = state.dashboards.find((each) => each.id === id);
		if (!found) throw problem(404, "dashboard-not-found", "No such dashboard.");
		return found;
	};
	const guard = (request: Request, held: Dashboard) => {
		const sent = request.headers.get("if-match");
		if (sent !== null && sent !== `"${held.revision}"`)
			throw problem(
				412,
				"precondition-failed",
				"The dashboard changed since it was read.",
			);
	};
	const unique = (name: string, but?: string) => {
		if (
			state.dashboards.some(
				(each) =>
					each.id !== but &&
					each.name.toLowerCase() === name.trim().toLowerCase(),
			)
		)
			throw problem(
				409,
				"dashboard-exists",
				"Another dashboard has this name.",
			);
	};
	const note = async (request: Request, dashboard?: string) => {
		const text = await request.clone().text();
		state.requests.push({
			method: request.method,
			dashboard,
			body: text === "" ? undefined : JSON.parse(text),
			ifMatch: request.headers.get("if-match"),
		});
	};
	const handlers = [
		getListFrameworkCardPresetsMockHandler(({ params }) => ({
			items:
				String(params.framework).toLowerCase() === "pypsa" ? [...PRESETS] : [],
		})),
		getListNetworkDashboardsMockHandler(() => ({ items: state.dashboards })),
		getGetNetworkDashboardMockHandler(({ params }) =>
			find(String(params.dashboard)),
		),
		getCreateNetworkDashboardMockHandler(async ({ request }) => {
			await note(request);
			const body = (await request.json()) as DashboardWrite;
			if (state.dashboards.length >= 12)
				throw problem(422, "too-many-dashboards", "A network holds 12.");
			unique(body.name);
			const created: Dashboard = {
				id: `d${++made}`,
				name: body.name.trim(),
				cards: body.cards,
				is_default: false,
				needs_results: body.needs_results ?? false,
				revision: stamp(),
			};
			state.dashboards = [...state.dashboards, created];
			return created;
		}),
		getWriteNetworkDashboardMockHandler(async ({ request, params }) => {
			const id = String(params.dashboard);
			await note(request, id);
			const held = find(id);
			guard(request, held);
			const body = (await request.json()) as DashboardWrite;
			unique(body.name, id);
			const written: Dashboard = {
				...held,
				name: body.name.trim(),
				cards: body.cards,
				needs_results: body.needs_results ?? held.needs_results,
				is_default:
					held.is_default &&
					JSON.stringify(held.cards) === JSON.stringify(body.cards),
				revision: stamp(),
			};
			state.dashboards = state.dashboards.map((each) =>
				each.id === id ? written : each,
			);
			return written;
		}),
		getDeleteNetworkDashboardMockHandler(async ({ request, params }) => {
			const id = String(params.dashboard);
			await note(request, id);
			guard(request, find(id));
			if (state.dashboards.length === 1)
				throw problem(422, "last-dashboard", "A network keeps one dashboard.");
			state.dashboards = state.dashboards.filter((each) => each.id !== id);
		}),
		getReorderNetworkDashboardsMockHandler(async ({ request }) => {
			await note(request);
			const { ids } = (await request.json()) as { ids: string[] };
			if (
				ids.length !== state.dashboards.length ||
				new Set(ids).size !== ids.length
			)
				throw problem(422, "validation-failed", "Name every dashboard once.");
			state.dashboards = ids.map(find);
			return { items: state.dashboards };
		}),
		getRestoreDefaultNetworkDashboardMockHandler(
			async ({ request, params }) => {
				const id = String(params.dashboard);
				await note(request, id);
				const held = find(id);
				const restored: Dashboard = {
					...held,
					cards: [...(held.needs_results ? RESULT_CARDS : INPUT_CARDS)],
					is_default: true,
					revision: stamp(),
				};
				state.dashboards = state.dashboards.map((each) =>
					each.id === id ? restored : each,
				);
				return restored;
			},
		),
	];
	return { state, handlers };
}
