import type {
	ComponentTypeDescription,
	FilterCondition,
	GroupedValues,
	Network,
	ValueQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getCheckNetworkDerivedValuesMockHandler,
	getGetNetworkResponseMock,
	getPreviewNetworkExpressionMockHandler,
	getQueryNetworkValuesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkComponentTypeResponseMock } from "@tz-ps-conductor/sdk/generated/registry/registry.faker";
import { HttpResponse } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import { AddCardMenu } from "@/features/visualisation/add-card-menu";
import type { CustomiseCatalogue } from "@/features/visualisation/customise";
import { MapCard } from "@/features/visualisation/map-card";
import { MapSettings } from "@/features/visualisation/map-settings";
import {
	BRANCH_VIEWS,
	type BranchView,
	type BusView,
	type MapCard as MapCardContent,
} from "@/features/visualisation/model";
import { useLinkedMaps } from "@/features/visualisation/use-linked-map";
import { PageFilterContext } from "@/features/visualisation/use-page-filter";
import { CALLIOPE, field, PYPSA } from "@/test/components";
import { fireMapEvent, mapDouble } from "@/test/maplibre";
import { mapHandlers, networkMap } from "@/test/network-map";
import {
	act,
	renderWithQuery,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

// L and K as the issue writes them.
const LINE_LOADING =
	"where(Line.s_nom_opt * Line.s_max_pu > 0, abs(Line.p0) / (Line.s_nom_opt * Line.s_max_pu))";
const LINK_LOADING =
	"where(Link.p0 >= 0, where(Link.p_nom_opt * Link.p_max_pu > 0, Link.p0 / (Link.p_nom_opt * Link.p_max_pu)), where(Link.p_nom_opt * Link.p_min_pu < 0, Link.p0 / (Link.p_nom_opt * Link.p_min_pu)))";

// Two weeks of hours: a card opens on the first.
const HOURS = Array.from(
	{ length: 24 * 14 },
	(_, hour) =>
		`2013-01-${String(1 + Math.floor(hour / 24)).padStart(2, "0")}T${String(hour % 24).padStart(2, "0")}:00`,
);

const NAMES: Record<string, string[]> = {
	Line: ["1", "2"],
	Link: ["dc"],
	Bus: ["a", "b", "c"],
};

const MAP = networkMap({
	buses: [
		{ name: "a", x: 1, y: 50 },
		{ name: "b", x: 3, y: 50 },
		{ name: "c", x: 5, y: 50 },
	],
	lines: [
		{ name: "1", bus0: "a", bus1: "b", s_nom: 100, length: 120 },
		{ name: "2", bus0: "b", bus1: "c", s_nom: 100 },
	],
	links: [{ name: "dc", bus0: "a", bus1: "c", p_nom: 50 }],
	generators: [
		{ name: "g1", bus: "a", p_nom: 10 },
		{ name: "g2", bus: "a", p_nom: 20 },
	],
});

let network: Network;
let bodies: ValueQuery[];
let still: Set<string>;
let refuse: (body: ValueQuery) => Response | undefined;

const describeType = (
	component_type: string,
	fields: ReturnType<typeof field>[],
): ComponentTypeDescription => ({
	...getGetFrameworkComponentTypeResponseMock(),
	component_type,
	fields,
});

const catalogue = (framework = PYPSA): CustomiseCatalogue => ({
	types: framework,
	framework,
	descriptions: [
		describeType("Line", [
			field("s_nom"),
			field("p0", { series: "optional", pairedInput: null }),
		]),
		describeType("Link", [
			field("p_nom"),
			field("p0", { series: "optional", pairedInput: null }),
		]),
		describeType("Bus", [
			field("marginal_price", {
				unit: "currency/MWh",
				series: "optional",
				pairedInput: null,
			}),
		]),
		describeType("Generator", [
			field("bus", { value_type: "string" }),
			field("p_nom"),
		]),
		describeType("Load", [
			field("bus", { value_type: "string" }),
			field("p_set", { series: "optional" }),
		]),
	],
	referenced: [],
	measures: [],
	builtIns: new Set(),
	presets: [],
});

// Each line, link or bus answers its own number, rising by one each step.
function answer(body: ValueQuery): GroupedValues {
	const [first, by] = body.group_by ?? [];
	const overTime = first === "time";
	const type = /\bLine\./.test(body.expression ?? "")
		? "Line"
		: /\bLink\./.test(body.expression ?? "")
			? "Link"
			: "Bus";
	const names = (overTime ? by : first) === "bus" ? NAMES.Bus : NAMES[type];
	const offset = body.time?.offset ?? 0;
	const limit = body.time?.limit ?? HOURS.length;
	const starts =
		body.time?.bucket_starts ??
		Array.from({ length: limit }, (_, at) => offset + at);
	const signed = !(body.expression ?? "").startsWith("sum(abs(");
	const base = (at: number) =>
		type === "Link" ? (signed ? -0.5 : 0.5) : 0.2 + at / 10;
	return {
		version_id: "v8",
		results_run_id: "run-1",
		expression: body.expression ?? "",
		unit: null,
		varies_over_time: !still.has(body.expression ?? ""),
		component_types: [type],
		aggregate: body.aggregate ?? "sum",
		time: overTime ? { offset, limit, reduced_by: "mean", starts } : null,
		keys: [
			{
				by: (overTime ? by : first) ?? "component",
				values: names ?? [],
				total: names?.length ?? 0,
				has_other: false,
			},
		],
		series: overTime
			? (names ?? []).map((_, at) => ({
					groups: [at],
					values: starts.map((_, step) => base(at) + step / 100),
					negative: null,
				}))
			: [
					{
						groups: [],
						values: (names ?? []).map((_, at) => base(at)),
						negative: null,
					},
				],
		ignored_page_keys: [],
		columns: [],
	};
}

beforeEach(() => {
	network = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		version_id: "v8",
		results_run_id: "run-1",
		timesteps: HOURS,
		component_counts: { buses: 3, lines: 2, links: 1, generators: 2, loads: 0 },
	});
	bodies = [];
	still = new Set();
	refuse = () => undefined;
	server.use(
		...mapHandlers(MAP),
		getQueryNetworkValuesMockHandler(async ({ request }) => {
			const body = (await request.clone().json()) as ValueQuery;
			bodies.push(body);
			const refused = refuse(body);
			if (refused) throw refused;
			return answer(body);
		}),
	);
});

const map = (over: Partial<MapCardContent> = {}): MapCardContent => ({
	kind: "map",
	id: "map",
	cols: 12,
	rows: 14,
	title: null,
	branches: null,
	buses: null,
	...over,
});

function show(
	card: MapCardContent,
	pageWindow = null as { offset: number; length: number } | null,
	onEdit?: () => void,
) {
	return renderWithQuery(
		<PageFilterContext value={{ conditions: [], window: pageWindow }}>
			<MapCard
				network={network}
				card={card}
				catalogue={catalogue()}
				onEdit={onEdit}
			/>
		</PageFilterContext>,
	);
}

const sent = (expression: string) =>
	bodies.filter((body) => body.expression === expression);

// Leaves out the zoom strip's read over the whole period.
const inWindow = (expression: string) =>
	sent(expression).filter(({ time }) => time?.limit !== HOURS.length);

describe("each map view reads the issue's expressions, grouped as it plays or not", () => {
	const views: [BranchView | BusView, string, string[]][] = [
		["power-flow", LINE_LOADING, ["time", "component"]],
		["peak-loading", `max(${LINE_LOADING}, over=time)`, ["component"]],
		["average-loading", `mean(${LINK_LOADING}, over=time)`, ["component"]],
		[
			"hours-at-limit",
			`sum(where(${LINE_LOADING} >= 0.99, 1, 0), over=time)`,
			["component"],
		],
		["energy-moved", "sum(abs(Link.p0), over=time)", ["component"]],
		["capacity-added", "Line.s_nom_opt - Line.s_nom", ["component"]],
		["price", "Bus.marginal_price", ["time", "component"]],
		["average-price", "mean(Bus.marginal_price, over=time)", ["component"]],
		["net-import-export", "Bus.p", ["time", "component"]],
		["generation", "Generator.p", ["time", "bus"]],
		["installed-capacity", "Generator.p_nom_opt", ["bus"]],
		["storage-level", "StorageUnit.state_of_charge", ["time", "bus"]],
	];
	test.each(views)("%s", async (view, expression, groupBy) => {
		// Arrange
		const branch = (BRANCH_VIEWS as readonly string[]).includes(view);
		const type =
			view === "generation" || view === "installed-capacity"
				? "Generator"
				: view === "storage-level"
					? "StorageUnit"
					: "Bus";

		// Act
		show(
			map(
				branch
					? { branches: { view: view as BranchView } }
					: {
							buses: {
								component_type: type,
								value: { view: view as BusView },
								aggregate: type === "Bus" ? null : "sum",
							},
						},
			),
		);

		// Assert
		await waitFor(() => expect(sent(expression)).not.toHaveLength(0));
		expect(sent(expression)[0]).toMatchObject({
			group_by: groupBy,
			time: { offset: 0, limit: 168 },
			...(groupBy.includes("bus") && { aggregate: "sum" }),
		});
	});
});

test("power flow reads loading and flow for lines and links, each once for the window", async () => {
	// Act
	show(map({ branches: { view: "power-flow" } }));

	// Assert
	await screen.findByRole("button", { name: "Play" });
	for (const expression of [LINE_LOADING, LINK_LOADING, "Line.p0", "Link.p0"])
		expect(inWindow(expression)).toHaveLength(1);
});

test("power flow on a network of links only reads no line", async () => {
	// Arrange
	server.use(
		...mapHandlers(
			networkMap({
				buses: [
					{ name: "a", x: 1, y: 50 },
					{ name: "c", x: 5, y: 50 },
				],
				links: [{ name: "dc", bus0: "a", bus1: "c", p_nom: 50 }],
			}),
		),
	);

	// Act
	show(map({ branches: { view: "power-flow" } }));

	// Assert
	await screen.findByRole("button", { name: "Play" });
	expect(inWindow(LINK_LOADING)).toHaveLength(1);
	expect(
		bodies.filter(({ expression }) => expression?.includes("Line.")),
	).toEqual([]);
});

test("a view that plays shows the timeline at the window's first step, paused", async () => {
	// Act
	show(map({ branches: { view: "power-flow" } }));

	// Assert
	expect(await screen.findByRole("button", { name: "Play" })).toBeVisible();
	expect(
		screen.getByRole("slider", { name: "Time shown on the map" }),
	).toHaveValue("0");
	expect(screen.getByText("1 Jan 2013, 00:00")).toBeVisible();
	expect(screen.getByText(/hourly, 168 steps/)).toBeVisible();
});

test("a still view hides the timeline and says why", async () => {
	// Act
	show(map({ branches: { view: "peak-loading" } }));

	// Assert
	expect(
		await screen.findByText(
			/Nothing shown varies over time, so there is no timeline/,
		),
	).toBeVisible();
	expect(screen.queryByRole("button", { name: "Play" })).toBeNull();
});

test("a still answer colours over its range, which the legend gives", async () => {
	// Act
	show(map({ branches: { view: "energy-moved" } }));

	// Assert: lines answer 0.2 and 0.3, the link 0.5
	expect(await screen.findByText("0.2 MWh")).toBeVisible();
	expect(screen.getByText("0.5 MWh")).toBeVisible();
});

test("a network that could not be read offers to try again", async () => {
	// Arrange
	let failing = true;
	server.use(
		...mapHandlers(() => {
			if (failing) throw HttpResponse.json({}, { status: 500 });
			return MAP;
		}),
	);
	show(map({ branches: { view: "energy-moved" } }));
	const retry = await screen.findByRole("button", { name: "Try again" });
	failing = false;

	// Act
	await userEvent.click(retry);

	// Assert
	expect(await screen.findByText("0.5 MWh")).toBeVisible();
});

test("a new page filter does not hold the old filter's answer while its own loads", async () => {
	// Arrange
	const card = map({ branches: { view: "energy-moved" } });
	const under = (conditions: FilterCondition[]) => (
		<PageFilterContext value={{ conditions, window: null }}>
			<MapCard network={network} card={card} catalogue={catalogue()} />
		</PageFilterContext>
	);
	const { rerender } = renderWithQuery(under([]));
	expect(await screen.findByText("0.5 MWh")).toBeVisible();
	server.use(getQueryNetworkValuesMockHandler(() => new Promise(() => {})));

	// Act
	rerender(under([{ key: "carrier", operator: "in", values: ["gas"] }]));

	// Assert
	await waitFor(() => expect(screen.queryByText("0.5 MWh")).toBeNull());
});

test("no capacity added reads in the layer's own unit", async () => {
	// Arrange
	server.use(
		getQueryNetworkValuesMockHandler(async ({ request }) => {
			const held = answer((await request.clone().json()) as ValueQuery);
			return {
				...held,
				series: held.series.map((series) => ({
					...series,
					values: series.values.map(() => 0),
				})),
			};
		}),
	);

	// Act
	show(map({ branches: { view: "capacity-added" } }));

	// Assert
	expect(
		await screen.findByText("All 0 MVA / MW: the solve added no capacity"),
	).toBeVisible();
});

test("the busiest branch named under the card zooms the map to it", async () => {
	// Arrange
	show(map({ branches: { view: "power-flow" } }));
	const busiest = await screen.findByRole("button", { name: /^Busiest now:/ });
	await waitFor(() => expect(mapDouble.mounts).toBeGreaterThan(0));
	mapDouble.ref.fitBounds.mockClear();

	// Act
	await userEvent.click(busiest);

	// Assert
	expect(mapDouble.ref.fitBounds).toHaveBeenCalled();
});

test("the flow dots stand still while paused and move while playing", async () => {
	// Arrange
	show(map({ branches: { view: "power-flow" } }));
	await screen.findByRole("button", { name: "Play" });
	await waitFor(() =>
		expect(mapDouble.layers.get("flow-dots-forward")).toBeDefined(),
	);
	const moved = () =>
		mapDouble.instance.setPaintProperty.mock.calls.filter(
			([id]) => id === "flow-dots-forward",
		);
	// Long enough for paused dots to have stepped, were they moving.
	await new Promise((resolve) => setTimeout(resolve, 1000));
	expect(moved()).toHaveLength(0);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Play" }));

	// Assert
	await waitFor(() => expect(moved()).not.toHaveLength(0));
});

test("playing steps the map on, and the next step shows its time", async () => {
	// Arrange
	show(map({ branches: { view: "power-flow" } }));
	await screen.findByRole("button", { name: "Play" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Next step" }));

	// Assert
	expect(screen.getByText("1 Jan 2013, 01:00")).toBeVisible();
	expect(screen.getByRole("button", { name: "Previous step" })).toBeEnabled();
});

test("a page window is the card's window", async () => {
	// Act
	show(map({ branches: { view: "power-flow" } }), { offset: 24, length: 48 });

	// Assert
	await waitFor(() => expect(sent(LINE_LOADING)).not.toHaveLength(0));
	expect(sent(LINE_LOADING)[0]?.time).toEqual({ offset: 24, limit: 48 });
});

test("a page window over the whole period opens on the first week", async () => {
	// Act
	show(map({ branches: { view: "power-flow" } }), {
		offset: 0,
		length: HOURS.length,
	});

	// Assert
	await waitFor(() => expect(sent(LINE_LOADING)).not.toHaveLength(0));
	expect(sent(LINE_LOADING)[0]?.time).toEqual({ offset: 0, limit: 168 });
});

test("a new page window replaces the window the card read", async () => {
	// Arrange
	const card = map({ branches: { view: "peak-loading" } });
	const { rerender } = show(card);
	await waitFor(() => expect(bodies).not.toHaveLength(0));

	// Act
	rerender(
		<PageFilterContext
			value={{ conditions: [], window: { offset: 48, length: 24 } }}
		>
			<MapCard network={network} card={card} catalogue={catalogue()} />
		</PageFilterContext>,
	);

	// Assert
	await waitFor(() =>
		expect(sent(`max(${LINE_LOADING}, over=time)`).at(-1)?.time).toEqual({
			offset: 48,
			limit: 24,
		}),
	);
});

test("a read that would pass the answer cap steps to daily means", async () => {
	// Arrange: 5,000 lines in the map's own data × 168 hours is over 200,000 numbers
	server.use(
		...mapHandlers(
			networkMap({
				buses: [
					{ name: "a", x: 1, y: 50 },
					{ name: "b", x: 3, y: 50 },
				],
				lines: Array.from({ length: 5_000 }, (_, at) => ({
					name: `l${at}`,
					bus0: "a",
					bus1: "b",
					s_nom: 100,
				})),
			}),
		),
	);

	// Act
	show(map({ branches: { view: "power-flow" } }));

	// Assert
	await waitFor(() => expect(sent(LINE_LOADING)).not.toHaveLength(0));
	expect(sent(LINE_LOADING)[0]).toMatchObject({
		over_time: "mean",
		time: {
			offset: 0,
			limit: 168,
			bucket_starts: [0, 24, 48, 72, 96, 120, 144],
		},
	});
	expect(await screen.findByText(/daily means, 7 steps/)).toBeVisible();
});

test("an answer refused as too large is read once more, a step coarser", async () => {
	// Arrange
	refuse = (body) =>
		body.group_by?.[0] === "time" && !body.time?.bucket_starts
			? problem(422, "/problems/query-too-large", "Too many values.")
			: undefined;

	// Act
	show(map({ branches: { view: "power-flow" } }));

	// Assert
	await waitFor(() =>
		expect(sent(LINE_LOADING).some((body) => body.time?.bucket_starts)).toBe(
			true,
		),
	);
	expect(await screen.findByRole("button", { name: "Play" })).toBeVisible();
});

test("a new window refused as too large holds the last frame while the coarser read loads", async () => {
	// Arrange
	const card = map({ branches: { view: "power-flow" } });
	const { rerender } = show(card, { offset: 0, length: 24 });
	expect(await screen.findByText(/hourly, 24 steps/)).toBeVisible();
	let release: (() => void) | undefined;
	const daily = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getQueryNetworkValuesMockHandler(async ({ request }) => {
			const body = (await request.clone().json()) as ValueQuery;
			bodies.push(body);
			if (body.group_by?.[0] === "time" && body.time?.offset === 48) {
				if (!body.time.bucket_starts)
					throw problem(422, "/problems/query-too-large", "Too many values.");
				await daily;
			}
			return answer(body);
		}),
	);

	// Act
	rerender(
		<PageFilterContext
			value={{ conditions: [], window: { offset: 48, length: 72 } }}
		>
			<MapCard network={network} card={card} catalogue={catalogue()} />
		</PageFilterContext>,
	);

	// Assert
	await waitFor(() =>
		expect(
			sent(LINE_LOADING).some(
				(body) => body.time?.offset === 48 && body.time.bucket_starts,
			),
		).toBe(true),
	);
	expect(screen.getByText(/hourly, 24 steps/)).toBeVisible();
	await act(async () => release?.());
	expect(await screen.findByText(/daily means, 3 steps/)).toBeVisible();
});

test("a read the server refuses as too large asks for a shorter window, with its detail", async () => {
	// Arrange
	refuse = () =>
		problem(
			422,
			"/problems/query-too-large",
			"This query reads 30,000,000 values.",
		);

	// Act
	show(map({ branches: { view: "peak-loading" } }));

	// Assert
	expect(await screen.findByText("Pick a shorter time window")).toBeVisible();
	expect(screen.getByText("This query reads 30,000,000 values.")).toBeVisible();
	expect(screen.getByRole("button", { name: "Pick dates…" })).toBeVisible();
});

test("a version with no results shows no results, offering what the page passes to solve", async () => {
	// Arrange
	network = { ...network, results_run_id: null };

	// Act
	renderWithQuery(
		<MapCard
			network={network}
			card={map({ branches: { view: "power-flow" } })}
			catalogue={catalogue()}
			solve={<button type="button">Solve</button>}
		/>,
	);

	// Assert
	expect(await screen.findByText("No results to show")).toBeVisible();
	expect(screen.getByRole("button", { name: "Solve" })).toBeVisible();
	expect(bodies).toEqual([]);
});

test("with one layer reading only inputs, that layer draws and the caption names what needs results", async () => {
	// Arrange
	network = { ...network, results_run_id: null };

	// Act
	show(
		map({
			branches: {
				formula: {
					id: "attribute:Line.s_nom",
					name: "S nom",
					expression: "Line.s_nom",
					unit: "MVA",
				},
			},
			buses: {
				component_type: "Bus",
				value: { view: "price" },
				aggregate: null,
			},
		}),
	);

	// Assert
	expect(
		await screen.findByText(
			"Price needs results. Solve the latest version to see results",
		),
	).toBeVisible();
	await waitFor(() => expect(sent("Line.s_nom")).toHaveLength(1));
});

test("a formula on one branch type reads that type alone", async () => {
	// Act
	show(
		map({
			branches: {
				formula: {
					id: "attribute:Line.s_nom",
					name: "S nom",
					expression: "Line.s_nom",
					unit: "MVA",
				},
			},
		}),
	);

	// Assert
	await waitFor(() => expect(sent("Line.s_nom")).toHaveLength(1));
	expect(sent("Line.s_nom")[0]?.group_by).toEqual(["component"]);
	expect(bodies.map(({ expression }) => expression)).toEqual(["Line.s_nom"]);
});

test("a view whose input may be a number reads by time only where its answer varies", async () => {
	// Arrange
	still.add("Load.p_set");

	// Act
	show(
		map({
			buses: {
				component_type: "Load",
				value: { view: "demand" },
				aggregate: "sum",
			},
		}),
	);

	// Assert
	await screen.findByText(/Nothing shown varies over time/);
	expect(sent("Load.p_set").map(({ group_by }) => group_by)).toEqual([["bus"]]);
});

test("a view whose input may be a number plays once its answer varies", async () => {
	// Act
	show(
		map({
			buses: {
				component_type: "Load",
				value: { view: "demand" },
				aggregate: "sum",
			},
		}),
	);

	// Assert
	expect(await screen.findByRole("button", { name: "Play" })).toBeVisible();
	expect(inWindow("Load.p_set").map(({ group_by }) => group_by)).toEqual([
		["bus"],
		["time", "bus"],
	]);
});

test("a card with no layer draws the network and asks for a view", async () => {
	// Act
	show(map());

	// Assert
	expect(
		await screen.findByText("Pick a view for lines and links, buses, or both"),
	).toBeVisible();
	expect(bodies).toEqual([]);
});

test("a framework with no buses has no map", async () => {
	// Act
	renderWithQuery(
		<MapCard
			network={{ ...network, framework: "calliope" }}
			card={map({ branches: { view: "power-flow" } })}
			catalogue={catalogue(CALLIOPE)}
		/>,
	);

	// Assert
	expect(
		await screen.findByText("Maps are for PyPSA networks only"),
	).toBeVisible();
});

test("a network with no buses says so", async () => {
	// Arrange
	network = { ...network, component_counts: { lines: 2 } };

	// Act
	show(map({ branches: { view: "power-flow" } }));

	// Assert
	expect(await screen.findByText("This network has no buses")).toBeVisible();
	expect(bodies).toEqual([]);
});

test("Add card shows Map turned off, with why, where the framework has no buses", async () => {
	// Arrange
	renderWithQuery(
		<AddCardMenu
			kinds={["chart", "map"]}
			refused={{ map: "Maps are for PyPSA networks only" }}
			onPick={() => {}}
		/>,
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add card" }));

	// Assert
	const item = await screen.findByRole("menuitem", { name: /Map/ });
	expect(item).toHaveAttribute("aria-disabled", "true");
	expect(item).toHaveTextContent("Maps are for PyPSA networks only");
});

function problem(status: number, type: string, detail: string) {
	return HttpResponse.json(
		{ type, title: "Refused", status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}

describe("the editor", () => {
	const settings = (
		card: MapCardContent,
		onChange = (_: MapCardContent) => {},
	) =>
		renderWithQuery(
			<MapSettings
				card={card}
				network={network}
				catalogue={catalogue()}
				onHide={() => {}}
				onChange={onChange}
			/>,
		);

	beforeEach(() => {
		server.use(
			getCheckNetworkDerivedValuesMockHandler({
				derived_values: [{ name: "formula", problems: [], unit: null }],
			}),
			getPreviewNetworkExpressionMockHandler({
				version_id: "v8",
				timesteps: [],
				matched: 0,
				components: [],
				value: null,
				problem: null,
			}),
		);
	});

	test("lines and links offer the map views first, then attributes of lines and links, and None", async () => {
		// Arrange
		settings(map());

		// Act
		await userEvent.click(screen.getAllByRole("combobox")[0] as HTMLElement);

		// Assert
		const options = (await screen.findAllByRole("option")).map(
			(option) => option.textContent,
		);
		expect(options.slice(0, 6)).toEqual([
			"Power flow",
			"Peak loading",
			"Average loading",
			"Hours at limit",
			"Energy moved",
			"Capacity added",
		]);
		expect(options).toContain("S nom (s_nom)");
		expect(options.at(-1)).toBe("None");
	});

	test("on an unsolved version a view is turned off with why", async () => {
		// Arrange
		network = { ...network, results_run_id: null };
		settings(map());

		// Act
		await userEvent.click(screen.getAllByRole("combobox")[0] as HTMLElement);

		// Assert
		const flow = await screen.findByRole("option", { name: /Power flow/ });
		expect(flow).toHaveAttribute("aria-disabled", "true");
		expect(flow).toHaveTextContent("Reads results; solve this version first");
	});

	test("picking a view sets the layer, and a component the bus layer with a sum", async () => {
		// Arrange
		const changes: MapCardContent[] = [];
		settings(map(), (card) => changes.push(card));

		// Act
		await userEvent.click(screen.getAllByRole("combobox")[0] as HTMLElement);
		await userEvent.click(
			await screen.findByRole("option", { name: "Power flow" }),
		);

		// Assert
		expect(changes.at(-1)?.branches).toEqual({ view: "power-flow" });
	});

	test("a custom statistic that calls a measure is offered, the measure itself is not", async () => {
		// Arrange
		network = {
			...network,
			derived_values: [
				{ name: "Doubled supply", expression: "supply(Line) * 2" },
			],
		};
		const supply = {
			name: "supply",
			arguments: ["component_type"],
			description: "",
			unit: "MWh",
			dimensions: ["components" as const, "time" as const],
			component_types: null,
		};
		renderWithQuery(
			<MapSettings
				card={map()}
				network={network}
				catalogue={{ ...catalogue(), measures: [supply] }}
				onHide={() => {}}
				onChange={() => {}}
			/>,
		);

		// Act
		await userEvent.click(screen.getAllByRole("combobox")[0] as HTMLElement);

		// Assert
		const options = (await screen.findAllByRole("option")).map(
			(option) => option.textContent,
		);
		expect(options).toContain("Doubled supply");
		expect(options.filter((option) => /^Supply/.test(option ?? ""))).toEqual(
			[],
		);
	});

	test("a formula on another type is refused for lines and links, naming the fix", async () => {
		// Arrange
		settings(map());
		await userEvent.click(screen.getAllByRole("combobox")[0] as HTMLElement);
		await userEvent.click(
			await screen.findByRole("button", { name: /Write a formula…/ }),
		);

		// Act
		await userEvent.type(
			screen.getByRole("textbox", { name: "Expression" }),
			"Generator.p_nom",
		);

		// Assert
		expect(
			await screen.findByText(
				"A lines and links layer draws a formula on Line or Link. This one reads Generator: pick Generators under Buses to show it at each bus.",
			),
		).toBeVisible();
		expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
	});

	test("a lines and links formula that reads another type besides is refused", async () => {
		// Arrange
		settings(map());
		await userEvent.click(screen.getAllByRole("combobox")[0] as HTMLElement);
		await userEvent.click(
			await screen.findByRole("button", { name: /Write a formula…/ }),
		);

		// Act
		await userEvent.type(
			screen.getByRole("textbox", { name: "Expression" }),
			"Line.s_nom + sum(Generator.p_nom)",
		);

		// Assert
		expect(
			await screen.findByText(
				"A lines and links layer draws a formula on Line or Link. This one reads Line, Generator.",
			),
		).toBeVisible();
	});

	test("a buses formula on another type is refused, naming the component it needs", async () => {
		// Arrange
		settings(map());
		await userEvent.click(screen.getAllByRole("combobox")[2] as HTMLElement);
		await userEvent.click(
			await screen.findByRole("button", { name: /Write a formula…/ }),
		);

		// Act
		await userEvent.type(
			screen.getByRole("textbox", { name: "Expression" }),
			"Generator.p_nom",
		);

		// Assert
		expect(
			await screen.findByText(
				"The buses layer draws a formula on Bus. This one reads Generator.",
			),
		).toBeVisible();
	});

	test("on an unsolved version Demand stays on offer", async () => {
		// Arrange
		network = { ...network, results_run_id: null };
		settings(map());

		// Act
		await userEvent.click(screen.getAllByRole("combobox")[1] as HTMLElement);
		await userEvent.click(
			await screen.findByRole("option", { name: /^Loads/ }),
		);
		await userEvent.click(screen.getAllByRole("combobox")[2] as HTMLElement);

		// Assert
		expect(
			await screen.findByRole("option", { name: "Demand" }),
		).not.toHaveAttribute("aria-disabled", "true");
	});

	test("a formula that adds every line into one number is refused", async () => {
		// Arrange
		settings(map());
		await userEvent.click(screen.getAllByRole("combobox")[0] as HTMLElement);
		await userEvent.click(
			await screen.findByRole("button", { name: /Write a formula…/ }),
		);

		// Act
		await userEvent.type(
			screen.getByRole("textbox", { name: "Expression" }),
			"sum(Line.s_nom)",
		);

		// Assert
		expect(
			await screen.findByText(
				"A map needs one value per line or link; this formula adds them into one number",
			),
		).toBeVisible();
	});
});

test("a branch the solve gave no capacity says so when hovered", async () => {
	// Arrange: line 2's rating answers 0
	const at = (expression: string, name: string) =>
		expression === "Line.s_nom_opt" && name === "2" ? 0 : 100;
	server.use(
		getQueryNetworkValuesMockHandler(async ({ request }) => {
			const body = (await request.clone().json()) as ValueQuery;
			const held = answer(body);
			if (body.expression !== "Line.s_nom_opt") return held;
			return {
				...held,
				series: [
					{
						groups: [],
						values: (NAMES.Line ?? []).map((name) =>
							at(body.expression ?? "", name),
						),
						negative: null,
					},
				],
			};
		}),
	);
	show(map({ branches: { view: "peak-loading" } }));
	await screen.findByText(/Nothing shown varies over time/);
	const drawing = await waitFor(() => {
		const source = mapDouble.sources.get("branches") as unknown as {
			data: { features: { properties: { drawing: number } }[] };
		};
		expect(source).toBeDefined();
		return source.data.features[0]?.properties.drawing;
	});

	// Act
	act(() =>
		fireMapEvent("onMouseMove", {
			features: [
				{
					layer: { id: "branch-hits" },
					properties: { name: "2", type: "line", drawing },
				},
			],
			point: { x: 10, y: 10 },
		}),
	);

	// Assert
	const tooltip = await screen.findByRole("tooltip");
	expect(tooltip).toHaveTextContent("Line 2");
	expect(tooltip).toHaveTextContent("No capacity");
	expect(tooltip).toHaveTextContent("Limit0 MVA");
	expect(tooltip).toHaveTextContent(
		"The solve gave it no capacity, so it carries nothing and has no loading.",
	);
});

async function hover(layer: string, properties: Record<string, unknown>) {
	const source = await waitFor(() => {
		const held = mapDouble.sources.get(
			layer === "link-hits" ? "links" : "branches",
		) as unknown as {
			data: { features: { properties: { drawing: number } }[] };
		};
		expect(held?.data.features.length).toBeGreaterThan(0);
		return held;
	});
	act(() =>
		fireMapEvent("onMouseMove", {
			features: [
				{
					layer: { id: layer },
					properties: {
						...properties,
						drawing: source.data.features[0]?.properties.drawing,
					},
				},
			],
			point: { x: 10, y: 10 },
		}),
	);
	return screen.findByRole("tooltip");
}

test("a link flowing from bus1 to bus0 says so, with its backward limit as a positive number", async () => {
	// Arrange: the link answers -0.5 everywhere, so it flows c to a.
	const limits: Record<string, number> = {
		"where(Link.p_nom_opt * Link.p_max_pu > 0, Link.p_nom_opt * Link.p_max_pu)": 3,
		"where(Link.p_nom_opt * Link.p_min_pu < 0, Link.p_nom_opt * Link.p_min_pu)":
			-2,
	};
	server.use(
		getQueryNetworkValuesMockHandler(async ({ request }) => {
			const body = (await request.clone().json()) as ValueQuery;
			const held = answer(body);
			const limit = limits[body.expression ?? ""];
			return limit === undefined
				? held
				: {
						...held,
						series: held.series.map((series) => ({
							...series,
							values: series.values.map(() => limit),
						})),
					};
		}),
	);
	show(map({ branches: { view: "power-flow" } }));
	await screen.findByRole("button", { name: "Play" });

	// Act
	const tooltip = await hover("link-hits", { name: "dc" });

	// Assert
	expect(tooltip).toHaveTextContent("Link dc");
	expect(tooltip).toHaveTextContent("Directionc → a");
	expect(tooltip).toHaveTextContent("Limit2 MW");
});

test("a multi-port link's other leg names the link and shows none of its bus0–bus1 leg's results", async () => {
	// Arrange
	show(map({ branches: { view: "power-flow" } }));
	await screen.findByRole("button", { name: "Play" });

	// Act
	const tooltip = await hover("link-hits", { name: "dc", secondary: true });

	// Assert
	expect(tooltip).toHaveTextContent("Link dc");
	expect(tooltip).not.toHaveTextContent("Direction");
	expect(tooltip).not.toHaveTextContent("Limit");
});

test("a branch with a rating but no usable limit at the step shown says so", async () => {
	// Arrange: line 2's loading and usable limit are empty at every step; its rating is not.
	server.use(
		getQueryNetworkValuesMockHandler(async ({ request }) => {
			const body = (await request.clone().json()) as ValueQuery;
			const held = answer(body);
			return body.expression === LINE_LOADING ||
				body.expression ===
					"where(Line.s_nom_opt * Line.s_max_pu > 0, Line.s_nom_opt * Line.s_max_pu)"
				? {
						...held,
						series: held.series.map((series, at) =>
							at === 1
								? { ...series, values: series.values.map(() => null) }
								: series,
						),
					}
				: held;
		}),
	);
	show(map({ branches: { view: "power-flow" } }));
	await screen.findByRole("button", { name: "Play" });

	// Act
	const tooltip = await hover("branch-hits", { name: "2", type: "line" });

	// Assert
	expect(tooltip).toHaveTextContent("No usable capacity at this step");
});

test("Demand reads an input, so it draws on a version with no results", async () => {
	// Arrange
	network = { ...network, results_run_id: null };

	// Act
	show(
		map({
			buses: {
				component_type: "Load",
				value: { view: "demand" },
				aggregate: "sum",
			},
		}),
	);

	// Assert
	await waitFor(() => expect(sent("Load.p_set")).not.toHaveLength(0));
	expect(screen.queryByText("No results to show")).toBeNull();
});

test("a still branch view reads lines and links apart, each grouped by component", async () => {
	// Act
	show(map({ branches: { view: "peak-loading" } }));

	// Assert
	await waitFor(() =>
		expect(sent(`max(${LINK_LOADING}, over=time)`)).toHaveLength(1),
	);
	for (const loading of [LINE_LOADING, LINK_LOADING])
		expect(sent(`max(${loading}, over=time)`)[0]).toMatchObject({
			group_by: ["component"],
			time: { offset: 0, limit: 168 },
		});
});

test("every read carries the page's filter, and a key a type does not hold is named under the card", async () => {
	// Arrange
	const conditions = [
		{ key: "carrier", operator: "in" as const, values: ["AC"] },
	];
	server.use(
		getQueryNetworkValuesMockHandler(async ({ request }) => {
			const body = (await request.clone().json()) as ValueQuery;
			bodies.push(body);
			return { ...answer(body), ignored_page_keys: ["carrier"] };
		}),
	);

	// Act
	renderWithQuery(
		<PageFilterContext value={{ conditions, window: null }}>
			<MapCard
				network={network}
				card={map({ branches: { view: "peak-loading" } })}
				catalogue={catalogue()}
			/>
		</PageFilterContext>,
	);

	// Assert
	expect(await screen.findByText("Not filtered by carrier")).toBeVisible();
	expect(
		bodies.every((body) => body.page_conditions?.[0]?.key === "carrier"),
	).toBe(true);
});

test("where the user cannot solve, no results says to solve the latest version", async () => {
	// Arrange
	network = { ...network, results_run_id: null };

	// Act
	show(map({ branches: { view: "power-flow" } }));

	// Assert
	expect(await screen.findByText("No results to show")).toBeVisible();
	expect(
		screen.getByText("Solve the latest version to see results"),
	).toBeVisible();
});

test("a bus clicked on the map shows its merit order in the map's top right", async () => {
	// Arrange
	useLinkedMaps.setState({ picks: {}, frames: {} });
	show(map({ branches: { view: "power-flow" } }));
	await waitFor(() => expect(mapDouble.sources.get("branches")).toBeDefined());

	// Act
	act(() =>
		fireMapEvent("onClick", {
			features: [
				{ layer: { id: "buses" }, properties: { name: "a", id: "a" } },
			],
			point: { x: 10, y: 10 },
			lngLat: { lng: 1, lat: 50 },
			originalEvent: { target: null },
		}),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Show merit order" }),
	);

	// Assert
	const panel = await screen.findByRole("region", { name: "Merit order at a" });
	expect(await within(panel).findByRole("figure")).toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Show merit order" }),
	).not.toBeInTheDocument();
});

test("a click on the bus panel that reaches the map after the panel redraws leaves it open", async () => {
	// Arrange: the panel's button is gone from the page by the time the map sees its click
	useLinkedMaps.setState({ picks: {}, frames: {} });
	show(map({ branches: { view: "power-flow" } }));
	await waitFor(() => expect(mapDouble.sources.get("branches")).toBeDefined());
	act(() =>
		fireMapEvent("onClick", {
			features: [
				{ layer: { id: "buses" }, properties: { name: "a", id: "a" } },
			],
			point: { x: 10, y: 10 },
			lngLat: { lng: 1, lat: 50 },
			originalEvent: { target: null },
		}),
	);
	const button = await screen.findByRole("button", {
		name: "Show merit order",
	});
	const marker = button.closest(".maplibregl-marker");
	const detached = document.createElement("button");

	// Act
	act(() =>
		fireMapEvent("onClick", {
			features: [],
			point: { x: 10, y: 10 },
			lngLat: { lng: 1, lat: 50 },
			originalEvent: {
				target: detached,
				composedPath: () => [detached, marker],
			},
		}),
	);

	// Assert
	expect(
		screen.getByRole("button", { name: "Show merit order" }),
	).toBeInTheDocument();
});

test("a docked map drops its own Play row while timelines are linked, and gets it back when unlinked", async () => {
	// Arrange
	useLinkedMaps.setState({ timelines: {}, frames: {}, picks: {} });
	renderWithQuery(
		<PageFilterContext value={{ conditions: [], window: null }}>
			<MapCard
				network={network}
				card={map({ branches: { view: "power-flow" } })}
				catalogue={catalogue()}
				docked
			/>
		</PageFilterContext>,
	);
	await screen.findByRole("button", { name: "Play" });

	// Act
	act(() => useLinkedMaps.getState().setTimeline("gb/zonal", { linked: true }));

	// Assert
	expect(
		screen.queryByRole("button", { name: "Play" }),
	).not.toBeInTheDocument();
	act(() =>
		useLinkedMaps.getState().setTimeline("gb/zonal", { linked: false }),
	);
	expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
});
