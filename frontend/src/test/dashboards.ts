import type {
	StartingView,
	View,
	ViewPreset,
	ViewWrite,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getListFrameworkStartingViewsMockHandler,
	getListFrameworkViewPresetsMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getCreateNetworkViewMockHandler,
	getDeleteNetworkViewMockHandler,
	getGetNetworkViewMockHandler,
	getListNetworkViewsMockHandler,
	getReorderNetworkViewsMockHandler,
	getWriteNetworkViewMockHandler,
} from "@tz-ps-conductor/sdk/generated/views/views.msw";
import { HttpResponse } from "msw";
import { onTestFinished, vi } from "vitest";
import { SAVE_PAUSE } from "@/features/visualisation/constants";
import type {
	Card,
	CardContent,
	ChartCard,
	Dashboard,
	Formula,
	MetricCard,
} from "@/features/visualisation/model";
import { writeView } from "@/features/visualisation/saved-views";
import { readView } from "@/features/visualisation/views";

const EMISSIONS =
	"where(Generator.efficiency > 0, supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions)";

const VARIES =
	"max(Generator.p_max_pu, over=time) > min(Generator.p_max_pu, over=time)";

const AVAILABLE = "sum(Generator.p_max_pu * Generator.p_nom_opt, over=time)";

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
	type: ChartCard["type"],
	result: boolean,
	rest: Partial<ChartCard> = {},
): ChartPreset {
	return {
		id,
		title,
		card: {
			kind: "chart",
			cols: 12,
			rows: x === "time" ? 10 : 8,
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

interface ChartPreset {
	id: string;
	title: string;
	card: Extract<CardContent, { kind: "chart" }>;
}

/** The PyPSA charts as a preset adds them, with the size and type each was drawn at. */
export const CHART_PRESETS: readonly ChartPreset[] = [
	preset(
		"dispatch",
		"Dispatch over time by carrier",
		"Generator",
		plain("Generator.p"),
		"time",
		"stacked-area",
		true,
		{ colour: "carrier" },
	),
	preset(
		"storage-dispatch",
		"Storage dispatch over time by carrier",
		"StorageUnit",
		plain("StorageUnit.p"),
		"time",
		"stacked-area",
		true,
		{ colour: "carrier" },
	),
	preset(
		"generation-share",
		"Generation share by carrier",
		"Generator",
		measure("supply"),
		"carrier",
		"treemap",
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
		"area",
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
		{ colour: "carrier", aggregate: "mean" },
	),
	preset(
		"line-capacity",
		"Line capacity",
		"Line",
		plain("Line.s_nom"),
		"component",
		"bar",
		false,
		{ colour: "type" },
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
	preset(
		"input-investment-cost",
		"Planned investment cost by carrier",
		"Generator",
		{
			id: "calculated:input-investment-cost",
			name: "Planned investment cost",
			expression: "Generator.capital_cost * Generator.p_nom",
			unit: "currency",
		},
		"carrier",
		"column",
		false,
	),
	preset(
		"generation-by-bus",
		"Generation by bus and carrier",
		"Generator",
		plain("Generator.p"),
		"time",
		"stacked-area",
		true,
		{ colour: "carrier", facet: "bus" },
	),
	preset(
		"demand-by-bus",
		"Demand by bus over time",
		"Load",
		plain("Load.p_set"),
		"time",
		"stacked-area",
		false,
		{ colour: "bus" },
	),
	preset(
		"capture-price",
		"Uncurtailed capture price by bus and carrier",
		"Generator",
		{
			id: "calculated:capture-price",
			name: "Capture price",
			expression: `where(${VARIES}, where(${AVAILABLE} > 0, sum(Generator.bus.marginal_price * Generator.p_max_pu * Generator.p_nom_opt, over=time) / ${AVAILABLE}))`,
			unit: "currency/MWh",
		},
		"bus",
		"column",
		true,
		{ facet: "carrier", aggregate: "mean" },
	),
	preset(
		"curtailment-by-bus",
		"Average curtailment by bus",
		"Generator",
		{
			id: "calculated:curtailment-by-bus",
			name: "Curtailed power",
			expression: `mean(where(${VARIES}, Generator.p_max_pu * Generator.p_nom_opt - Generator.p), over=time)`,
			unit: "MW",
		},
		"bus",
		"column",
		true,
		{ facet: "carrier" },
	),
	...(["line", "link"] as const).map((type) => {
		const name = type === "line" ? "Line" : "Link";
		return preset(
			`${type}-energy-flow`,
			`Energy flow per ${type}`,
			name,
			{
				id: `calculated:${type}-energy-flow`,
				name: "Energy flow",
				expression: `sum(${name}.p0, over=time)`,
				unit: "MWh",
			},
			"component",
			"bar",
			true,
		);
	}),
	preset(
		"line-flows",
		"Line flows over time",
		"Line",
		plain("Line.p0"),
		"time",
		"line",
		true,
		{ colour: "component" },
	),
	preset(
		"price-spread-by-bus",
		"Price spread by bus",
		"Bus",
		{
			id: "calculated:price-spread-by-bus",
			name: "Price spread",
			expression:
				"max(Bus.marginal_price, over=time) - min(Bus.marginal_price, over=time)",
			unit: "currency/MWh",
		},
		"component",
		"column",
		true,
		{ aggregate: "mean" },
	),
];

/** The PyPSA metrics as a preset adds them. */
export const METRIC_PRESETS: readonly {
	id: string;
	title: string;
	card: Extract<CardContent, { kind: "metric" }>;
}[] = [
	["co2", "CO₂", "Generator", EMISSIONS, "calculated:total-emissions", "t"],
	[
		"total-curtailment",
		"Total curtailment",
		"Generator",
		"curtailment(Generator)",
		"calculated:total-curtailment",
		"MWh",
	],
	[
		"peak-line-loading",
		"Peak line loading",
		"Line",
		"100 * max(where(Line.s_nom_opt > 0, abs(Line.p0) / Line.s_nom_opt))",
		"calculated:peak-line-loading",
		"%",
	],
	[
		"total-capacity",
		"Installed capacity",
		"Generator",
		"sum(Generator.p_nom)",
		"calculated:total-capacity",
		"MW",
	],
	[
		"total-optimal-capacity",
		"Optimal capacity",
		"Generator",
		"sum(Generator.p_nom_opt)",
		"calculated:total-optimal-capacity",
		"MW",
	],
	[
		"total-storage-energy",
		"Storage energy",
		"StorageUnit",
		"sum(StorageUnit.p_nom * StorageUnit.max_hours)",
		"calculated:total-storage-energy",
		"MWh",
	],
	[
		"total-line-capacity",
		"Line capacity",
		"Line",
		"sum(Line.s_nom)",
		"calculated:total-line-capacity",
		"MVA",
		"Line capacity",
	],
	[
		"peak-demand",
		"Peak demand",
		"Load",
		"max(sum(Load.p_set, over=components))",
		"calculated:peak-demand",
		"MW",
	],
].map(
	([
		id = "",
		title = "",
		component_type = "",
		expression = "",
		formula = "",
		unit = "",
		label = title,
	]) => ({
		id,
		title,
		card: {
			kind: "metric",
			cols: 3,
			rows: 2,
			label,
			source: {
				kind: "formula",
				component_type,
				value: { id: formula, name: label, expression, unit },
				aggregate: "sum",
				filter: null,
			},
			trend: false,
		},
	}),
);

const column = (
	id: string,
	name: string,
	expression: string,
	unit: string | null = null,
): Formula => ({ id: `calculated:${id}`, name, expression, unit });

/** The PyPSA tables as a preset adds them. */
export const TABLE_PRESETS: readonly {
	id: string;
	title: string;
	card: Extract<CardContent, { kind: "table" }>;
}[] = (
	[
		[
			"generator-assumptions",
			"Generator assumptions by carrier",
			"Generator",
			[
				column("marginal-cost", "Marginal cost", "Generator.marginal_cost"),
				column("capital-cost", "Capital cost", "Generator.capital_cost"),
				column("efficiency", "Efficiency", "Generator.efficiency"),
			],
			"mean",
		],
		[
			"storage-by-carrier",
			"Storage by carrier",
			"StorageUnit",
			[
				column("storage-power", "Power", "StorageUnit.p_nom"),
				column(
					"storage-energy",
					"Energy",
					"StorageUnit.p_nom * StorageUnit.max_hours",
					"MWh",
				),
			],
		],
		[
			"generation-by-carrier",
			"Generation by carrier",
			"Generator",
			[
				column(
					"installed-capacity",
					"Installed capacity",
					"installed_capacity(Generator)",
				),
				column(
					"optimal-capacity",
					"Optimal capacity",
					"optimal_capacity(Generator)",
				),
				column("supply", "Supply", "supply(Generator)"),
				column("curtailment", "Curtailment", "curtailment(Generator)"),
			],
		],
		[
			"cost-by-carrier",
			"Cost by carrier",
			"Generator",
			[
				column("investment", "Investment", "capex(Generator)"),
				column("operating", "Operating", "opex(Generator)"),
				column(
					"total-cost",
					"Total",
					"capex(Generator) + sum(opex(Generator), over=time)",
					"currency",
				),
			],
		],
	] as const
).map(([id, title, component_type, columns, aggregate]) => ({
	id,
	title,
	card: {
		kind: "table",
		cols: 12,
		rows: 7,
		title: null,
		component_type,
		group_by: "carrier",
		columns: [...columns],
		sort: null,
		total: false,
		filter: null,
		...(aggregate && { aggregate }),
	},
}));

/** The PyPSA presets as the backend declares them. */
export const PRESETS: readonly ViewPreset[] = [
	...CHART_PRESETS.map(({ id, title, card }) => ({
		id,
		title,
		query: {
			component_type: card.component_type,
			expression: card.value?.expression ?? "",
			group_by: [card.x, card.colour, card.facet].filter(
				(key): key is string => key !== null,
			),
			aggregate: card.aggregate,
		},
	})),
	...METRIC_PRESETS.map(({ id, title, card }) => ({
		id,
		title,
		query: {
			component_type:
				card.source.kind === "formula" ? card.source.component_type : null,
			expression:
				card.source.kind === "formula" ? card.source.value.expression : "",
			group_by: [],
			aggregate: "sum" as const,
		},
	})),
	...TABLE_PRESETS.map(({ id, title, card }) => ({
		id,
		title,
		query: {
			component_type: card.component_type,
			expressions: card.columns.map(({ expression }) => expression),
			group_by: [card.group_by],
			aggregate: card.aggregate ?? ("sum" as const),
		},
	})),
];

/** A chart card made from a preset, as the default dashboard holds it. */
export function presetCard(
	id: string,
	change: Partial<ChartCard> = {},
): ChartCard {
	const found = CHART_PRESETS.find((each) => each.id === id);
	if (!found) throw new Error(`no chart preset ${id}`);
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

export const DEFAULT_CARDS: readonly Card[] = CHART_PRESETS.map(({ id }) =>
	presetCard(id),
);

function placed(id: string, drawn: Partial<Card>): Card {
	const found = [...CHART_PRESETS, ...METRIC_PRESETS, ...TABLE_PRESETS].find(
		(each) => each.id === id,
	);
	if (!found) throw new Error(`no preset ${id}`);
	return { ...found.card, ...drawn, id } as Card;
}

/** The presets that read the network's inputs. */
export const INPUT_CARDS = DEFAULT_CARDS.filter(
	(card) => card.kind === "chart" && !card.result,
);

/** The presets that read a solve's results. */
export const RESULT_CARDS = DEFAULT_CARDS.filter(
	(card) => card.kind === "chart" && card.result,
);

/** The cards a PyPSA network's Overview starts with. */
export const OVERVIEW_CARDS: Card[] = [
	placed("total-capacity", { label: "Total system capacity", cols: 6 }),
	placed("peak-demand", { label: "Peak load", cols: 6 }),
	placed("demand", {}),
	placed("installed-capacity", {}),
	placed("capacity-by-bus", {}),
	placed("input-investment-cost", { cols: 6, rows: 8 }),
	placed("marginal-cost", { cols: 6, rows: 8 }),
	placed("line-capacity", {}),
	placed("link-capacity", {}),
	placed("availability", { resolution: "as-modelled" }),
];

/** The cards a PyPSA network's Results starts with. */
export const RESULTS_CARDS: Card[] = [
	placed("total-optimal-capacity", { label: "Total system capacity", cols: 4 }),
	placed("peak-demand", { label: "Peak load", cols: 4 }),
	{ ...OBJECTIVE_CARD, cols: 4 },
	placed("nodal-prices", {}),
	placed("demand", {}),
	placed("dispatch", {}),
	placed("storage-dispatch", {}),
	placed("generation-share", {}),
	placed("installed-capacity", {}),
	placed("capacity-by-bus", {}),
	placed("input-investment-cost", { cols: 6, rows: 8 }),
	placed("curtailment", { cols: 6, rows: 8 }),
	placed("curtailment-by-bus", {}),
	placed("availability", { resolution: "as-modelled" }),
	placed("line-energy-flow", { cols: 6, rows: 8 }),
	placed("line-loading", { cols: 6, rows: 8 }),
	placed("line-flows", {}),
	placed("link-energy-flow", {}),
];

/** The starting views the API answers for a PyPSA network. */
export const STARTING_VIEWS: StartingView[] = [
	writeView(
		{
			name: "Overview",
			needs_results: false,
			layout: "default",
			cards: OVERVIEW_CARDS,
		},
		[],
	),
	writeView(
		{
			name: "Results",
			needs_results: true,
			layout: "results",
			cards: RESULTS_CARDS,
		},
		[],
	),
];

/** Every preset on one dashboard, for a test of the cards rather than the dashboards. */
export const ALL_ON_ONE = [
	{ id: "default", name: "Overview", cards: [...DEFAULT_CARDS] },
];

/** The two dashboards a PyPSA network starts with. */
export const DEFAULT_DASHBOARDS = [
	{
		id: "default",
		name: "Overview",
		cards: [...INPUT_CARDS],
		layout: "default",
	},
	{
		id: "results",
		name: "Results",
		cards: [...RESULT_CARDS],
		needs_results: true,
		layout: "results",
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
	/** A view's name and cards as the dashboards read them, or the body as sent. */
	body?: unknown;
	ifMatch: string | null;
}

type Stored = Pick<Dashboard, "id" | "name" | "cards"> &
	Partial<Pick<Dashboard, "needs_results" | "layout">>;

const viewOf = (dashboard: Dashboard): View => ({
	id: dashboard.id,
	revision: dashboard.revision,
	...writeView(dashboard, []),
});

/** What a view body asks for, as the tests compare it: its layout only where it has one. */
const askedFor = (body: ViewWrite) => {
	const { name, needs_results, layout, cards } = readView({
		id: "",
		revision: "",
		...body,
	});
	return { name, cards, needs_results, ...(layout !== null && { layout }) };
};

/**
 * A network's views as the server keeps them, read and written as dashboards: the
 * two a PyPSA network starts with until `items` is given, an empty list for a network
 * that has saved none, revisions that move on each write, and the refusals the contract
 * names. `requests` holds each write as it arrived. `hold` stops the next write of a
 * method until it is let go; `refuse` answers one, after `skip` more, with a status.
 */
export function dashboardsServer(
	items: readonly Stored[] = DEFAULT_DASHBOARDS,
) {
	let revision = 0;
	let made = 0;
	const stamp = () => `r${++revision}`;
	const state = {
		dashboards: items.map(
			(each): Dashboard => ({
				needs_results: false,
				layout: null,
				...each,
				revision: stamp(),
			}),
		),
		requests: [] as DashboardRequest[],
		/** Each write's body exactly as sent. */
		sent: [] as unknown[],
	};
	const find = (id: string) => {
		const found = state.dashboards.find((each) => each.id === id);
		if (!found) throw problem(404, "view-not-found", "No such view.");
		return found;
	};
	const guard = (request: Request, held: Dashboard) => {
		const sent = request.headers.get("if-match");
		if (sent !== null && sent !== `"${held.revision}"`)
			throw problem(
				412,
				"precondition-failed",
				"The view changed since it was read.",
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
			throw problem(409, "view-exists", "Another view has this name.");
	};
	const holds: {
		method: string;
		arrive: () => void;
		released: Promise<void>;
	}[] = [];
	const refusals: { method: string; status: number; skip: number }[] = [];
	const hold = (method: string) => {
		let arrive = () => {};
		let release = () => {};
		const arrived = new Promise<void>((resolve) => {
			arrive = resolve;
		});
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		holds.push({ method, arrive, released });
		return { arrived, release };
	};
	const refuse = (method: string, status: number, skip = 0) => {
		refusals.push({ method, status, skip });
	};
	const pass = async (method: string) => {
		const held = holds.findIndex((each) => each.method === method);
		if (held >= 0) {
			const [gate] = holds.splice(held, 1);
			gate?.arrive();
			await gate?.released;
		}
		const refusal = refusals.find((each) => each.method === method);
		if (refusal === undefined) return;
		if (refusal.skip-- > 0) return;
		refusals.splice(refusals.indexOf(refusal), 1);
		throw problem(refusal.status, "unavailable", "The store is away.");
	};
	const note = async (request: Request, dashboard?: string) => {
		const text = await request.clone().text();
		const body = text === "" ? undefined : JSON.parse(text);
		state.sent.push(body);
		state.requests.push({
			method: request.method,
			dashboard,
			body: body?.panels ? askedFor(body) : body,
			ifMatch: request.headers.get("if-match"),
		});
	};
	const handlers = [
		getListFrameworkViewPresetsMockHandler(({ params }) => ({
			items:
				String(params.framework).toLowerCase() === "pypsa" ? [...PRESETS] : [],
		})),
		getListFrameworkStartingViewsMockHandler(({ params }) => ({
			items:
				String(params.framework).toLowerCase() === "pypsa"
					? [...STARTING_VIEWS]
					: [],
		})),
		getListNetworkViewsMockHandler(() => ({
			items: state.dashboards.map(viewOf),
			total: state.dashboards.length,
		})),
		getGetNetworkViewMockHandler(async ({ params }) => {
			await pass("GET");
			return viewOf(find(String(params.view)));
		}),
		getCreateNetworkViewMockHandler(async ({ request }) => {
			await note(request);
			await pass("POST");
			const body = (await request.json()) as ViewWrite;
			if (state.dashboards.length >= 12)
				throw problem(422, "too-many-views", "A network holds 12.");
			unique(body.name);
			const created = readView({
				...body,
				id: `d${++made}`,
				name: body.name.trim(),
				revision: stamp(),
			});
			state.dashboards = [...state.dashboards, created];
			return viewOf(created);
		}),
		getWriteNetworkViewMockHandler(async ({ request, params }) => {
			const id = String(params.view);
			await note(request, id);
			await pass("PUT");
			const body = (await request.json()) as ViewWrite;
			// No await from here on, so two writes on one revision cannot both pass.
			guard(request, find(id));
			unique(body.name, id);
			const written = readView({
				...body,
				id,
				name: body.name.trim(),
				revision: stamp(),
			});
			state.dashboards = state.dashboards.map((each) =>
				each.id === id ? written : each,
			);
			return viewOf(written);
		}),
		getDeleteNetworkViewMockHandler(async ({ request, params }) => {
			const id = String(params.view);
			await note(request, id);
			await pass("DELETE");
			guard(request, find(id));
			if (state.dashboards.length === 1)
				throw problem(422, "last-view", "A network keeps one view.");
			state.dashboards = state.dashboards.filter((each) => each.id !== id);
		}),
		getReorderNetworkViewsMockHandler(async ({ request }) => {
			await note(request);
			await pass("REORDER");
			const { ids } = (await request.json()) as { ids: string[] };
			if (
				ids.length !== state.dashboards.length ||
				new Set(ids).size !== ids.length
			)
				throw problem(422, "validation-failed", "Name every view once.");
			state.dashboards = ids.map(find);
			return {
				items: state.dashboards.map(viewOf),
				total: state.dashboards.length,
			};
		}),
	];
	return { state, handlers, hold, refuse };
}

/**
 * Holds every save pause until the returned call ends them, however long the test takes.
 * A faked clock would also stop the timers the testing library waits on.
 */
export function holdSavePauses() {
	const { setTimeout: set, clearTimeout: clear } = globalThis;
	const pending = new Map<unknown, () => void>();
	const setSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
		run: (...args: unknown[]) => void,
		ms?: number,
		...args: unknown[]
	) => {
		// Node's own timers, such as undici's, pass their state as these arguments.
		if (ms !== SAVE_PAUSE) return set(run, ms, ...args);
		const handle = set(() => {}, 2 ** 30);
		pending.set(handle, () => run(...args));
		return handle;
	}) as typeof setTimeout);
	const clearSpy = vi
		.spyOn(globalThis, "clearTimeout")
		.mockImplementation((handle) => {
			pending.delete(handle);
			clear(handle);
		});
	const end = () => {
		setSpy.mockRestore();
		clearSpy.mockRestore();
		for (const [handle, run] of pending) {
			clear(handle as ReturnType<typeof setTimeout>);
			run();
		}
		pending.clear();
	};
	onTestFinished(end);
	return end;
}
