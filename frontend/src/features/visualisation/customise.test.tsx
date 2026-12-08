import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	FieldDescription,
	GroupedValues,
	Network,
	ValueQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getCheckNetworkDerivedValuesMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getPreviewNetworkExpressionMockHandler,
	getQueryNetworkValuesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getGetFrameworkMeasuresMockHandler,
	getListFrameworkComponentTypesMockHandler,
	getListFrameworkMethodsMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getGetRunResponseMock } from "@tz-ps-conductor/sdk/generated/runs/runs.faker";
import { getGetRunMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { getListNetworkViewsQueryKey } from "@tz-ps-conductor/sdk/generated/views/views";
import axe from "axe-core";
import { HttpResponse } from "msw";
import {
	afterEach,
	beforeEach,
	expect,
	onTestFinished,
	test,
	vi,
} from "vitest";
import { HOURS, setWindow, stubPlotRect } from "@/components/chart/testing";
import { cardOf, settingsOf } from "@/features/visualisation/cards";
import {
	FILTER_PAUSE,
	GROUPS_KEPT,
	SAVE_PAUSE,
} from "@/features/visualisation/constants";
import type { DashboardList } from "@/features/visualisation/dashboards";
import type { Card, Dashboard } from "@/features/visualisation/model";
import type { ChartSettings } from "@/features/visualisation/utils";
import {
	ALL_ON_ONE,
	DEFAULT_CARDS,
	dashboardsServer,
	presetCard,
} from "@/test/dashboards";
import {
	act,
	cleanup,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const PAGE = "/projects/gb/networks/zonal/visualisation";
const LABELS = HOURS.snapshots.map(({ label }) => label);
const TYPES: Record<string, string> = {
	generators: "Generator",
	lines: "Line",
	buses: "Bus",
	stores: "Store",
	storage_units: "StorageUnit",
	links: "Link",
	carriers: "Carrier",
};
const EMISSIONS =
	"where(Generator.efficiency > 0, supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions)";

function field(
	name: string,
	display_name: string,
	change: Partial<FieldDescription> = {},
): FieldDescription {
	return {
		name,
		display_name,
		value_type: "float",
		unit: null,
		default: null,
		required: null,
		series_support: "none",
		is_output: false,
		kind: "input",
		curve: null,
		references: null,
		default_rank: null,
		group: "basics",
		paired_input: null,
		...change,
	};
}

const FIELDS: Record<string, FieldDescription[]> = {
	generators: [
		field("carrier", "Carrier", {
			value_type: "string",
			references: {
				kind: "component",
				component_types: ["Carrier"],
				type_from_field: null,
				component_type: null,
				strength: null,
				also_catalogue: false,
			},
		}),
		field("sub_network", "Sub-network", {
			value_type: "string",
			is_output: true,
			group: "results",
		}),
		field("bus", "Bus", {
			value_type: "string",
			references: {
				kind: "component",
				component_types: ["Bus"],
				type_from_field: null,
				component_type: null,
				strength: null,
				also_catalogue: false,
			},
		}),
		field("p_max_pu", "Availability", {
			unit: "pu",
			series_support: "optional",
			group: "operation",
		}),
		field("p_nom", "Capacity", {
			unit: "MW",
			group: "capacity",
			default_rank: 1,
		}),
		field("marginal_cost", "Marginal cost", { group: "costs" }),
		field("capital_cost", "Capital cost", { group: "costs" }),
		field("efficiency", "Efficiency", { group: "operation" }),
		field("p_nom_opt", "Optimal capacity", {
			unit: "MW",
			is_output: true,
			group: "results",
		}),
		field("p", "Dispatch", {
			unit: "MW",
			series_support: "required",
			is_output: true,
			group: "results",
		}),
	],
	lines: [
		field("s_nom", "Capacity", { unit: "MVA", group: "capacity" }),
		field("bus0", "Bus 0", { value_type: "string" }),
	],
	stores: [field("e_nom", "Energy capacity", { unit: "MWh" })],
	links: [
		field("p1", "Power 1", {
			unit: "MW",
			series_support: "required",
			is_output: true,
			group: "results",
		}),
	],
	buses: [
		field("marginal_price", "Marginal price", {
			series_support: "required",
			is_output: true,
			group: "results",
		}),
		field("carrier", "Carrier", {
			value_type: "string",
			is_output: true,
			group: "results",
		}),
	],
	carriers: [field("co2_emissions", "CO2 emissions")],
};

let current: Network;
let dashboards: ReturnType<typeof dashboardsServer>;
let bodies: ValueQuery[];
let respond: (body: ValueQuery) => GroupedValues | Promise<GroupedValues>;

function answer(body: ValueQuery): GroupedValues {
	const keys = body.group_by ?? [];
	const overTime = keys[0] === "time";
	const offset = body.time?.offset ?? 0;
	const limit = body.time?.limit ?? LABELS.length;
	const starts =
		body.time?.bucket_starts ??
		Array.from({ length: limit }, (_, at) => offset + at);
	const grouped = keys
		.filter((key) => key !== "time")
		.map((by) => ({ by, values: [`${by} a`], total: 1, has_other: false }));
	return {
		version_id: "v7",
		results_run_id: current.results_run_id ?? null,
		expression: body.expression ?? "",
		unit: null,
		varies_over_time: overTime,
		component_types: ["Generator"],
		aggregate: body.aggregate ?? "sum",
		time: overTime ? { offset, limit, reduced_by: "mean", starts } : null,
		keys: grouped,
		series: [
			{
				groups: grouped.slice(overTime ? 0 : 1).map(() => 0),
				values: Array.from({ length: overTime ? starts.length : 1 }, () => 5),
				negative: null,
			},
		],
		ignored_page_keys: [],
		columns: [],
	};
}

// One release lets every request it holds go on; the test's end releases them too.
function gate() {
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(release);
	return { held, release };
}

function measure(name: string) {
	return {
		name,
		arguments: ["components"],
		description: "",
		unit: "MWh",
		dimensions: ["components" as const, "time" as const],
		component_types: null as string[] | null,
	};
}

// Real turns, which the faked setTimeout leaves running, for a request to reach the
// handler.
async function settle() {
	await act(async () => {
		for (let turn = 0; turn < 20; turn++)
			await new Promise((resolve) => setImmediate(resolve));
	});
}

function sent(expression: string) {
	return bodies.filter((body) => body.expression === expression);
}

const card = (title: string | RegExp) =>
	screen.findByRole("region", { name: title });

async function customise(title: string | RegExp) {
	// Apply keeps the editor open, so a fresh one starts from the dashboard.
	const done = screen.queryByRole("button", { name: "Done" });
	if (done) {
		await userEvent.click(done);
		await waitFor(() =>
			expect(
				screen.queryByRole("complementary", { name: "Customise" }),
			).toBeNull(),
		);
	}
	await userEvent.click(
		within(await card(title)).getByRole("button", { name: /^Customise/ }),
	);
	return screen.findByRole("complementary", { name: "Customise" });
}

// The card in its editor, which the editor names by its type and title.
const editing = () => screen.getByRole("region", { name: / · / });

async function closeEditor() {
	await userEvent.click(screen.getByRole("button", { name: "Done" }));
}

// A list closes after its popup has gone; the next click would otherwise land on it.
async function pick(option: string | RegExp) {
	await userEvent.click(await screen.findByRole("option", { name: option }));
	await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
}

async function choose(popover: HTMLElement, label: string, option: string) {
	await userEvent.click(within(popover).getByLabelText(label));
	await pick(option);
}

// The Component list stays open for several types.
async function toggleTypes(popover: HTMLElement, ...types: string[]) {
	await userEvent.click(within(popover).getByLabelText("Component"));
	for (const type of types)
		await userEvent.click(await screen.findByRole("option", { name: type }));
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
}

async function valueOptions(popover: HTMLElement) {
	await userEvent.click(within(popover).getByLabelText("Value"));
	const list = await screen.findByRole("listbox");
	return within(list)
		.getAllByRole("option")
		.map((option) => option.textContent);
}

async function selectOptions(popover: HTMLElement, label: string) {
	await userEvent.click(within(popover).getByLabelText(label));
	const list = await screen.findByRole("listbox");
	const options = within(list).getAllByRole("option");
	const selected = options.find(
		(option) => option.getAttribute("aria-selected") === "true",
	);
	// The current choice closes it unchanged, where it is still offered.
	await pick((selected ?? options[0])?.textContent ?? "");
	return options.map((option) => option.textContent);
}

function withCards(cards: Card[]) {
	dashboards = dashboardsServer([{ id: "default", name: "Overview", cards }]);
	server.use(...dashboards.handlers);
}

const changedPreset = (id: string, change: Partial<ChartSettings>) =>
	cardOf({ ...settingsOf(presetCard(id)), ...change });

function withChanged(id: string, change: Partial<ChartSettings>) {
	withCards(
		DEFAULT_CARDS.map((each) =>
			each.id === id ? changedPreset(id, change) : each,
		),
	);
}

const puts = () =>
	dashboards.state.requests.flatMap(({ method, body }) =>
		method === "PUT" ? [body as Pick<Dashboard, "name" | "cards">] : [],
	);

async function expectSaved(expected: object) {
	await waitFor(() => {
		expect(puts()).not.toHaveLength(0);
		expect(dashboards.state.dashboards[0]?.cards).toContainEqual(
			expect.objectContaining(expected),
		);
	});
}

beforeEach(() => {
	dashboards = dashboardsServer(ALL_ON_ONE);
	current = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		version_id: "v7",
		status: "not_run",
		results_run_id: null,
		timesteps: LABELS,
		component_counts: { generators: 1423, lines: 852, carriers: 2 },
		constraints: [],
		derived_values: [],
	});
	bodies = [];
	respond = answer;
	stubPlotRect(600, 280);
	// A browser reports an observed element's size as soon as it is observed.
	vi.stubGlobal(
		"ResizeObserver",
		class {
			constructor(public callback: ResizeObserverCallback) {}
			observe(target: Element) {
				if (target.matches('[data-slot="chart-card"]'))
					this.callback(
						[{ target, contentRect: { width: 600 } } as ResizeObserverEntry],
						this as unknown as ResizeObserver,
					);
			}
			unobserve() {}
			disconnect() {}
		},
	);
	server.use(
		...dashboards.handlers,
		// A pointer that passes over the Solve tab preloads its route, which reads these.
		getListFrameworkMethodsMockHandler({ items: [] }),
		getPreviewNetworkExpressionMockHandler({
			version_id: "v7",
			timesteps: [],
			matched: 0,
			components: [],
			value: null,
			problem: null,
		}),
		getGetNetworkMockHandler(({ params, request }) => ({
			...current,
			project: String(params.project),
			name: String(params.name),
			version_id:
				new URL(request.url).searchParams.get("version") ?? current.version_id,
		})),
		getListFrameworkComponentTypesMockHandler({
			items: Object.entries(TYPES).map(([url_token, component_type]) => ({
				component_type,
				url_token,
				field_count: 1,
				display: {
					glyph: "generic",
					rank: 0,
					visibility: "always",
					section: { slug: "network", rank: 0 },
					parent: null,
				},
			})),
		}),
		getGetFrameworkComponentTypeMockHandler(({ params }) => {
			const token = String(params.type);
			return {
				component_type: TYPES[token] ?? token,
				url_token: token,
				display: {
					glyph: "generic",
					rank: 0,
					visibility: "always",
					section: { slug: "network", rank: 0 },
					parent: null,
				},
				fields: FIELDS[token] ?? [],
				port_families:
					token === "links"
						? [
								{
									name: "p",
									members: "p2, p3, …",
									pattern: "^p(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
									base: "p1",
									input: false,
									references: null,
								},
							]
						: [],
				referenced_by: [],
			};
		}),
		getGetFrameworkMeasuresMockHandler({
			measures: [
				"supply",
				"capex",
				"opex",
				"installed_capacity",
				"optimal_capacity",
			]
				.map(measure)
				.concat({ ...measure("congestion_rent"), component_types: ["Line"] }),
			built_ins: [
				measure("curtailment"),
				measure("capacity_factor"),
				{ ...measure("objective"), dimensions: [] },
			],
		}),
		getListComponentsMockHandler({
			version_id: "v7",
			items: [],
			total: 0,
			limit: null,
			offset: 0,
		}),
		getGetRunMockHandler(({ params }) =>
			getGetRunResponseMock({
				id: String(params.id),
				status: "succeeded",
				solve_params: {},
			}),
		),
		getCheckNetworkDerivedValuesMockHandler({
			derived_values: [{ name: "formula", problems: [], unit: null }],
		}),
		getQueryNetworkValuesMockHandler(async ({ request }) => {
			const body = (await request.clone().json()) as ValueQuery;
			bodies.push(body);
			return respond(body);
		}),
	);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

test("swapping Component for a type without the Value clears it, and the next Value drops the groupings the type lacks", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Marginal cost by carrier");

	// Act
	await toggleTypes(popover, "Lines", "Generators");

	// Assert
	expect(within(popover).queryByLabelText("X axis")).toBeNull();
	expect(await valueOptions(popover)).toEqual(["Capacity (s_nom)· MVA"]);
	await pick(/s_nom/);
	expect(within(popover).getByLabelText("X axis")).toHaveTextContent("None");
	expect(within(popover).getByLabelText("Colour by")).toHaveTextContent("None");
	expect(within(popover).getByLabelText("Aggregation")).toHaveTextContent(
		"Average",
	);
	await waitFor(() =>
		expect(sent("Line.s_nom")).toContainEqual(
			expect.objectContaining({ group_by: [], aggregate: "mean" }),
		),
	);
});

test("before a solve the Value list holds inputs only, and Time and the groupings follow the value and the X axis", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Act
	const values = await valueOptions(popover);
	await pick(/p_nom/);

	// Assert
	expect(values).toEqual([
		"Capacity (p_nom)· MW",
		"Marginal cost (marginal_cost)",
		"Capital cost (capital_cost)",
		"Availability (p_max_pu)· pu",
		"Efficiency (efficiency)",
	]);
	expect(await selectOptions(popover, "X axis")).toEqual([
		"Carrier",
		"Bus",
		"Each component",
		"None",
	]);
	expect(await selectOptions(popover, "Colour by")).toEqual([
		"None",
		"Bus",
		"Each component",
	]);
	await userEvent.click(within(popover).getByLabelText("Value"));
	await pick(/p_max_pu/);
	expect((await selectOptions(popover, "X axis"))[0]).toBe("Time");
});

test("with results the Value list adds outputs, measures and the result formulas", async () => {
	// Arrange
	current = { ...current, status: "succeeded", results_run_id: "run-1" };
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Act
	const values = await valueOptions(popover);

	// Assert
	expect(values).toEqual(
		expect.arrayContaining([
			"Dispatch (p)· MW",
			"Supply· MWh",
			"Curtailment· MWh",
			"Emissions· t",
		]),
	);
	expect(screen.getByText("Calculated")).toBeVisible();
});

test("picking a value sends its formula, and a Calculated entry or a custom statistic sends its expression", async () => {
	// Arrange
	current = {
		...current,
		status: "succeeded",
		results_run_id: "run-1",
		derived_values: [
			{ name: "Fuel use", expression: "Generator.p_nom * 2", unit: "t" },
		],
	};
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Act
	await userEvent.click(within(popover).getByLabelText("Value"));
	await pick(/p_max_pu/);
	await userEvent.click(within(popover).getByLabelText("Value"));
	await pick(/Emissions/);
	await userEvent.click(within(popover).getByLabelText("Value"));
	await pick(/Fuel use/);

	// Assert
	await waitFor(() => expect(sent("Generator.p_nom * 2")).toHaveLength(1));
	expect(sent("Generator.p_max_pu")).toContainEqual(
		expect.objectContaining({ group_by: ["carrier"] }),
	);
	expect(sent(EMISSIONS).length).toBeGreaterThan(0);
	expect(within(popover).getByTitle("Generator.p_nom * 2")).toBeVisible();
});

test("a formula that divides warns under Aggregation", async () => {
	// Arrange
	current = { ...current, status: "succeeded", results_run_id: "run-1" };
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const popover = await customise("Emissions by carrier");

	// Assert
	expect(within(popover).getByTitle(EMISSIONS)).toBeVisible();
	expect(
		within(popover).getByText(
			"Combines each component's ratio, not the ratio of the totals.",
		),
	).toBeVisible();
});

test("a change applies at once with a new request, a written title and the dot, and Reset to preset undoes all three", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Act
	await choose(popover, "Aggregation", "Average");

	// Assert
	await waitFor(() =>
		expect(sent("Generator.p_nom")).toContainEqual(
			expect.objectContaining({ group_by: ["carrier"], aggregate: "mean" }),
		),
	);
	await within(editing()).findByText("Average of p_nom by carrier");
	await closeEditor();
	expect(
		within(await card("p_nom by carrier")).getByRole("button", {
			name: "Customise, changed from its preset",
		}),
	).toBeTruthy();

	// Act
	await userEvent.click(
		within(await customise("p_nom by carrier")).getByRole("button", {
			name: "Reset to preset",
		}),
	);
	await closeEditor();

	// Assert
	const reset = await card("Installed capacity by carrier");
	expect(within(reset).getByRole("button", { name: "Customise" })).toBeTruthy();
	await within(reset).findByText("Sum of p_nom by carrier");
});

test("a formula spanning types says Several types and offers Component type", async () => {
	// Arrange
	respond = (body) => ({
		...answer(body),
		component_types: ["Generator", "Line"],
	});
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Installed capacity by carrier");

	// Act
	await within(chart).findByText("Several types");
	const popover = await customise("Installed capacity by carrier");

	// Assert
	expect(await selectOptions(popover, "X axis")).toEqual([
		"Component type",
		"Each component",
		"None",
	]);
});

test("the list survives a reload", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	await choose(
		await customise("Installed capacity by carrier"),
		"Chart type",
		"Bar",
	);
	await card("p_nom by carrier");
	await expectSaved({ id: "installed-capacity", type: "bar" });
	cleanup();

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(await card("p_nom by carrier")).toBeTruthy();
});

test("Show all N changes the request and is saved with the card", async () => {
	// Arrange
	respond = (body) =>
		body.expression === "Line.s_nom"
			? {
					...answer(body),
					component_types: ["Line"],
					keys: [
						{
							by: "component",
							values: Array.from({ length: 20 }, (_, at) => `line ${at}`),
							total: 852,
							has_other: false,
						},
					],
					series: [
						{
							groups: [],
							values: Array.from({ length: 20 }, () => 5),
							negative: null,
						},
					],
				}
			: answer(body);
	current = { ...current, component_counts: { lines: 852 } };
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Line capacity");
	await within(chart).findByText(
		new RegExp(` · largest ${GROUPS_KEPT[6]} of 852$`),
	);

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Show all 852" }),
	);

	// Assert
	await waitFor(() =>
		expect(sent("Line.s_nom")).toContainEqual(
			expect.objectContaining({ limits: {} }),
		),
	);
	await within(chart).findByText("All 852 lines, by s_nom");
	await expectSaved({ id: "line-capacity", x_limit: "all" });
});

test("Show all on a default chart offers Reset to preset in its menu, which brings back the largest 100", async () => {
	// Arrange
	respond = (body) =>
		body.expression === "Line.s_nom"
			? {
					...answer(body),
					component_types: ["Line"],
					keys: [
						{
							by: "component",
							values: Array.from({ length: 20 }, (_, at) => `line ${at}`),
							total: 852,
							has_other: false,
						},
					],
					series: [
						{
							groups: [],
							values: Array.from({ length: 20 }, () => 5),
							negative: null,
						},
					],
				}
			: answer(body);
	current = { ...current, component_counts: { lines: 852 } };
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Line capacity");
	await userEvent.click(
		await within(chart).findByRole("button", { name: "Show all 852" }),
	);

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Line capacity actions" }),
	);
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Reset to preset",
		}),
	);

	// Assert
	await expectSaved({ id: "line-capacity", x_limit: "largest" });
	expect(
		within(chart).getByRole("heading", { name: "Line capacity" }),
	).toBeTruthy();
});

test("Customise has no accessibility violations", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Assert
	expect(document.body.contains(popover)).toBe(true);
	expect((await axe.run(document.body)).violations).toEqual([]);
});

test("a network whose framework has no default charts draws none", async () => {
	// Arrange
	current = { ...current, framework: "calliope" };
	withCards([]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	await screen.findByRole("heading", { name: "Visualisation" });
	await settle();
	expect(
		screen
			.getAllByRole("heading", { level: 2 })
			.map((each) => each.textContent),
	).toEqual(["No cards yet"]);
});

test("a project and network named like an object's own properties start from the defaults", async () => {
	// Act
	await renderWithRouter({
		initialLocation: "/projects/constructor/networks/name/visualisation",
	});

	// Assert
	expect(await card("Installed capacity by carrier")).toBeTruthy();
});

test("a zoom is not carried to the card on an earlier version", async () => {
	// Arrange
	const { router } = await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Availability over time by carrier");
	await within(chart).findByRole("img", {
		name: "Availability over time by carrier",
	});
	await userEvent.click(
		within(chart).getByRole("button", { name: /^Time window/ }),
	);
	setWindow("2011-01-01T02:00", "2011-01-01T11:00");
	await waitFor(() =>
		expect(sent("Generator.p_max_pu")).toContainEqual(
			expect.objectContaining({ time: expect.objectContaining({ offset: 2 }) }),
		),
	);
	bodies = [];

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name/versions/$version/visualisation",
			params: { project: "gb", name: "zonal", version: "v6" },
		}),
	);

	// Assert
	await waitFor(() => expect(sent("Generator.p_max_pu")).not.toEqual([]));
	expect(
		sent("Generator.p_max_pu").map(({ time }) => time?.offset ?? 0),
	).not.toContain(2);
});

test("Reset to preset drops a zoom still waiting for its pause", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Availability over time by carrier");
	await within(chart).findByRole("img", {
		name: "Availability over time by carrier",
	});
	const popover = await customise("Availability over time by carrier");
	const start = () =>
		within(editing()).getAllByRole("slider")[0] as HTMLElement;
	const whole = start().getAttribute("aria-valuenow");
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	fireEvent.keyDown(start(), { key: "ArrowRight" });
	expect(start().getAttribute("aria-valuenow")).not.toBe(whole);

	// Act
	fireEvent.click(
		within(popover).getByRole("button", { name: "Reset to preset" }),
	);
	act(() => vi.advanceTimersByTime(1000));
	await settle();

	// Assert
	expect(start().getAttribute("aria-valuenow")).toBe(whole);
	expect(
		sent("Generator.p_max_pu").map(({ time }) => time?.offset ?? 0),
	).not.toContain(24);
});

test("a change of options shows loading, not the last answer, until its own arrives", async () => {
	// Arrange
	const { held, release } = gate();
	respond = async (body) => {
		if (
			body.expression === "Generator.p_nom" &&
			body.group_by?.[0] === "carrier" &&
			body.split_by_sign
		)
			await held;
		return answer(body);
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Capacity by bus, coloured by carrier");
	await within(chart).findByRole("img", {
		name: "Capacity by bus, coloured by carrier",
	});

	// Act
	await choose(
		await customise("Capacity by bus, coloured by carrier"),
		"X axis",
		"Carrier",
	);

	// Assert
	const changed = await card("p_nom by carrier");
	expect(
		await within(changed).findByRole("status", { name: /^Loading/ }),
	).toBeTruthy();
	expect(within(changed).queryByRole("img")).toBeNull();
	await act(async () => release());
});

test("a pie offers and sends its X axis alone", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Capacity by bus, coloured by carrier");

	// Act
	await choose(popover, "Chart type", "Pie");

	// Assert
	expect(within(popover).queryByLabelText("Colour by")).toBeNull();
	expect(within(popover).queryByLabelText("Facet by")).toBeNull();
	await waitFor(() =>
		expect(sent("Generator.p_nom")).toContainEqual(
			expect.objectContaining({ group_by: ["bus"] }),
		),
	);
});

test("an X axis of None sends the colour alone, for one stacked column", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Capacity by bus, coloured by carrier");

	// Act
	await choose(popover, "X axis", "None");
	await choose(popover, "Chart type", "Stacked column");

	// Assert
	await waitFor(() =>
		expect(sent("Generator.p_nom")).toContainEqual(
			expect.objectContaining({
				group_by: ["carrier"],
				limits: {},
			}),
		),
	);
	expect(await card("p_nom, coloured by carrier")).toBeTruthy();
});

test("a pie asks for its largest slices, with no Other slice", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Capacity by bus, coloured by carrier");

	// Act
	await choose(popover, "Chart type", "Pie");

	// Assert
	await waitFor(() =>
		expect(sent("Generator.p_nom")).toContainEqual(
			expect.objectContaining({
				group_by: ["bus"],
				limits: { bus: { count: GROUPS_KEPT[12] } },
			}),
		),
	);
});

test("the closed Value shows the field's display name, its name and its unit", async () => {
	// Act
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Assert
	expect(within(popover).getByLabelText("Value")).toHaveTextContent(
		"Capacity (p_nom)· MW",
	);
});

test("a custom statistic is offered only when it can be worked out, and groups only by what its own types hold", async () => {
	// Arrange
	current = {
		...current,
		status: "succeeded",
		results_run_id: "run-1",
		derived_values: [
			{ name: "Double supply", expression: "supply(Generator) * 2" },
			{ name: "Double rating", expression: "Line.s_nom * 2" },
		],
	};
	server.use(
		getGetCapabilitiesMockHandler({
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: {
				is_available: false,
				reason: "storage-keeps-no-measures",
				detail: "This storage keeps no measures.",
			},
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
			mcp_server: { is_available: false, reason: "configured", detail: "" },
		}),
	);
	respond = (body) => ({
		...answer(body),
		component_types:
			body.expression === "Line.s_nom * 2" ? ["Line"] : ["Generator"],
	});
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Capacity by bus, coloured by carrier");

	// Act
	const values = await valueOptions(popover);
	await pick(/Double rating/);

	// Assert
	expect(values).not.toContain("Double supply");
	const header = within(await card("Double rating")).getByRole("banner");
	expect(header).toHaveTextContent("Lines");
	await waitFor(() =>
		expect(sent("Line.s_nom * 2")).toContainEqual(
			expect.objectContaining({ group_by: [] }),
		),
	);
	expect(await selectOptions(popover, "X axis")).toEqual([
		"Bus 0",
		"Each component",
		"None",
	]);
});

test("a custom statistic that sums over components is sent ungrouped", async () => {
	// Arrange
	current = {
		...current,
		derived_values: [
			{
				name: "Total capacity",
				expression: "sum(Generator.p_nom, over=components)",
			},
		],
	};
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Act
	await userEvent.click(within(popover).getByLabelText("Value"));
	await pick(/Total capacity/);

	// Assert
	await waitFor(() =>
		expect(sent("sum(Generator.p_nom, over=components)")).toContainEqual(
			expect.objectContaining({ group_by: [] }),
		),
	);
	expect(await selectOptions(popover, "X axis")).toEqual(["None"]);
	expect(await selectOptions(popover, "Colour by")).toEqual(["None"]);
});

test("leaving a summed value for one with groupings keeps None on the X axis", async () => {
	// Arrange
	current = {
		...current,
		derived_values: [
			{
				name: "Total capacity",
				expression: "sum(Generator.p_nom, over=components)",
			},
		],
	};
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");
	await userEvent.click(within(popover).getByLabelText("Value"));
	await pick(/Total capacity/);

	// Act
	await userEvent.click(within(popover).getByLabelText("Value"));
	await pick(/p_nom\)/);

	// Assert
	await waitFor(() =>
		expect(sent("Generator.p_nom")).toContainEqual(
			expect.objectContaining({ group_by: [] }),
		),
	);
});

test("a failed Show all keeps the way back to the largest groups", async () => {
	// Arrange
	respond = (body) => {
		if (body.expression !== "Line.s_nom") return answer(body);
		if (body.limits?.component === undefined)
			throw HttpResponse.json(
				{
					type: "/problems/query-too-large",
					title: "Refused",
					status: 422,
					detail: "Too many numbers.",
				},
				{
					status: 422,
					headers: { "content-type": "application/problem+json" },
				},
			);
		return {
			...answer(body),
			component_types: ["Line"],
			keys: [
				{
					by: "component",
					values: Array.from({ length: 20 }, (_, at) => `line ${at}`),
					total: 852,
					has_other: false,
				},
			],
			series: [
				{
					groups: [],
					values: Array.from({ length: 20 }, () => 5),
					negative: null,
				},
			],
		};
	};
	current = { ...current, component_counts: { lines: 852 } };
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Line capacity");
	await userEvent.click(
		await within(chart).findByRole("button", { name: "Show all 852" }),
	);
	await within(chart).findByText("Too much data");

	// Act
	await userEvent.click(
		within(chart).getByRole("button", {
			name: `Show the top ${GROUPS_KEPT[6]}`,
		}),
	);

	// Assert
	await within(chart).findByRole("img", { name: "Line capacity" });
	await expectSaved({ id: "line-capacity", x_limit: "largest" });
});

async function zoomIn(chart: HTMLElement) {
	const [start] = within(chart).getAllByRole("slider");
	fireEvent.keyDown(start as HTMLElement, { key: "ArrowRight" });
	await waitFor(() =>
		expect(
			sent("Generator.p_max_pu").map(({ time }) => time?.offset ?? 0),
		).toContain(24),
	);
}

test("a Customise change on a zoomed card starts it over the whole period", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Availability over time by carrier");
	await within(chart).findByRole("img", {
		name: "Availability over time by carrier",
	});
	await zoomIn(chart);

	// Act
	await choose(
		await customise("Availability over time by carrier"),
		"Aggregation",
		"Sum",
	);

	// Assert
	await waitFor(() =>
		expect(sent("Generator.p_max_pu")).toContainEqual(
			expect.objectContaining({ aggregate: "sum" }),
		),
	);
	expect(
		sent("Generator.p_max_pu")
			.filter(({ aggregate }) => aggregate === "sum")
			.map(({ time }) => time?.offset),
	).toEqual([0]);
});

test("a change of time resolution shows loading, not the answer at the old one", async () => {
	// Arrange
	const { held, release } = gate();
	respond = async (body) => {
		if (body.expression === "Generator.p_max_pu" && !body.time?.bucket_starts)
			await held;
		return answer(body);
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Availability over time by carrier");
	await within(chart).findByRole("img", {
		name: "Availability over time by carrier",
	});

	// Act
	await choose(
		await customise("Availability over time by carrier"),
		"Time resolution",
		"As modelled",
	);

	// Assert
	const changed = await card("p_max_pu over time, coloured by carrier");
	expect(
		await within(changed).findByRole("status", { name: /^Loading/ }),
	).toBeTruthy();
	expect(within(changed).queryByRole("img")).toBeNull();
	await act(async () => release());
});

test("a pie over time moves to Each component and offers no Time", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Availability over time by carrier");

	// Act
	await choose(popover, "Chart type", "Pie");

	// Assert
	await waitFor(() =>
		expect(sent("Generator.p_max_pu")).toContainEqual(
			expect.objectContaining({ group_by: ["component"] }),
		),
	);
	expect(await selectOptions(popover, "X axis")).not.toContain("Time");
});

test("a statistic of measures alone groups by its type's groupings", async () => {
	// Arrange
	current = {
		...current,
		status: "succeeded",
		results_run_id: "run-1",
		derived_values: [
			{ name: "Double supply", expression: "supply(Generator) * 2" },
		],
	};
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Capacity by bus, coloured by carrier");

	// Act
	await userEvent.click(within(popover).getByLabelText("Value"));
	await pick(/Double supply/);

	// Assert
	await waitFor(() =>
		expect(sent("supply(Generator) * 2")).toContainEqual(
			expect.objectContaining({ group_by: ["bus", "carrier"] }),
		),
	);
});

test("before a solve a statistic that reads a result through a step or a run-level function is not offered", async () => {
	// Arrange
	current = {
		...current,
		component_counts: { generators: 1423, buses: 585, carriers: 2 },
		derived_values: [
			{ name: "Objective", expression: "objective()" },
			{ name: "Bus price", expression: "Generator.bus.marginal_price" },
			{ name: "Weighted capacity", expression: "Generator.p_nom * hours()" },
		],
	};
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Act
	const values = await valueOptions(popover);

	// Assert
	expect(values).toContain("Weighted capacity");
	expect(values).not.toContain("Objective");
	expect(values).not.toContain("Bus price");

	// Act
	await pick("Weighted capacity");

	// Assert
	await waitFor(() =>
		expect(sent("Generator.p_nom * hours()")).not.toEqual([]),
	);
	expect(await card("Weighted capacity by carrier")).toBeTruthy();
});

test("a reference with a selection is not taken for a plain one", async () => {
	// Arrange
	current = {
		...current,
		derived_values: [
			{ name: "Gas capacity", expression: 'Generator[carrier="gas"].p_nom' },
		],
	};
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Act
	await userEvent.click(within(popover).getByLabelText("Value"));
	await pick(/Gas capacity/);

	// Assert
	expect(
		within(popover).getByTitle('Generator[carrier="gas"].p_nom'),
	).toBeVisible();
	await within(await card("Gas capacity by carrier")).findByText(
		'Sum of ƒ Generator[carrier="gas"].p_nom by carrier',
	);
});

test("a value with no component axis turns a pie into the chart its shape takes, and offers no pie", async () => {
	// Arrange
	current = {
		...current,
		derived_values: [
			{
				name: "Total availability",
				expression: "sum(Generator.p_max_pu, over=components)",
			},
		],
	};
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");
	await choose(popover, "Chart type", "Pie");

	// Act
	await userEvent.click(within(popover).getByLabelText("Value"));
	await pick(/Total availability/);

	// Assert
	await waitFor(() =>
		expect(sent("sum(Generator.p_max_pu, over=components)")).toContainEqual(
			expect.objectContaining({ group_by: ["time"] }),
		),
	);
	await expectSaved({ id: "installed-capacity", type: "line" });
	await userEvent.click(within(popover).getByLabelText("Chart type"));
	expect(await screen.findByRole("option", { name: "Pie" })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
});

test("a statistic with a list value's formula is its own choice", async () => {
	// Arrange
	current = {
		...current,
		derived_values: [{ name: "Capacity copy", expression: "Generator.p_nom" }],
	};
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Act
	await userEvent.click(within(popover).getByLabelText("Value"));
	const selected = within(await screen.findByRole("listbox"))
		.getAllByRole("option")
		.filter((option) => option.getAttribute("aria-selected") === "true")
		.map((option) => option.textContent);
	await pick("Capacity copy");

	// Assert
	expect(selected).toEqual(["Capacity (p_nom)· MW"]);
	await userEvent.click(within(popover).getByLabelText("Value"));
	expect(
		within(await screen.findByRole("listbox"))
			.getAllByRole("option")
			.filter((option) => option.getAttribute("aria-selected") === "true")
			.map((option) => option.textContent),
	).toEqual(["Capacity copy"]);
	await pick("Capacity copy");
	await closeEditor();
	const changed = await card("Capacity copy by carrier");
	expect(
		within(changed).getByRole("button", {
			name: "Customise, changed from its preset",
		}),
	).toBeTruthy();
});

function solvedWithStores() {
	current = {
		...current,
		status: "succeeded",
		results_run_id: "run-1",
		component_counts: { generators: 1423, stores: 4, carriers: 2 },
	};
	respond = (body) => ({
		...answer(body),
		component_types: body.component_types ?? ["Generator"],
	});
}

test("ticking a second type lists only the measures both hold and reads the one picked across both", async () => {
	// Arrange
	solvedWithStores();
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Act
	await toggleTypes(popover, "Stores");
	const values = await valueOptions(popover);
	await pick("Supply· MWh");

	// Assert
	expect(within(popover).getByLabelText("Component")).toHaveTextContent(
		"Generators, Stores",
	);
	expect(values).toEqual([
		"Supply· MWh",
		"Capex· MWh",
		"Opex· MWh",
		"Capacity factor· MWh",
	]);
	expect(await selectOptions(popover, "Colour by")).toEqual([
		"None",
		"Component type",
		"Each component",
	]);
	await waitFor(() =>
		expect(sent("supply()")).toContainEqual(
			expect.objectContaining({ component_types: ["Generator", "Store"] }),
		),
	);
});

test("ticking a type that holds the Value keeps it and the X axis, and unticking back to one keeps it", async () => {
	// Arrange
	solvedWithStores();
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");
	await valueOptions(popover);
	await pick("Supply· MWh");
	await choose(popover, "X axis", "Each component");

	// Act
	await toggleTypes(popover, "Stores");
	const across = within(popover).getByLabelText("Value").textContent;
	const x = within(popover).getByLabelText("X axis").textContent;
	await toggleTypes(popover, "Generators");

	// Assert
	expect(across).toContain("Supply");
	expect(x).toContain("Each component");
	expect(within(popover).getByLabelText("Value")).toHaveTextContent("Supply");
	await waitFor(() =>
		expect(sent("supply(Store)")).toContainEqual(
			expect.not.objectContaining({ component_types: expect.anything() }),
		),
	);
});

test("ticking a type that does not hold the Value clears it", async () => {
	// Arrange
	solvedWithStores();
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");
	await valueOptions(popover);
	await pick("Installed capacity· MWh");

	// Act
	await toggleTypes(popover, "Stores");

	// Assert
	expect(within(popover).queryByLabelText("X axis")).toBeNull();
	expect(await valueOptions(popover)).toEqual([
		"Supply· MWh",
		"Capex· MWh",
		"Opex· MWh",
		"Capacity factor· MWh",
	]);
});

test("renaming a measure read across several types keeps the types and the grouping", async () => {
	// Arrange
	solvedWithStores();
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");
	await toggleTypes(popover, "Stores");
	await valueOptions(popover);
	await pick("Supply· MWh");
	await choose(popover, "X axis", "Component type");
	await userEvent.click(
		within(popover).getByRole("button", { name: "Edit formula" }),
	);

	// Act
	await userEvent.type(
		within(popover).getByRole("textbox", { name: "Name" }),
		"Shared supply",
	);
	await userEvent.click(within(popover).getByRole("button", { name: "Apply" }));

	// Assert
	expect(within(popover).getByLabelText("X axis")).toHaveTextContent(
		"Component type",
	);
	await waitFor(() =>
		expect(sent("supply()").at(-1)).toMatchObject({
			component_types: ["Generator", "Store"],
			group_by: ["component_type"],
		}),
	);
});

test("the ticked types, not the types an answer holds, decide the groupings", async () => {
	// Arrange
	solvedWithStores();
	respond = (body) => ({ ...answer(body), component_types: ["Generator"] });
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");
	await toggleTypes(popover, "Stores");
	await valueOptions(popover);

	// Act
	await pick("Supply· MWh");
	await waitFor(() => expect(sent("supply()")).not.toHaveLength(0));

	// Assert
	expect(await selectOptions(popover, "Colour by")).toContain("Component type");
});

test("clearing the Value keeps an X axis of None for the next Value", async () => {
	// Arrange
	solvedWithStores();
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");
	await valueOptions(popover);
	await pick("Installed capacity· MWh");
	await choose(popover, "X axis", "None");
	await toggleTypes(popover, "Stores");

	// Act
	await valueOptions(popover);
	await pick("Supply· MWh");

	// Assert
	expect(within(popover).getByLabelText("X axis")).toHaveTextContent("None");
});

test("a store is not offered the capacity measures a solve never writes for it", async () => {
	// Arrange
	current = {
		...current,
		status: "succeeded",
		results_run_id: "run-1",
		component_counts: { generators: 1423, stores: 4, carriers: 2 },
	};
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");
	await toggleTypes(popover, "Stores", "Generators");

	// Act
	const values = await valueOptions(popover);

	// Assert
	expect(values).toContain("Supply· MWh");
	expect(values).not.toContain("Installed capacity· MWh");
	expect(values).not.toContain("Optimal capacity· MWh");
});

test("a statistic that reads a type the network does not hold is not offered", async () => {
	// Arrange
	current = {
		...current,
		status: "succeeded",
		results_run_id: "run-1",
		derived_values: [{ name: "Link supply", expression: "supply(Link)" }],
	};
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Act
	const values = await valueOptions(popover);

	// Assert
	expect(values).not.toContain("Link supply");
});

test("a saved card whose statistic was edited takes its axes from the formula it holds", async () => {
	// Arrange
	current = {
		...current,
		derived_values: [{ name: "Fuel", expression: "Generator.p_nom * 2" }],
	};
	withChanged("installed-capacity", {
		value: {
			id: "statistic:Fuel",
			name: "Fuel",
			expression: "sum(Generator.p_nom, over=components)",
			unit: null,
		},
		x: "",
	});
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const popover = await customise("Fuel");

	// Assert
	expect(await selectOptions(popover, "X axis")).toEqual(["None"]);
});

test("a time resolution the window rules out stays shown, disabled", async () => {
	// Arrange
	current = { ...current, timesteps: LABELS.slice(0, 24) };
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Availability over time by carrier");

	// Act
	await userEvent.click(within(popover).getByLabelText("Time resolution"));

	// Assert
	expect(within(popover).getByLabelText("Time resolution")).toHaveTextContent(
		"Daily",
	);
	expect(await screen.findByRole("option", { name: "Daily" })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
});

test("a chart opened on its first week still offers every time resolution", async () => {
	// Arrange
	current = {
		...current,
		timesteps: Array.from({ length: 60 * 24 }, (_, hour) =>
			new Date(Date.UTC(2011, 0, 1, hour)).toISOString().slice(0, 16),
		),
	};
	await renderWithRouter({ initialLocation: PAGE });
	await choose(
		await customise("Availability over time by carrier"),
		"Time resolution",
		"As modelled",
	);

	// Act
	const popover = await customise("p_max_pu over time, coloured by carrier");

	// Assert
	expect(await selectOptions(popover, "Time resolution")).toEqual([
		"As modelled",
		"Daily",
		"Weekly",
		"Monthly",
	]);
});

test("the groupings follow the types the answer names", async () => {
	// Arrange
	current = {
		...current,
		derived_values: [
			{
				name: "Rating mix",
				expression: "Line.s_nom * sum(Generator.p_nom, over=components)",
			},
		],
	};
	respond = (body) => ({
		...answer(body),
		component_types: (body.expression ?? "").startsWith("Line.")
			? ["Line"]
			: ["Generator"],
	});
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");
	await userEvent.click(within(popover).getByLabelText("Value"));
	await pick(/Rating mix/);

	// Act
	await waitFor(() =>
		expect(
			sent("Line.s_nom * sum(Generator.p_nom, over=components)"),
		).not.toEqual([]),
	);
	await settle();

	// Assert
	expect(await selectOptions(popover, "X axis")).toEqual([
		"Bus 0",
		"Each component",
		"None",
	]);
});

test("curtailment is offered only for a type that holds what it reads", async () => {
	// Arrange
	current = {
		...current,
		status: "succeeded",
		results_run_id: "run-1",
		component_counts: { generators: 1423, buses: 585, carriers: 2 },
	};
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");
	const generators = await valueOptions(popover);
	await pick(/p_nom\)/);

	// Act
	await toggleTypes(popover, "Buses", "Generators");
	const buses = await valueOptions(popover);

	// Assert
	expect(generators).toContain("Curtailment· MWh");
	expect(buses).not.toContain("Curtailment· MWh");
});

test("the header names a statistic's own type before its answer arrives", async () => {
	// Arrange
	current = {
		...current,
		derived_values: [{ name: "Double rating", expression: "Line.s_nom * 2" }],
	};
	const { held, release } = gate();
	respond = async (body) => {
		if (body.expression === "Line.s_nom * 2") await held;
		return answer(body);
	};
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Act
	await userEvent.click(within(popover).getByLabelText("Value"));
	await pick(/Double rating/);

	// Assert
	const changed = await card("Double rating");
	await within(changed).findByRole("status", { name: /^Loading/ });
	expect(within(changed).getByRole("banner")).toHaveTextContent("Lines");
	await act(async () => release());
});

test("a chart with no x axis colours by its first key rather than laying it along the axis", async () => {
	// Arrange
	const expression = "Generator.p_nom";
	respond = (body) =>
		body.expression === expression && body.group_by?.join() === "carrier"
			? {
					...answer(body),
					keys: [
						{
							by: "carrier",
							values: ["gas", "wind"],
							total: 2,
							has_other: false,
						},
					],
					series: [{ groups: [], values: [5, 7], negative: null }],
				}
			: answer(body);
	withChanged("installed-capacity", {
		value: { id: "statistic:Total", name: "Total", expression, unit: null },
		x: "",
		colour: "carrier",
	});

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const chart = await card("Total, coloured by carrier");
	await waitFor(() =>
		expect(sent(expression)).toContainEqual(
			expect.objectContaining({ group_by: ["carrier"] }),
		),
	);
	expect(
		await within(chart).findByRole("button", { name: "wind", pressed: true }),
	).toBeTruthy();
	expect(
		within(chart).getByRole("button", { name: "gas", pressed: true }),
	).toBeTruthy();
});

test("before a solve no grouping a solve writes is offered, and a saved card grouped by one is left out", async () => {
	// Arrange
	withChanged("capital-cost", { x: "sub_network" });
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Act
	const options = await selectOptions(popover, "X axis");

	// Assert
	expect(options).not.toContain("Sub-network");
	expect(
		screen.queryByRole("region", { name: "capital_cost by sub network" }),
	).toBeNull();
});

test("a built-in worked out from stored measures is not offered where the server keeps none", async () => {
	// Arrange
	current = { ...current, status: "succeeded", results_run_id: "run-1" };
	server.use(
		getGetCapabilitiesMockHandler({
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: {
				is_available: false,
				reason: "storage-keeps-no-measures",
				detail: "This storage keeps no measures.",
			},
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
			mcp_server: { is_available: false, reason: "configured", detail: "" },
		}),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Act
	const values = await valueOptions(popover);

	// Assert
	expect(values).toContain("Curtailment· MWh");
	expect(values).not.toContain("Capacity factor· MWh");
});

test("a statistic with a measure of no stated type offers Each component alone until its answer names the types", async () => {
	// Arrange
	const expression =
		"congestion_rent() / sum(Generator.p_nom, over=components)";
	current = {
		...current,
		status: "succeeded",
		results_run_id: "run-1",
		derived_values: [{ name: "Rent share", expression }],
	};
	const { held, release } = gate();
	respond = async (body) => {
		if (body.expression === expression) await held;
		return answer(body);
	};
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Act
	await userEvent.click(within(popover).getByLabelText("Value"));
	await pick(/Rent share/);

	// Assert
	await waitFor(() =>
		expect(sent(expression)).toContainEqual(
			expect.objectContaining({ group_by: ["time"] }),
		),
	);
	expect(await selectOptions(popover, "X axis")).toEqual([
		"Time",
		"Each component",
		"None",
	]);
	await act(async () => release());
});

test("a chart saved with the retired Others as one bar asks for its largest groups", async () => {
	// Arrange
	withChanged("line-capacity", {
		xLimit: "other" as ChartSettings["xLimit"],
	});

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const chart = await card("Line capacity");
	await within(chart).findByRole("img", { name: "Line capacity" });
	expect(sent("Line.s_nom")).toContainEqual(
		expect.objectContaining({
			limits: { component: { count: GROUPS_KEPT[6] } },
		}),
	);
});

test("an output another type holds under a grouping's name leaves a chart shown before a solve", async () => {
	// Arrange
	current = {
		...current,
		component_counts: { generators: 1423, buses: 585, carriers: 2 },
	};

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(await card("Installed capacity by carrier")).toBeTruthy();
});

const solved = () => {
	current = { ...current, status: "succeeded", results_run_id: "run-1" };
};

async function writeFormula(title: string | RegExp) {
	const popover = await customise(title);
	await userEvent.click(within(popover).getByLabelText("Value"));
	await userEvent.click(
		await screen.findByRole("button", { name: /Write a formula…/ }),
	);
	await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
	return popover;
}

async function apply(popover: HTMLElement, expression: string) {
	await userEvent.type(
		within(popover).getByRole("textbox", { name: "Expression" }),
		expression,
	);
	const button = within(popover).getByRole("button", { name: "Apply" });
	await waitFor(() => expect(button).toBeEnabled());
	await userEvent.click(button);
}

test("Write a formula… at the foot of the Value list opens an empty expression in the drawer", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const panel = await writeFormula("Installed capacity by carrier");

	// Assert
	expect(
		within(panel).getByRole("textbox", { name: "Expression" }),
	).toHaveValue("");
});

test("Edit formula under the Value list opens the card's formula in the formula view", async () => {
	// Arrange
	solved();
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Curtailment by carrier");

	// Act
	await userEvent.click(
		within(popover).getByRole("button", { name: "Edit formula" }),
	);

	// Assert
	expect(
		within(popover).getByRole("heading", { name: "Edit formula" }),
	).toBeVisible();
	expect(
		within(popover).getByRole("textbox", { name: "Expression" }),
	).toHaveValue("curtailment(Generator)");
});

test("Apply changes the card as picking the value would, and survives a reload", async () => {
	// Arrange
	solved();
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await writeFormula("Dispatch over time by carrier");

	// Act
	await apply(panel, "Generator.p_nom");

	// Assert
	await waitFor(() =>
		expect(sent("Generator.p_nom")).toContainEqual(
			expect.objectContaining({ group_by: ["carrier"] }),
		),
	);
	expect(
		sent("Generator.p_nom").some(({ group_by }) => group_by?.includes("time")),
	).toBe(false);
	await expectSaved({
		id: "dispatch",
		value: expect.objectContaining({ expression: "Generator.p_nom" }),
	});
	cleanup();
	bodies = [];
	await renderWithRouter({ initialLocation: PAGE });
	await waitFor(() =>
		expect(sent("Generator.p_nom")).toContainEqual(
			expect.objectContaining({ group_by: ["carrier"] }),
		),
	);
	expect(
		screen.queryByRole("region", { name: "Dispatch over time by carrier" }),
	).toBeNull();
});

test("after Apply the card shows loading, not the old formula's chart, until the new answer arrives", async () => {
	// Arrange
	solved();
	const { held, release } = gate();
	respond = async (body) => {
		if (body.expression === "Generator.p * 2") await held;
		return answer(body);
	};
	await renderWithRouter({ initialLocation: PAGE });
	const chart = await card("Dispatch over time by carrier");
	await within(chart).findByRole("img", {
		name: "Dispatch over time by carrier",
	});
	const panel = await writeFormula("Dispatch over time by carrier");

	// Act
	await apply(panel, "Generator.p * 2");

	// Assert
	await waitFor(() =>
		expect(sent("Generator.p * 2").length).toBeGreaterThan(0),
	);
	expect(
		await within(editing()).findByRole("status", { name: /^Loading/ }),
	).toBeTruthy();
	expect(within(editing()).queryByRole("img")).toBeNull();
	await act(async () => release());
});

test("a formula that reads results keeps Apply off on an unsolved version, and says why", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await writeFormula("Installed capacity by carrier");

	// Act
	await userEvent.type(
		within(panel).getByRole("textbox", { name: "Expression" }),
		"Generator.p",
	);

	// Assert
	expect(
		await within(panel).findByText("Reads results; solve this version first."),
	).toBeTruthy();
	expect(within(panel).getByRole("button", { name: "Apply" })).toBeDisabled();
});

test("a written formula over a type the network lacks keeps its card, which asks for it", async () => {
	// Arrange
	solved();
	current = { ...current, component_counts: { generators: 1423, carriers: 2 } };
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await writeFormula("Installed capacity by carrier");

	// Act
	await apply(panel, "Line.s_nom");

	// Assert
	await waitFor(() => expect(sent("Line.s_nom").length).toBeGreaterThan(0));
});

test("a written plain reference can be edited again, and marks its preset card changed", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await writeFormula("Installed capacity by carrier");

	// Act
	await apply(panel, "Generator.p_nom");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("region", { name: "Installed capacity by carrier" }),
		).toBeNull(),
	);
	const [heading] = screen.getAllByRole("heading", { level: 2 });
	const title = heading?.textContent ?? "";
	await closeEditor();
	expect(
		within(await card(title)).getByRole("button", {
			name: "Customise, changed from its preset",
		}),
	).toBeTruthy();
	const popover = await customise(title);
	expect(
		within(popover).getByRole("button", { name: "Edit formula" }),
	).toBeTruthy();
});

test("a written formula that sums over components offers no Each component", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await writeFormula("Installed capacity by carrier");

	// Act
	await apply(panel, "sum(Generator.p_nom, over=components)");

	// Assert
	await waitFor(() =>
		expect(
			sent("sum(Generator.p_nom, over=components)").length,
		).toBeGreaterThan(0),
	);
	const [heading] = await screen.findAllByRole("heading", { level: 2 });
	const popover = await customise(heading?.textContent ?? "");
	expect(await selectOptions(popover, "X axis")).not.toContain(
		"Each component",
	);
});

test("a formula over time written on a pie keeps it off the time axis", async () => {
	// Arrange
	withCards([
		changedPreset("dispatch", {
			id: "pie",
			preset: null,
			result: false,
			value: {
				id: "attribute:Generator.p_max_pu",
				name: "Availability",
				expression: "Generator.p_max_pu",
				unit: null,
			},
			x: "time",
			colour: null,
			type: "pie",
		}),
	]);
	await renderWithRouter({ initialLocation: PAGE });
	const [heading] = await screen.findAllByRole("heading", { level: 2 });
	const panel = await writeFormula(heading?.textContent ?? "");

	// Act
	await apply(panel, "Generator.p_max_pu * 2");

	// Assert
	await waitFor(() =>
		expect(sent("Generator.p_max_pu * 2").length).toBeGreaterThan(0),
	);
	expect(
		sent("Generator.p_max_pu * 2").map(({ group_by }) => group_by?.[0]),
	).not.toContain("time");
});

test("on an unsolved version a formula over a type the network lacks keeps Apply off, as it may read results", async () => {
	// Arrange
	current = { ...current, component_counts: { generators: 1423, carriers: 2 } };
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await writeFormula("Installed capacity by carrier");

	// Act
	await userEvent.type(
		within(panel).getByRole("textbox", { name: "Expression" }),
		"Line.p0",
	);

	// Assert
	expect(
		await within(panel).findByText("Reads results; solve this version first."),
	).toBeTruthy();
	expect(within(panel).getByRole("button", { name: "Apply" })).toBeDisabled();
});

test("a written formula is named by its expression and labelled with the unit the server answers", async () => {
	// Arrange
	respond = (body) => ({ ...answer(body), unit: "MW" });
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await writeFormula("Installed capacity by carrier");

	// Act
	await apply(panel, "Generator.p_nom * 2");

	// Assert
	const chart = await card("Generator.p_nom * 2 by carrier");
	expect(await within(chart).findByText("MW")).toBeTruthy();
});

test("a unit given to a written formula labels the chart over the server's, and Edit formula shows it again", async () => {
	// Arrange
	respond = (body) => ({ ...answer(body), unit: "MW" });
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await writeFormula("Installed capacity by carrier");
	await userEvent.type(
		within(panel).getByRole("textbox", { name: "Unit" }),
		"kW",
	);

	// Act
	await apply(panel, "Generator.p_nom * 1000");

	// Assert
	const chart = await card("Generator.p_nom * 1000 by carrier");
	expect(await within(chart).findByText("kW")).toBeTruthy();
	expect(within(chart).queryByText("MW")).toBeNull();
	await userEvent.click(
		within(panel).getByRole("button", { name: "Edit formula" }),
	);
	expect(within(panel).getByRole("textbox", { name: "Unit" })).toHaveValue(
		"kW",
	);
});

test("clearing a written formula's unit brings the server's unit back", async () => {
	// Arrange
	respond = (body) => ({ ...answer(body), unit: "MW" });
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await writeFormula("Installed capacity by carrier");
	await userEvent.type(
		within(panel).getByRole("textbox", { name: "Unit" }),
		"kW",
	);
	await apply(panel, "Generator.p_nom * 1000");
	const chart = await card("Generator.p_nom * 1000 by carrier");
	await within(chart).findByText("kW");
	await userEvent.click(
		within(panel).getByRole("button", { name: "Edit formula" }),
	);

	// Act
	await userEvent.clear(within(panel).getByRole("textbox", { name: "Unit" }));
	await userEvent.click(within(panel).getByRole("button", { name: "Apply" }));

	// Assert
	expect(await within(chart).findByText("MW")).toBeTruthy();
	expect(within(chart).queryByText("kW")).toBeNull();
});

test("Edit formula on a custom statistic shows the unit its author gave it", async () => {
	// Arrange
	current = {
		...current,
		derived_values: [
			{
				name: "Capacity in GW",
				expression: "Generator.p_nom / 1000",
				unit: "GW",
			},
		],
	};
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");
	await userEvent.click(within(popover).getByLabelText("Value"));
	await pick(/Capacity in GW/);

	// Act
	await userEvent.click(
		within(popover).getByRole("button", { name: "Edit formula" }),
	);

	// Assert
	expect(within(popover).getByRole("textbox", { name: "Unit" })).toHaveValue(
		"GW",
	);
});

test("Edit formula on a built-in value leaves the Unit field empty, so a changed expression takes the unit worked out for it", async () => {
	// Arrange
	solved();
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");
	await userEvent.click(within(popover).getByLabelText("Value"));
	await pick(/^Curtailment/);

	// Act
	await userEvent.click(
		within(popover).getByRole("button", { name: "Edit formula" }),
	);

	// Assert
	expect(
		within(popover).getByRole("textbox", { name: "Expression" }),
	).toHaveValue("curtailment(Generator)");
	expect(within(popover).getByRole("textbox", { name: "Unit" })).toHaveValue(
		"",
	);
});

test("the Unit field's placeholder is the unit the check works out, and No unit where it works out none", async () => {
	// Arrange
	server.use(
		getCheckNetworkDerivedValuesMockHandler(async ({ request }) => {
			const { derived_values } = (await request.json()) as {
				derived_values: { expression: string }[];
			};
			const reads = derived_values[0]?.expression ?? "";
			return {
				derived_values: [
					{
						name: "formula",
						problems: [],
						unit: reads.endsWith(")") ? "MW" : null,
					},
				],
			};
		}),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await writeFormula("Installed capacity by carrier");
	const unit = within(panel).getByRole("textbox", { name: "Unit" });

	// Act
	await userEvent.type(
		within(panel).getByRole("textbox", { name: "Expression" }),
		"sum(Generator.p_nom)",
	);

	// Assert
	await waitFor(() => expect(unit).toHaveAttribute("placeholder", "MW"));

	// Act
	await userEvent.type(
		within(panel).getByRole("textbox", { name: "Expression" }),
		" * 2",
	);

	// Assert
	await waitFor(() => expect(unit).toHaveAttribute("placeholder", "No unit"));
});

test("on an earlier version the Value list offers no Write a formula…, and View formula shows it read-only with no Apply", async () => {
	// Arrange
	solved();
	await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal/versions/v6/visualisation",
	});
	const popover = await customise("Curtailment by carrier");
	await userEvent.click(within(popover).getByLabelText("Value"));
	await screen.findByRole("listbox");
	expect(screen.queryByRole("button", { name: /Write a formula…/ })).toBeNull();
	await userEvent.click(within(popover).getByLabelText("Value"));
	await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());

	// Act
	await userEvent.click(
		within(popover).getByRole("button", { name: "View formula" }),
	);

	// Assert
	expect(
		within(popover).getByRole("heading", { name: "View formula" }),
	).toBeVisible();
	expect(
		within(popover).getByRole("textbox", { name: "Expression" }),
	).toHaveAttribute("readonly");
	expect(within(popover).queryByRole("button", { name: "Apply" })).toBeNull();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(screen.getByRole("complementary", { name: "Customise" })).toBe(
		popover,
	);
	expect(
		within(popover).queryByRole("textbox", { name: "Expression" }),
	).toBeNull();
});

test("Cancel closes the formula and leaves the card's value as it was", async () => {
	// Arrange
	solved();
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Curtailment by carrier");
	await userEvent.click(
		within(popover).getByRole("button", { name: "Edit formula" }),
	);
	await userEvent.type(
		within(popover).getByRole("textbox", { name: "Expression" }),
		" * 2",
	);

	// Act
	await userEvent.click(
		within(popover).getByRole("button", { name: "Cancel" }),
	);

	// Assert
	expect(
		within(popover).queryByRole("textbox", { name: "Expression" }),
	).toBeNull();
	expect(sent("curtailment(Generator) * 2")).toEqual([]);
});

test("a formula applied over another type heads its card with that type", async () => {
	// Arrange
	respond = (body) => ({
		...answer(body),
		component_types: (body.expression ?? "").startsWith("Line")
			? ["Line"]
			: ["Generator"],
	});
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await writeFormula("Installed capacity by carrier");

	// Act
	await apply(panel, "Line.s_nom");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("region", { name: "Installed capacity by carrier" }),
		).toBeNull(),
	);
	const [heading] = screen.getAllByRole("heading", { level: 2 });
	const chart = await card(heading?.textContent ?? "");
	expect(await within(chart).findByText("Lines")).toBeTruthy();
	expect(within(chart).queryByText("852")).toBeNull();
});

test("on an unsolved version a port of an output family keeps Apply off", async () => {
	// Arrange
	current = {
		...current,
		component_counts: { generators: 1423, links: 3, carriers: 2 },
	};
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await writeFormula("Installed capacity by carrier");

	// Act
	await userEvent.type(
		within(panel).getByRole("textbox", { name: "Expression" }),
		"Link.p2",
	);

	// Assert
	expect(
		await within(panel).findByText("Reads results; solve this version first."),
	).toBeTruthy();
	expect(within(panel).getByRole("button", { name: "Apply" })).toBeDisabled();
});

test("a formula applied over one other type moves Component to that type", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await writeFormula("Installed capacity by carrier");

	// Act
	await apply(panel, "Line.s_nom");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("region", { name: "Installed capacity by carrier" }),
		).toBeNull(),
	);
	const [heading] = screen.getAllByRole("heading", { level: 2 });
	const popover = await customise(heading?.textContent ?? "");
	expect(within(popover).getByLabelText("Component")).toHaveTextContent(
		"Lines",
	);
});

test("a formula over several lines keeps its line breaks in the editor, and an unchanged Apply keeps the statistic", async () => {
	// Arrange
	const multiline = "Generator.p_nom\n* 2";
	current = {
		...current,
		derived_values: [{ name: "Doubled", expression: multiline }],
	};
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");
	await userEvent.click(within(popover).getByLabelText("Value"));
	await pick(/Doubled/);
	await userEvent.click(
		within(popover).getByRole("button", { name: "Edit formula" }),
	);
	expect(
		within(popover).getByRole("textbox", { name: "Expression" }),
	).toHaveValue(multiline);
	const button = within(popover).getByRole("button", { name: "Apply" });
	await waitFor(() => expect(button).toBeEnabled());

	// Act
	await userEvent.click(button);

	// Assert
	await expectSaved({
		value: expect.objectContaining({
			id: "statistic:Doubled",
			expression: multiline,
		}),
	});
});

test("Write a formula… swaps the drawer to the formula view, with the expression focused and no other option", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const drawer = await writeFormula("Installed capacity by carrier");

	// Assert
	expect(
		within(drawer).getByRole("heading", { name: "Write a formula" }),
	).toBeVisible();
	expect(screen.queryByRole("listbox")).toBeNull();
	expect(within(drawer).queryByLabelText("Value")).toBeNull();
	expect(
		within(drawer).getByRole("button", { name: "Back to Customise" }),
	).toBeTruthy();
	await waitFor(() =>
		expect(
			within(drawer).getByRole("textbox", { name: "Expression" }),
		).toHaveFocus(),
	);
});

test("Back discards the formula and returns to the form, focusing the Value list", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await writeFormula("Installed capacity by carrier");
	await userEvent.type(
		within(drawer).getByRole("textbox", { name: "Expression" }),
		"Generator.p_nom * 3",
	);

	// Act
	await userEvent.click(
		within(drawer).getByRole("button", { name: "Back to Customise" }),
	);

	// Assert
	expect(screen.getByRole("complementary", { name: "Customise" })).toBe(drawer);
	expect(
		within(drawer).queryByRole("textbox", { name: "Expression" }),
	).toBeNull();
	await waitFor(() =>
		expect(within(drawer).getByLabelText("Value")).toHaveFocus(),
	);
	expect(sent("Generator.p_nom * 3")).toEqual([]);
});

test("Apply returns to the form, focuses the Value list and tints its row", async () => {
	// Arrange
	solved();
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await writeFormula("Dispatch over time by carrier");

	// Act
	await apply(drawer, "Generator.p_nom * 2");

	// Assert
	expect(screen.getByRole("complementary", { name: "Customise" })).toBe(drawer);
	const value = within(drawer).getByLabelText("Value");
	await waitFor(() => expect(value).toHaveFocus());
	expect(value.closest(".bg-brand-soft")).not.toBeNull();
	expect(within(drawer).getByTitle("Generator.p_nom * 2")).toBeVisible();
	expect(
		within(drawer).getByRole("button", { name: "Edit formula" }),
	).toBeTruthy();
});

test("a formula the server's check finds an error in keeps Apply off and says what is wrong", async () => {
	// Arrange
	server.use(
		getCheckNetworkDerivedValuesMockHandler({
			derived_values: [
				{
					name: "formula",
					problems: [
						{
							severity: "error",
							message: "Generator has no attribute p_nomm.",
							position: 10,
							end: 16,
						},
					],
					unit: null,
				},
			],
		}),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await writeFormula("Installed capacity by carrier");

	// Act
	await userEvent.type(
		within(popover).getByRole("textbox", { name: "Expression" }),
		"Generator.p_nomm",
	);

	// Assert
	expect(
		await within(popover).findByText("Generator has no attribute p_nomm."),
	).toBeTruthy();
	expect(within(popover).getByRole("button", { name: "Apply" })).toBeDisabled();
});

test("a formula the check only warns about can be applied", async () => {
	// Arrange
	server.use(
		getCheckNetworkDerivedValuesMockHandler({
			derived_values: [
				{
					name: "formula",
					problems: [
						{
							severity: "warning",
							message: "Some generators have no efficiency.",
							position: null,
							end: null,
						},
					],
					unit: null,
				},
			],
		}),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await writeFormula("Installed capacity by carrier");

	// Act
	await apply(popover, "Generator.p_nom * Generator.efficiency");

	// Assert
	await waitFor(() =>
		expect(
			sent("Generator.p_nom * Generator.efficiency").length,
		).toBeGreaterThan(0),
	);
});

test("a check that fails says why and keeps Apply off", async () => {
	// Arrange
	server.use(
		getCheckNetworkDerivedValuesMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/unavailable",
					title: "Unavailable",
					status: 503,
					detail: "The checker is down.",
				},
				{
					status: 503,
					headers: { "Content-Type": "application/problem+json" },
				},
			);
		}),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await writeFormula("Installed capacity by carrier");

	// Act
	await userEvent.type(
		within(popover).getByRole("textbox", { name: "Expression" }),
		"Generator.p_nom * 2",
	);

	// Assert
	expect(
		await within(popover).findByText(/The checker is down\./),
	).toBeTruthy();
	expect(within(popover).getByRole("button", { name: "Apply" })).toBeDisabled();
});

test("Escape in the formula view returns to the form, not out of Customise", async () => {
	// Arrange
	solved();
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Curtailment by carrier");
	await userEvent.click(
		within(popover).getByRole("button", { name: "Edit formula" }),
	);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(screen.getByRole("complementary", { name: "Customise" })).toBe(
		popover,
	);
	expect(
		within(popover).queryByRole("textbox", { name: "Expression" }),
	).toBeNull();
	await waitFor(() =>
		expect(
			within(popover).getByRole("button", { name: "Edit formula" }),
		).toHaveFocus(),
	);
});

test("Customise with a formula open has no accessibility violations", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await writeFormula("Installed capacity by carrier");
	await userEvent.type(
		within(popover).getByRole("textbox", { name: "Expression" }),
		"Generator.p_nom",
	);
	await within(popover).findByText("Checks out");
	await userEvent.tab();
	await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());

	// Assert
	expect((await axe.run(popover)).violations).toEqual([]);
});

test("a second Write a formula… in a row starts from an empty box again", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await writeFormula("Installed capacity by carrier");
	await userEvent.type(
		within(popover).getByRole("textbox", { name: "Expression" }),
		"Generator.p_nom",
	);

	// Act
	await userEvent.click(
		within(popover).getByRole("button", { name: "Back to Customise" }),
	);
	await userEvent.click(within(popover).getByLabelText("Value"));
	await userEvent.click(
		await screen.findByRole("button", { name: /Write a formula…/ }),
	);

	// Assert
	expect(
		within(popover).getByRole("textbox", { name: "Expression" }),
	).toHaveValue("");
});

test("Apply stays off in a new formula until something is written", async () => {
	// Act
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await writeFormula("Installed capacity by carrier");

	// Assert
	expect(within(popover).getByRole("button", { name: "Apply" })).toBeDisabled();
});

test("a second Apply while the Value row is tinted keeps the tint for its own 1.2 seconds", async () => {
	// Arrange
	solved();
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await writeFormula("Dispatch over time by carrier");
	await userEvent.type(
		within(drawer).getByRole("textbox", { name: "Expression" }),
		"Generator.p_nom * 2",
	);
	const first = within(drawer).getByRole("button", { name: "Apply" });
	await waitFor(() => expect(first).toBeEnabled());
	const tinted = () =>
		within(drawer).getByLabelText("Value").closest(".bg-brand-soft") !== null;
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	await act(async () => fireEvent.click(first));
	act(() => vi.advanceTimersByTime(900));
	fireEvent.click(within(drawer).getByRole("button", { name: "Edit formula" }));

	// Act
	await act(async () =>
		fireEvent.click(within(drawer).getByRole("button", { name: "Apply" })),
	);
	act(() => vi.advanceTimersByTime(1000));

	// Assert
	expect(tinted()).toBe(true);
	act(() => vi.advanceTimersByTime(300));
	expect(tinted()).toBe(false);
});

test("Back from Edit formula returns the focus to Edit formula", async () => {
	// Arrange
	solved();
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await customise("Curtailment by carrier");
	await userEvent.click(
		within(drawer).getByRole("button", { name: "Edit formula" }),
	);

	// Act
	await userEvent.click(
		within(drawer).getByRole("button", { name: "Back to Customise" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			within(drawer).getByRole("button", { name: "Edit formula" }),
		).toHaveFocus(),
	);
});

test("closing Customise drops an unapplied formula, so it opens on the form again", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await writeFormula("Installed capacity by carrier");
	await userEvent.type(
		within(drawer).getByRole("textbox", { name: "Expression" }),
		"Generator.p_nom * 3",
	);

	// Act
	await userEvent.click(
		within(drawer).getByRole("button", { name: "Hide settings" }),
	);
	const reopened = await customise("Installed capacity by carrier");

	// Assert
	expect(
		within(reopened).queryByRole("textbox", { name: "Expression" }),
	).toBeNull();
	expect(within(reopened).getByLabelText("Value")).toBeTruthy();
});

test("the formula view's footer holds Cancel and Apply alone", async () => {
	// Act
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await writeFormula("Installed capacity by carrier");

	// Assert
	expect(
		within(drawer).queryByRole("button", { name: "Reset to preset" }),
	).toBeNull();
	expect(within(drawer).getByRole("button", { name: "Cancel" })).toBeTruthy();
	expect(within(drawer).getByRole("button", { name: "Apply" })).toBeTruthy();
});

test("a written formula takes the name given above it, which Edit formula shows again", async () => {
	// Arrange
	solved();
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await writeFormula("Dispatch over time by carrier");
	await userEvent.type(
		within(panel).getByRole("textbox", { name: "Name" }),
		"Coal capacity",
	);

	// Act
	await apply(panel, "Generator.p_nom * 2");

	// Assert
	await screen.findByRole("heading", { name: /^Coal capacity/ });
	await userEvent.click(
		within(panel).getByRole("button", { name: "Edit formula" }),
	);
	expect(within(panel).getByRole("textbox", { name: "Name" })).toHaveValue(
		"Coal capacity",
	);
});

test("a written formula's limit line keeps the formula's case", async () => {
	// Arrange
	respond = (body) =>
		body.expression === "Line.s_nom * 2"
			? {
					...answer(body),
					component_types: ["Line"],
					keys: [
						{
							by: "component",
							values: Array.from({ length: 20 }, (_, at) => `line ${at}`),
							total: 852,
							has_other: false,
						},
					],
					series: [
						{
							groups: [],
							values: Array.from({ length: 20 }, () => 5),
							negative: null,
						},
					],
				}
			: answer(body);
	current = { ...current, component_counts: { lines: 852 } };
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await writeFormula("Line capacity");

	await apply(panel, "Line.s_nom * 2");

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Show all 852" }),
	);

	// Assert
	expect(
		await screen.findByText("All 852 lines, by Line.s_nom * 2"),
	).toBeInTheDocument();
});

// Count answers: every value of a key, and halved under any condition, which stands for
// the other rows' narrowing.
const COUNTS: Record<string, Record<string, number>> = {
	carrier: { coal: 31, solar: 263, onwind: 263, nuclear: 0 },
	bus: Object.fromEntries(
		Array.from({ length: 70 }, (_, at) => [`b${at}`, 70 - at]),
	),
	"bus.country": {},
};

function counted(body: ValueQuery): GroupedValues | undefined {
	if (body.aggregate !== "count") return undefined;
	const narrowed = (body.filter?.conditions ?? []).length > 0;
	const [key] = body.group_by ?? [];
	const table = key === undefined ? { all: 3698 } : (COUNTS[key] ?? {});
	const values = Object.keys(table);
	return {
		version_id: "v7",
		results_run_id: null,
		expression: "",
		unit: null,
		varies_over_time: false,
		component_types: ["Generator"],
		aggregate: "count",
		time: null,
		keys:
			key === undefined
				? []
				: [{ by: key, values, total: values.length, has_other: false }],
		series: [
			{
				groups: [],
				values: Object.values(table).map((count) =>
					narrowed ? (key === undefined ? 526 : Math.floor(count / 2)) : count,
				),
				negative: null,
			},
		],
		ignored_page_keys: [],
		columns: [],
	};
}

function withFilter(
	conditions: ChartSettings["filter"]["conditions"],
	match: ChartSettings["filter"]["match"] = "all",
	change: Partial<ChartSettings> = {},
) {
	withCards([
		changedPreset("installed-capacity", {
			filter: { match, conditions },
			...change,
		}),
	]);
}

const row = (
	key: string,
	values: (string | null)[],
	operator: ChartSettings["filter"]["conditions"][number]["operator"] = "in",
) => ({ id: `row-${key}-${operator}`, key, operator, values });

function addField(token: string, ...added: FieldDescription[]) {
	const held = FIELDS[token] ?? [];
	FIELDS[token] = [...held, ...added];
	onTestFinished(() => {
		FIELDS[token] = held;
	});
}

const matchLine = (text: string) => (_: string, element: Element | null) =>
	element?.tagName === "P" && element.textContent === text;

function withBuses() {
	current = {
		...current,
		component_counts: { ...current.component_counts, buses: 5 },
	};
}

function sentFilters() {
	return sent("Generator.p_nom").map(({ filter }) => filter);
}

async function filtersTab(title: string | RegExp) {
	const drawer = await customise(title);
	await userEvent.click(within(drawer).getByRole("tab", { name: /^Filters/ }));
	return drawer;
}

async function addFilter(drawer: HTMLElement, item: string | RegExp) {
	await userEvent.click(
		within(drawer).getByRole("combobox", { name: "Add filter" }),
	);
	await userEvent.click(await screen.findByRole("option", { name: item }));
}

async function picker(drawer: HTMLElement, field: string) {
	await userEvent.click(within(drawer).getByRole("button", { name: field }));
	return screen.findByRole("dialog", { name: /^Choose/ });
}

const checkboxes = (dialog: HTMLElement) =>
	within(dialog)
		.getAllByRole("checkbox")
		.map((box) => box.getAttribute("aria-label"));

beforeEach(() => {
	const chart = respond;
	respond = (body) => counted(body) ?? chart(body);
});

test("the Filters tab carries the rows applied as a badge, and the Customise dot and tooltip say how many", async () => {
	// Arrange
	withFilter([row("carrier", ["solar"]), row("bus", [])]);
	await renderWithRouter({ initialLocation: PAGE });
	const filtered = await card("Installed capacity by carrier for solar");
	const button = within(filtered).getByRole("button", {
		name: "Customise, 1 filter on",
	});

	// Act
	await userEvent.hover(button);

	// Assert
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent("Customise · 1 filter on"),
	);
	await userEvent.click(button);
	const drawer = await screen.findByRole("complementary", {
		name: "Customise",
	});
	expect(within(drawer).getByRole("tab", { name: "Filters 1" })).toBeTruthy();
	expect(within(drawer).getByRole("tab", { name: "Chart" })).toBeTruthy();
});

test("Add filter adds a row on the attribute picked, which applies once a value is chosen in the picker", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier");

	// Act
	await addFilter(drawer, /^Carrier carrier/);

	// Assert
	expect(within(drawer).getByText("Choose carriers…")).toBeTruthy();
	expect(
		within(drawer).getByText(
			"Not applied until you choose at least one carrier",
		),
	).toBeTruthy();
	expect(sentFilters().every((filter) => filter === undefined)).toBe(true);

	// Act
	const dialog = await picker(drawer, "Carrier values");
	await userEvent.click(
		await within(dialog).findByRole("checkbox", { name: "solar" }),
	);
	await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));

	// Assert
	await waitFor(() =>
		expect(sentFilters()).toContainEqual({
			component_type: "Generator",
			match: "all",
			conditions: [{ key: "carrier", operator: "in", values: ["solar"] }],
		}),
	);
	expect(screen.queryByRole("dialog", { name: /^Choose/ })).toBeNull();
	await card("Installed capacity by carrier for solar");
});

test("the match line counts what the rows keep of the type, and Clear all removes every row", async () => {
	// Arrange
	withFilter([row("carrier", ["solar"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier for solar");
	await within(drawer).findByText(matchLine("526 of 3,698 generators"));

	// Act
	await userEvent.click(
		within(drawer).getByRole("button", { name: "Clear all" }),
	);

	// Assert
	await within(drawer).findByText(matchLine("3,698 of 3,698 generators"));
	expect(within(drawer).queryByRole("button", { name: /^Remove/ })).toBeNull();
	await card("Installed capacity by carrier");
});

test("the and/or pill switches how every row joins", async () => {
	// Arrange
	withFilter([row("carrier", ["solar"]), row("bus", ["b1"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab(/^Installed capacity by carrier for solar/);

	const pill = within(drawer).getByRole("button", { name: "and" });
	expect(pill).toHaveAccessibleDescription(
		"Every filter must match. Switch to any.",
	);

	// Act
	await userEvent.click(pill);

	// Assert
	expect(
		within(drawer).getByRole("button", { name: "or" }),
	).toHaveAccessibleDescription("Any filter can match. Switch to every.");
	await waitFor(() => expect(sentFilters().at(-1)?.match).toBe("any"));
});

test("the operator menu says what each choice charts, and is none of sends not in", async () => {
	// Arrange
	withFilter([row("carrier", ["coal"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier for coal");

	// Act
	await userEvent.click(
		within(drawer).getByRole("button", { name: "Carrier operator" }),
	);
	const items = (await screen.findAllByRole("menuitemradio")).map(
		(item) => item.textContent,
	);
	await userEvent.click(
		screen.getByRole("menuitemradio", { name: /^is none of/ }),
	);

	// Assert
	expect(items).toEqual([
		"is any ofChart only these",
		"is none ofChart everything except these",
	]);
	await waitFor(() =>
		expect(sentFilters().at(-1)?.conditions?.[0]?.operator).toBe("not in"),
	);
});

test("changing a row's attribute empties its values, and Remove takes the row away", async () => {
	// Arrange
	withFilter([row("carrier", ["coal"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier for coal");

	// Act
	await userEvent.click(
		within(drawer).getByRole("combobox", { name: "Carrier attribute" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /^Bus bus/ }),
	);

	// Assert
	expect(await within(drawer).findByText("Choose buses…")).toBeTruthy();

	// Act
	await userEvent.click(
		within(drawer).getByRole("button", { name: "Remove the Bus filter" }),
	);

	// Assert
	expect(within(drawer).queryByText("Choose buses…")).toBeNull();
});

test("a yes/no row is a Yes | No toggle, sent in the route's own spelling", async () => {
	// Arrange
	addField(
		"generators",
		field("p_nom_extendable", "Extendable", { value_type: "bool" }),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier");

	// Act
	await addFilter(drawer, /^Extendable p_nom_extendable/);
	await userEvent.click(within(drawer).getByRole("button", { name: "No" }));

	// Assert
	await waitFor(() =>
		expect(sentFilters().at(-1)?.conditions).toEqual([
			{ key: "p_nom_extendable", operator: "in", values: ["False"] },
		]),
	);
});

test("a number row starts on Greater than, is not applied while empty, repeats on one field, and sends its comparison", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier");

	// Act
	await addFilter(drawer, /^Capacity p_nom/);

	// Assert
	expect(
		within(drawer).getByRole("button", { name: "Capacity operator" }),
	).toHaveTextContent("Greater than");
	expect(
		within(drawer).getByText("Not applied until you enter a number"),
	).toBeTruthy();
	expect(within(drawer).getByText("MW")).toBeTruthy();

	// Act
	await userEvent.type(
		within(drawer).getByRole("textbox", { name: "Capacity" }),
		"1,000x",
	);
	await userEvent.click(
		within(drawer).getByRole("button", { name: "Capacity operator" }),
	);
	const items = (await screen.findAllByRole("menuitemradio")).map(
		(item) => item.textContent,
	);
	await userEvent.click(
		screen.getByRole("menuitemradio", { name: /^Less than or equal to/ }),
	);
	await addFilter(drawer, /^Capacity p_nom/);

	// Assert
	expect(items).toEqual([
		"Equals=",
		"Does not equal≠",
		"Greater than>",
		"Greater than or equal to≥",
		"Less than<",
		"Less than or equal to≤",
	]);
	expect(
		within(drawer).getAllByRole("textbox", { name: "Capacity" }),
	).toHaveLength(2);
	await waitFor(() =>
		expect(sentFilters().at(-1)?.conditions).toEqual([
			{ key: "p_nom", operator: "<=", values: ["1000"] },
		]),
	);
});

test("the attribute menu lists the type's own fields, then each through a reference, marks numbers and yes/no, and a text field in use", async () => {
	// Arrange
	addField(
		"generators",
		field("p_nom_extendable", "Extendable", { value_type: "bool" }),
	);
	addField(
		"buses",
		field("country", "Country", { value_type: "string" }),
		field("v_nom", "Voltage", { unit: "kV" }),
	);
	withFilter([row("carrier", ["coal"])]);
	withBuses();
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier for coal");

	// Act
	await userEvent.click(
		within(drawer).getByRole("combobox", { name: "Add filter" }),
	);
	const menu = await screen.findByRole("listbox");

	// Assert
	expect(
		within(menu)
			.getAllByRole("group")
			.map((group) => [
				group.getAttribute("aria-labelledby") &&
					document.getElementById(group.getAttribute("aria-labelledby") ?? "")
						?.textContent,
				...within(group)
					.getAllByRole("option")
					.map((item) => item.textContent),
			]),
	).toEqual([
		[
			"Generator",
			"Carrier carrierIn use",
			"Bus bus",
			"Capacity p_nomnumber · MW",
			"Marginal cost marginal_costnumber",
			"Capital cost capital_costnumber",
			"Efficiency efficiencynumber",
			"Extendable p_nom_extendableyes / no",
		],
		[
			"Through its carrier",
			"Carrier co2 emissions carrier.co2_emissionsnumber",
		],
		[
			"Through its bus",
			"Bus country bus.country",
			"Bus voltage bus.v_nomnumber · kV",
		],
	]);
	expect(
		within(menu).getByRole("option", { name: /^Carrier carrier/ }),
	).toHaveAttribute("aria-disabled", "true");
});

test("the attribute menu searches labels and keys", async () => {
	// Arrange
	addField("buses", field("v_nom", "Voltage", { unit: "kV" }));
	withBuses();
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier");
	await userEvent.click(
		within(drawer).getByRole("combobox", { name: "Add filter" }),
	);

	// Act
	await userEvent.type(
		await screen.findByRole("combobox", { name: "Search attributes" }),
		"v_nom",
	);

	// Assert
	expect(
		within(screen.getByRole("listbox"))
			.getAllByRole("option")
			.map((option) => option.textContent),
	).toEqual(["Bus voltage bus.v_nomnumber · kV"]);
});

test("the Filters tab is disabled, with its reason, on a card that is not one component type", async () => {
	// Arrange
	withFilter([], "all", {
		value: {
			id: "formula:mixed",
			name: "mixed",
			expression: "Generator.p_nom + Line.s_nom",
			unit: null,
		},
	});
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await customise("mixed by carrier");
	const tab = within(drawer).getByRole("tab", { name: /^Filters/ });

	// Act
	await userEvent.hover(tab);

	// Assert
	expect(tab).toHaveAttribute("aria-disabled", "true");
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent("Filters need a chart of one component type."),
	);
});

test("on an earlier version every filter control is read-only", async () => {
	// Arrange
	withFilter([row("carrier", ["coal"]), row("p_nom", ["5"], ">")]);
	await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal/versions/v6/visualisation",
	});

	// Act
	const drawer = await filtersTab(/^Installed capacity by carrier for coal/);

	// Assert
	for (const name of ["Carrier attribute", "Add filter"])
		expect(within(drawer).getByRole("combobox", { name })).toBeDisabled();
	for (const name of [
		"Carrier operator",
		"Carrier values",
		"Remove the Carrier filter",
		"and",
		"Clear all",
		"Capacity operator",
	])
		expect(within(drawer).getByRole("button", { name })).toBeDisabled();
	expect(
		within(drawer).getByRole("textbox", { name: "Capacity" }),
	).toBeDisabled();
});

test("the picker lists every value by count, most first, with those at 0 and a saved value the version lacks", async () => {
	// Arrange
	withFilter([row("carrier", ["gone"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier for gone");

	// Act
	const dialog = await picker(drawer, "Carrier values");

	// Assert
	await waitFor(() =>
		expect(checkboxes(dialog)).toEqual([
			"solar",
			"onwind",
			"coal",
			"nuclear",
			"gone",
		]),
	);
	expect(within(dialog).getByText("Most generators first")).toBeTruthy();
	expect(
		within(dialog).getByText(
			"1 of 5 selected · counts allow for the other filters",
		),
	).toBeTruthy();
});

const EVERY = { component_type: "Generator", match: "all", conditions: [] };

test.each<[ChartSettings["filter"]["match"], string, string, object[]]>([
	[
		"all",
		"131",
		"1 of 4 selected · counts allow for the other filters",
		[
			EVERY,
			{
				component_type: "Generator",
				match: "all",
				conditions: [{ key: "bus", operator: "in", values: ["b1"] }],
			},
		],
	],
	["any", "263", "1 of 4 selected", [EVERY]],
])(
	"in %s mode the picker counts %s solar, says %s, and sends exactly these counts",
	async (match, solarCount, line, filters) => {
		// Arrange
		withFilter([row("carrier", ["coal"]), row("bus", ["b1"])], match);
		await renderWithRouter({ initialLocation: PAGE });
		const drawer = await filtersTab(/^Installed capacity by carrier/);

		// Act
		const dialog = await picker(drawer, "Carrier values");

		// Assert
		const solar = await within(dialog).findByRole("checkbox", {
			name: "solar",
		});
		await waitFor(() => expect(solar).toHaveAccessibleDescription(solarCount));
		expect(within(dialog).getByText(line)).toBeTruthy();
		const sentCounts = new Set(
			bodies
				.filter(
					(body) =>
						body.aggregate === "count" && body.group_by?.[0] === "carrier",
				)
				.map(({ filter }) => JSON.stringify(filter)),
		);
		expect([...sentCounts].map((each) => JSON.parse(each))).toEqual(filters);
	},
);

test("search finds labels and raw values, Select all N adds every match, Clear empties the row", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler(({ params }) => {
			const items =
				String(params.type) === "carriers"
					? [
							{
								component_type: "Carrier",
								name: "onwind",
								nice_name: "Onshore wind",
							},
						]
					: [];
			return {
				version_id: "v7",
				items,
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier");
	await addFilter(drawer, /^Carrier carrier/);
	const dialog = await picker(drawer, "Carrier values");
	await within(dialog).findAllByRole("checkbox");
	const search = within(dialog).getByRole("searchbox");

	// Act
	await userEvent.type(search, "wind");
	const byLabel = checkboxes(dialog);
	await userEvent.clear(search);
	await userEvent.type(search, "onw");
	const byValue = checkboxes(dialog);
	await userEvent.clear(search);
	await userEvent.type(search, "n");
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Select all 2" }),
	);

	// Assert
	expect(byLabel).toEqual(["Onshore wind"]);
	expect(byValue).toEqual(["Onshore wind"]);
	await waitFor(() =>
		expect(sentFilters().at(-1)?.conditions?.[0]?.values).toEqual([
			"onwind",
			"nuclear",
		]),
	);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Clear" }));

	// Assert
	expect(
		within(dialog)
			.getAllByRole("checkbox")
			.some((box) => box.getAttribute("aria-checked") === "true"),
	).toBe(false);
	await card("Installed capacity by carrier");
});

test("the picker shows every value, and Select all adds them all", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier");
	await addFilter(drawer, /^Bus bus/);
	const dialog = await picker(drawer, "Bus values");

	// Act
	await waitFor(() => expect(checkboxes(dialog)).toHaveLength(70));
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Select all" }),
	);

	// Assert
	expect(within(dialog).queryByText(/Search to find the rest/)).toBeNull();
	await waitFor(() =>
		expect(sentFilters().at(-1)?.conditions?.[0]?.values).toHaveLength(70),
	);
});

test("a picker on an attribute with no values says so", async () => {
	// Arrange
	addField("buses", field("country", "Country", { value_type: "string" }));
	withBuses();
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier");
	await addFilter(drawer, /^Bus country bus.country/);

	// Act
	const dialog = await picker(drawer, "Bus country values");

	// Assert
	expect(
		await within(dialog).findByText("No values on this network."),
	).toBeTruthy();
});

test("a count does not wait behind the charts' queue", async () => {
	// Arrange
	const { held } = gate();
	respond = async (body) => {
		const count = counted(body);
		if (count) return count;
		await held;
		return answer(body);
	};
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier");

	// Act
	await addFilter(drawer, /^Carrier carrier/);
	const dialog = await picker(drawer, "Carrier values");

	// Assert
	expect(
		await within(dialog).findByRole("checkbox", { name: "solar" }),
	).toBeTruthy();
});

test("a burst of ticks in the picker saves once and sends one chart request, 300 ms after the last", async () => {
	// Arrange
	withFilter([row("carrier", [])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier");
	const dialog = await picker(drawer, "Carrier values");
	await within(dialog).findByRole("checkbox", { name: "coal" });
	const counts = () =>
		bodies.filter(
			(body) =>
				body.aggregate === "count" &&
				(body.group_by ?? []).length === 0 &&
				(body.filter?.conditions?.length ?? 0) > 0,
		).length;
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

	// Act
	fireEvent.click(within(dialog).getByRole("checkbox", { name: "coal" }));
	await act(async () => vi.advanceTimersByTime(200));
	await settle();
	fireEvent.click(within(dialog).getByRole("checkbox", { name: "solar" }));
	await act(async () => vi.advanceTimersByTime(299));
	await settle();
	const early = {
		ticked: within(dialog).getByRole("checkbox", { name: "solar" }),
		saves: puts().length,
		counts: counts(),
		sent: sentFilters().filter(Boolean),
	};
	await act(async () => vi.advanceTimersByTime(1));
	await settle();
	await act(async () => vi.advanceTimersByTime(SAVE_PAUSE));
	await settle();

	// Assert
	const filter = {
		component_type: "Generator",
		match: "all",
		conditions: [{ key: "carrier", operator: "in", values: ["coal", "solar"] }],
	};
	expect(early.ticked).toBeChecked();
	expect(early).toMatchObject({ saves: 0, counts: 0, sent: [] });
	expect(counts()).toBe(1);
	expect(sentFilters().filter(Boolean)).toEqual([filter]);
	expect(puts()).toEqual([
		expect.objectContaining({
			cards: [expect.objectContaining({ filter })],
		}),
	]);
});

test("closing the picker saves its ticks at once", async () => {
	// Arrange
	withFilter([row("carrier", [])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier");
	const dialog = await picker(drawer, "Carrier values");
	await within(dialog).findByRole("checkbox", { name: "coal" });
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

	// Act
	fireEvent.click(within(dialog).getByRole("checkbox", { name: "coal" }));
	fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
	await settle();

	// Assert
	expect(sentFilters().filter(Boolean)).toEqual([
		{
			component_type: "Generator",
			match: "all",
			conditions: [{ key: "carrier", operator: "in", values: ["coal"] }],
		},
	]);
});

test("Reset to preset sends the card's request with no filter at once", async () => {
	// Arrange
	withFilter([row("carrier", ["coal"])], "all", { aggregate: "mean" });
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await customise("p_nom by carrier for coal");
	await waitFor(() => expect(sentFilters().length).toBeGreaterThan(0));
	const before = bodies.length;

	// Act
	await userEvent.click(
		within(drawer).getByRole("button", { name: "Reset to preset" }),
	);
	await new Promise((resolve) => setTimeout(resolve, 100));

	// Assert
	expect(
		bodies
			.slice(before)
			.filter(({ expression }) => expression === "Generator.p_nom")
			.map(({ filter }) => filter),
	).toEqual([undefined]);
});

test("a formula that moves the card to another type never sends the old type's rows", async () => {
	// Arrange
	withFilter([row("p_nom", ["10"], ">")]);
	await renderWithRouter({ initialLocation: PAGE });
	const panel = await writeFormula(/^Installed capacity by carrier with/);

	// Act
	await apply(panel, "Line.s_nom");

	// Assert
	await waitFor(() => expect(sent("Line.s_nom").length).toBeGreaterThan(0));
	await new Promise((resolve) => setTimeout(resolve, 350));
	expect(sent("Line.s_nom").map(({ filter }) => filter)).toEqual(
		sent("Line.s_nom").map(() => undefined),
	);
});

test("on an earlier version a card with rows offers no Reset to preset and no other Component", async () => {
	// Arrange
	withFilter([row("carrier", ["coal"])], "all", { aggregate: "mean" });
	await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal/versions/v6/visualisation",
	});
	const drawer = await customise("p_nom by carrier for coal");

	// Act
	await userEvent.click(within(drawer).getByLabelText("Component"));
	const lines = await screen.findByRole("option", { name: "Lines" });
	await userEvent.keyboard("{Escape}");
	// The list takes the first Escape; the editor, the second, once the list has gone.
	await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByRole("complementary", { name: "Customise" }),
		).toBeNull(),
	);
	await userEvent.click(
		within(await card("p_nom by carrier for coal")).getByRole("button", {
			name: "p_nom by carrier for coal actions",
		}),
	);
	const menu = await screen.findByRole("menu");

	// Assert
	expect(lines).toHaveAttribute("aria-disabled", "true");
	expect(
		within(menu).queryByRole("menuitem", { name: "Reset to preset" }),
	).toBeNull();
});

test("on an earlier version Customise's Reset to preset is off while the card has rows", async () => {
	// Arrange
	withFilter([row("carrier", ["coal"])], "all", { aggregate: "mean" });
	await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal/versions/v6/visualisation",
	});

	// Act
	const drawer = await customise("p_nom by carrier for coal");

	// Assert
	expect(
		within(drawer).getByRole("button", { name: "Reset to preset" }),
	).toBeDisabled();
});

test("the and/or pill and Clear all send at once", async () => {
	// Arrange
	withFilter([row("carrier", ["coal"]), row("bus", ["b1"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab(/^Installed capacity by carrier/);
	await waitFor(() => expect(sentFilters().length).toBeGreaterThan(0));
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

	// Act
	fireEvent.click(within(drawer).getByRole("button", { name: "and" }));
	await settle();
	const joined = sentFilters().at(-1)?.match;
	fireEvent.click(within(drawer).getByRole("button", { name: "Clear all" }));
	await settle();

	// Assert
	expect(joined).toBe("any");
	expect(sentFilters().at(-1)).toBeUndefined();
});

test("a number row with a box that holds no number says it is not applied, beside the box", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier");
	await addFilter(drawer, /^Capacity p_nom/);
	const box = within(drawer).getByRole("textbox", { name: "Capacity" });

	// Act
	await userEvent.type(box, "1,00");

	// Assert
	expect(box).toHaveAccessibleDescription(
		"Not applied until you enter a number MW",
	);
});

test("the number box saves what is typed once typing pauses, not on each key", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier");
	await addFilter(drawer, /^Capacity p_nom/);
	const box = within(drawer).getByRole("textbox", { name: "Capacity" });
	const typed = () =>
		sentFilters().flatMap((filter) => filter?.conditions?.[0]?.values ?? []);

	// Act
	await userEvent.type(box, "250");

	// Assert
	expect(box).toHaveValue("250");
	expect(typed()).toEqual([]);
	await expectSaved({
		id: "installed-capacity",
		filter: expect.objectContaining({
			conditions: [expect.objectContaining({ values: ["250"] })],
		}),
	});
	expect(new Set(typed())).toEqual(new Set(["250"]));
});

test("the number box saves 300 ms after the last key, though its card redraws meanwhile", async () => {
	// Arrange
	const { queryClient } = await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier");
	await addFilter(drawer, /^Capacity p_nom/);
	// The new row's own save, left to land later, would take the redraw's place.
	await waitFor(() => expect(puts()).toHaveLength(1));
	await settle();
	const box = within(drawer).getByRole("textbox", { name: "Capacity" });
	const applied = () =>
		sentFilters().flatMap((filter) => filter?.conditions?.[0]?.values ?? []);
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

	// Act
	fireEvent.change(box, { target: { value: "250" } });
	await act(async () => vi.advanceTimersByTime(200));
	act(() =>
		queryClient.setQueryData<DashboardList>(
			getListNetworkViewsQueryKey("gb", "zonal"),
			(page) =>
				page && {
					items: page.items.map((each) => ({
						...each,
						cards: each.cards.map((held) =>
							held.id === "installed-capacity"
								? { ...held, type: "bar" }
								: held,
						),
					})),
				},
		),
	);
	await act(async () => vi.advanceTimersByTime(99));
	await settle();
	const early = applied();
	await act(async () => vi.advanceTimersByTime(1));
	await settle();
	const late = applied();
	await act(async () => vi.advanceTimersByTime(SAVE_PAUSE));
	await settle();

	// Assert
	expect(early).toEqual([]);
	expect(late).toContain("250");
	expect(puts().at(-1)?.cards).toContainEqual(
		expect.objectContaining({
			id: "installed-capacity",
			type: "bar",
			filter: expect.objectContaining({
				conditions: [expect.objectContaining({ values: ["250"] })],
			}),
		}),
	);
});

test("each option announces its count, a spaced value, a value at 0 and a saved value the version lacks among them", async () => {
	// Arrange
	const chart = respond;
	respond = (body) =>
		body.aggregate === "count" && body.group_by?.[0] === "bus"
			? {
					...(counted(body) as GroupedValues),
					keys: [
						{
							by: "bus",
							values: ["London Central", "b0"],
							total: 2,
							has_other: false,
						},
					],
					series: [{ groups: [], values: [7, 0], negative: null }],
				}
			: chart(body);
	withFilter([row("bus", ["Gone Away"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab(/^Installed capacity by carrier at 1 bus/);

	// Act
	const dialog = await picker(drawer, "Bus values");

	// Assert
	const described = async (name: string) =>
		(await within(dialog).findByRole("checkbox", { name })).getAttribute(
			"aria-describedby",
		);
	await waitFor(() =>
		expect(
			within(dialog).getByRole("checkbox", { name: "London Central" }),
		).toHaveAccessibleDescription("7"),
	);
	expect(await described("London Central")).not.toMatch(/\s/);
	expect(
		within(dialog).getByRole("checkbox", { name: "b0" }),
	).toHaveAccessibleDescription("0");
	expect(
		within(dialog).getByRole("checkbox", { name: "Gone Away" }),
	).toHaveAccessibleDescription("0");
});

test("a value list that could not be read says so, and offers no total or Select all", async () => {
	// Arrange
	const chart = respond;
	respond = (body) => {
		if (
			body.aggregate === "count" &&
			body.group_by?.[0] === "carrier" &&
			(body.filter?.conditions ?? []).length === 0
		)
			throw HttpResponse.json(
				{ type: "/problems/internal", title: "Failed", status: 500 },
				{ status: 500 },
			);
		return chart(body);
	};
	withFilter([row("carrier", ["coal"]), row("bus", ["b1"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab(/^Installed capacity by carrier for coal/);

	// Act
	const dialog = await picker(drawer, "Carrier values");

	// Assert
	expect(
		await within(dialog).findByText("The values could not be read."),
	).toBeTruthy();
	expect(within(dialog).queryByText(/ of 1 selected/)).toBeNull();
	expect(
		within(dialog).getByRole("button", { name: "Select all" }),
	).toBeDisabled();
});

test("the picker's search starts empty each time it opens", async () => {
	// Arrange
	withFilter([row("carrier", ["coal"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier for coal");
	const dialog = await picker(drawer, "Carrier values");
	await userEvent.type(within(dialog).getByRole("searchbox"), "co");

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));
	const again = await picker(drawer, "Carrier values");

	// Assert
	expect(within(again).getByRole("searchbox")).toHaveValue("");
});

test("the picker shows counts it has not read yet as pending, in the order the values come", async () => {
	// Arrange
	const { held, release } = gate();
	const chart = respond;
	respond = async (body) => {
		if (
			body.aggregate === "count" &&
			(body.filter?.conditions ?? []).length > 0
		)
			await held;
		return chart(body);
	};
	withFilter([row("carrier", ["coal"]), row("bus", ["b1"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab(/^Installed capacity by carrier for coal/);

	// Act
	const dialog = await picker(drawer, "Carrier values");

	// Assert
	await waitFor(() =>
		expect(checkboxes(dialog)).toEqual(["coal", "solar", "onwind", "nuclear"]),
	);
	expect(
		within(dialog).getByRole("checkbox", { name: "coal" }),
	).toHaveAccessibleDescription("Counting…");
	release();
	await waitFor(() =>
		expect(
			within(dialog).getByRole("checkbox", { name: "coal" }),
		).toHaveAccessibleDescription("15"),
	);
	expect(checkboxes(dialog)).toEqual(["solar", "onwind", "coal", "nuclear"]);
});

test("the picker says when its counts could not be read", async () => {
	// Arrange
	const chart = respond;
	respond = (body) => {
		if (
			body.aggregate === "count" &&
			(body.filter?.conditions ?? []).length > 0
		)
			throw HttpResponse.json(
				{ type: "/problems/internal", title: "Failed", status: 500 },
				{ status: 500 },
			);
		return chart(body);
	};
	withFilter([row("carrier", ["coal"]), row("bus", ["b1"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab(/^Installed capacity by carrier for coal/);

	// Act
	const dialog = await picker(drawer, "Carrier values");

	// Assert
	expect(
		await within(dialog).findByText("The counts could not be read."),
	).toBeTruthy();
	expect(
		within(dialog).getByRole("checkbox", { name: "coal" }),
	).not.toHaveAccessibleDescription("0");
});

test("a picker whose attribute holds only no value says so, and still offers No value", async () => {
	// Arrange
	const chart = respond;
	respond = (body) =>
		body.aggregate === "count" && body.group_by?.[0] === "bus"
			? {
					...(counted(body) as GroupedValues),
					keys: [{ by: "bus", values: [null], total: 1, has_other: false }],
					series: [{ groups: [], values: [9], negative: null }],
				}
			: chart(body);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier");
	await addFilter(drawer, /^Bus bus/);

	// Act
	const dialog = await picker(drawer, "Bus values");

	// Assert
	expect(
		await within(dialog).findByText("No values on this network."),
	).toBeTruthy();
	expect(checkboxes(dialog)).toEqual(["No value"]);
});

test("the match line keeps its last count while a change is counted", async () => {
	// Arrange
	withFilter([row("carrier", ["coal"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier for coal");
	await within(drawer).findByText(matchLine("526 of 3,698 generators"));
	const { held, release } = gate();
	const chart = respond;
	let asked = 0;
	respond = async (body) => {
		const answer = await chart(body);
		if (
			body.aggregate !== "count" ||
			(body.group_by ?? []).length > 0 ||
			(body.filter?.conditions ?? []).length === 0
		)
			return answer;
		asked += 1;
		await held;
		return {
			...answer,
			series: [{ groups: [], values: [789], negative: null }],
		};
	};
	const dialog = await picker(drawer, "Carrier values");
	const solar = await within(dialog).findByRole("checkbox", { name: "solar" });
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

	// Act
	fireEvent.click(solar);
	await act(async () => vi.advanceTimersByTime(FILTER_PAUSE));
	await settle();

	// Assert
	expect(asked).toBe(1);
	expect(
		within(drawer).getByText(matchLine("526 of 3,698 generators")),
	).toBeTruthy();

	// Act
	release();
	await settle();
	await act(async () => vi.advanceTimersByTime(1));

	// Assert
	expect(
		within(drawer).getByText(matchLine("789 of 3,698 generators")),
	).toBeTruthy();
});

test("the match line says when its count could not be read", async () => {
	// Arrange
	const chart = respond;
	respond = (body) => {
		if (body.aggregate === "count" && (body.group_by ?? []).length === 0)
			throw HttpResponse.json(
				{ type: "/problems/internal", title: "Failed", status: 500 },
				{ status: 500 },
			);
		return chart(body);
	};
	withFilter([row("carrier", ["coal"])]);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const drawer = await filtersTab("Installed capacity by carrier for coal");

	// Assert
	expect(
		await within(drawer).findByText("The count could not be read."),
	).toBeTruthy();
});

test("two number rows on one attribute are groups named by their position", async () => {
	// Arrange
	withFilter([row("p_nom", ["5"], ">"), row("p_nom", ["50"], "<")]);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const drawer = await filtersTab(/^Installed capacity by carrier/);

	// Assert
	const lower = within(drawer).getByRole("group", { name: "Filter 1" });
	const upper = within(drawer).getByRole("group", { name: "Filter 2" });
	expect(within(lower).getByRole("textbox", { name: "Capacity" })).toHaveValue(
		"5",
	);
	expect(within(upper).getByRole("textbox", { name: "Capacity" })).toHaveValue(
		"50",
	);
});

test("a row's closed attribute control shows its label and key whole in a tooltip", async () => {
	// Arrange
	withFilter([row("carrier", ["coal"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier for coal");

	// Act
	await userEvent.hover(
		within(drawer).getByRole("combobox", { name: "Carrier attribute" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent("Carrier · carrier"),
	);
});

test("an empty-text value has a label of its own in the picker and the title", async () => {
	// Arrange
	const chart = respond;
	respond = (body) => {
		const answer = counted(body);
		return answer && body.group_by?.[0] === "carrier"
			? {
					...answer,
					keys: [
						{ by: "carrier", values: ["", null], total: 2, has_other: false },
					],
					series: [{ groups: [], values: [4, 2], negative: null }],
				}
			: chart(body);
	};
	withFilter([row("carrier", [""])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab(
		"Installed capacity by carrier for empty text",
	);

	// Act
	const dialog = await picker(drawer, "Carrier values");

	// Assert
	await within(dialog).findByRole("checkbox", { name: "Empty text" });
	expect(checkboxes(dialog)).toEqual(["Empty text", "No value"]);
});

test("the disabled tab's reason names a type of two words as a sentence does", async () => {
	// Arrange
	addField("storage_units", field("p_nom", "Capacity", { unit: "MW" }));
	current = {
		...current,
		component_counts: { ...current.component_counts, storage_units: 3 },
	};
	withFilter([], "all", {
		componentType: "StorageUnit",
		value: {
			id: 'formula:StorageUnit["s1"].p_nom',
			name: "one",
			expression: 'StorageUnit["s1"].p_nom',
			unit: null,
		},
	});
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	await userEvent.click(
		within(await card(/^one/)).getAllByRole("button", {
			name: /^Customise/,
		})[0] as HTMLElement,
	);
	const drawer = await screen.findByRole("complementary", {
		name: "Customise",
	});

	// Assert
	expect(
		within(drawer).getByRole("tab", { name: /^Filters/ }),
	).toHaveAccessibleDescription(
		"Filters need a value that reads every storage unit, not one named component.",
	);
});

test("picking a row's own attribute again keeps its values, and another clears the picker's search", async () => {
	// Arrange
	withFilter([row("carrier", ["coal"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier for coal");
	const dialog = await picker(drawer, "Carrier values");
	await userEvent.type(within(dialog).getByRole("searchbox"), "co");
	await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));

	// Act
	await userEvent.click(
		within(drawer).getByRole("combobox", { name: "Carrier attribute" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /^Carrier carrier/ }),
	);

	// Assert
	expect(
		within(drawer).getByRole("button", { name: "Carrier values" }),
	).toHaveTextContent("coal");

	// Act
	await userEvent.click(
		within(drawer).getByRole("combobox", { name: "Carrier attribute" }),
	);
	await userEvent.click(
		await screen.findByRole("option", { name: /^Bus bus/ }),
	);
	const next = await picker(drawer, "Bus values");

	// Assert
	expect(within(next).getByRole("searchbox")).toHaveValue("");
});

test("an empty yes/no row says it is not applied", async () => {
	// Arrange
	addField(
		"generators",
		field("p_nom_extendable", "Extendable", { value_type: "bool" }),
	);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab("Installed capacity by carrier");

	// Act
	await addFilter(drawer, /^Extendable p_nom_extendable/);

	// Assert
	expect(
		within(drawer).getByText("Not applied until you choose Yes or No"),
	).toBeTruthy();
});

test("a saved yes/no row on a field not described still shows Yes | No, and cannot change it", async () => {
	// Arrange
	withFilter([row("unknown_flag", ["True"])]);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const drawer = await filtersTab(/^Installed capacity by carrier/);

	// Assert
	const yes = within(drawer).getByRole("button", { name: "Yes" });
	expect(yes).toHaveAttribute("aria-pressed", "true");
	expect(yes).toHaveAttribute("aria-disabled", "true");
	expect(within(drawer).getByRole("button", { name: "No" })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
});

test.each<[string, Partial<ChartSettings>, string, string]>([
	[
		"a blank card",
		{ preset: null, value: null },
		"New chart",
		"Choose a value first.",
	],
	[
		"a value of one named component",
		{
			value: {
				id: 'formula:Generator["g1"].p_nom',
				name: "one",
				expression: 'Generator["g1"].p_nom',
				unit: null,
			},
		},
		"one by carrier",
		"Filters need a value that reads every generator, not one named component.",
	],
	[
		"a value of several types",
		{
			value: {
				id: "formula:mixed",
				name: "mixed",
				expression: "Generator.p_nom + Line.s_nom",
				unit: null,
			},
		},
		"mixed by carrier",
		"Filters need a chart of one component type.",
	],
])(
	"on %s the Filters tab is disabled and says why",
	async (_, change, title, reason) => {
		// Arrange
		withFilter([], "all", change);
		await renderWithRouter({ initialLocation: PAGE });

		// Act
		await userEvent.click(
			within(await card(title)).getAllByRole("button", {
				name: /^Customise/,
			})[0] as HTMLElement,
		);
		const drawer = await screen.findByRole("complementary", {
			name: "Customise",
		});

		// Assert
		const tab = within(drawer).getByRole("tab", { name: /^Filters/ });
		expect(tab).toHaveAttribute("aria-disabled", "true");
		expect(tab).toHaveAccessibleDescription(reason);

		// Act
		act(() => within(drawer).getByRole("tab", { name: "Chart" }).focus());
		await userEvent.keyboard("{ArrowRight}");

		// Assert
		await waitFor(() =>
			expect(
				document.querySelector("[data-slot=tooltip-content]"),
			).toHaveTextContent(reason),
		);
	},
);

test("on a Calliope network Customise has no Filters tab, counts no saved row, and the card sends no filter", async () => {
	// Arrange
	current = { ...current, framework: "calliope" };
	withFilter([row("carrier", ["solar"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const button = within(await card("p_nom by carrier")).getByRole("button", {
		name: "Customise",
	});

	// Act
	await userEvent.click(button);
	const drawer = await screen.findByRole("complementary", {
		name: "Customise",
	});

	// Assert
	await waitFor(() =>
		expect(within(drawer).getAllByRole("combobox")[0]).toHaveFocus(),
	);
	expect(button.querySelector("[aria-hidden].rounded-full")).toBeNull();
	expect(within(drawer).queryByRole("tablist")).toBeNull();
	expect(within(drawer).queryByRole("tab")).toBeNull();
	expect(within(drawer).getByText("Component")).toBeTruthy();
	await settle();
	expect(sentFilters()).not.toHaveLength(0);
	expect(sentFilters().every((filter) => filter === undefined)).toBe(true);
	expect(bodies.some(({ aggregate }) => aggregate === "count")).toBe(false);
});

test("the Filters tab and its picker have no accessibility violations", async () => {
	// Arrange
	withFilter([row("carrier", ["coal"]), row("p_nom", ["5"], ">")]);
	await renderWithRouter({ initialLocation: PAGE });
	const drawer = await filtersTab(/^Installed capacity by carrier for coal/);
	await picker(drawer, "Carrier values");

	// Assert
	expect((await axe.run(document.body)).violations).toEqual([]);
});

test("a change made on an earlier version keeps the filter another tab saved since", async () => {
	// Arrange
	withFilter([row("carrier", ["coal"])]);
	const { queryClient } = await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal/versions/v6/visualisation",
	});
	const drawer = await customise("Installed capacity by carrier for coal");
	dashboards.state.dashboards = dashboards.state.dashboards.map((each) => ({
		...each,
		cards: [
			changedPreset("installed-capacity", {
				filter: { match: "all", conditions: [row("carrier", ["solar"])] },
			}),
		],
	}));
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getListNetworkViewsQueryKey("gb", "zonal"),
		}),
	);

	// Act
	await choose(drawer, "Chart type", "Bar");

	// Assert
	expect(editing()).toHaveAccessibleName(/ for solar$/);
	expect(within(drawer).getByLabelText("Chart type")).toHaveTextContent("Bar");
	await expectSaved({
		type: "bar",
		filter: expect.objectContaining({
			conditions: [expect.objectContaining({ values: ["solar"] })],
		}),
	});
});

test("closed controls describe what they hold: the operator, the values and the unit", async () => {
	// Arrange
	withFilter([
		row("carrier", ["coal", "solar", "onwind", "nuclear", "gone"], "not in"),
		row("p_nom", ["5"], ">"),
	]);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const drawer = await filtersTab(/^Installed capacity by carrier/);

	// Assert
	expect(
		within(drawer).getByRole("button", { name: "Carrier operator" }),
	).toHaveAccessibleDescription("is none of");
	expect(
		within(drawer).getByRole("button", { name: "Carrier values" }),
	).toHaveAccessibleDescription("coal solar onwind nuclear +1 more");
	expect(
		within(drawer).getByRole("textbox", { name: "Capacity" }),
	).toHaveAccessibleDescription("MW");
});

test("a Filters tab that is on gives no reason", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const drawer = await customise("Installed capacity by carrier");

	// Assert
	expect(
		within(drawer).getByRole("tab", { name: /^Filters/ }),
	).not.toHaveAccessibleDescription();
	expect(
		within(drawer).queryByText("Filters need a chart of one component type."),
	).toBeNull();
});

function emptyWhenFiltered() {
	const chart = respond;
	respond = (body) =>
		body.aggregate !== "count" && body.filter
			? {
					...answer(body),
					keys: [{ by: "carrier", values: [], total: 0, has_other: false }],
					series: [],
				}
			: chart(body);
}

test("a filtered card with an empty answer says no components match, and Clear filters removes every row", async () => {
	// Arrange
	emptyWhenFiltered();
	withFilter([row("carrier", ["coal"]), row("bus", [])]);
	await renderWithRouter({ initialLocation: PAGE });
	const filtered = await card("Installed capacity by carrier for coal");
	expect(
		await within(filtered).findByText("No generators match these filters"),
	).toBeTruthy();

	// Act
	await userEvent.click(
		within(filtered).getByRole("button", { name: "Clear filters" }),
	);

	// Assert
	const drawer = await filtersTab("Installed capacity by carrier");
	expect(within(drawer).queryByRole("button", { name: /^Remove/ })).toBeNull();
	expect(
		within(drawer).getByRole("button", { name: "Clear all" }),
	).toBeDisabled();
});

test("an empty answer with no row applied keeps its own message", async () => {
	// Arrange
	const chart = respond;
	respond = (body) =>
		body.aggregate !== "count" ? { ...answer(body), series: [] } : chart(body);
	withFilter([row("carrier", [])]);
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const unfiltered = await card("Installed capacity by carrier");

	// Assert
	expect(
		await within(unfiltered).findByText(
			"No component gives this formula a value.",
		),
	).toBeTruthy();
	expect(
		within(unfiltered).queryByRole("button", { name: "Clear filters" }),
	).toBeNull();
});

test("on an earlier version an empty filtered card offers no Clear filters", async () => {
	// Arrange
	emptyWhenFiltered();
	withFilter([row("carrier", ["coal"])]);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal/versions/v6/visualisation",
	});

	// Assert
	const filtered = await card("Installed capacity by carrier for coal");
	expect(
		await within(filtered).findByText("No generators match these filters"),
	).toBeTruthy();
	expect(
		within(filtered).queryByRole("button", { name: "Clear filters" }),
	).toBeNull();
});

const DETAIL =
	"the formula reads 31,200,000 values, more than the 25,000,000 one query may read; narrow it with a selection";

function tooLarge() {
	const chart = respond;
	respond = (body) => {
		if (body.aggregate !== "count")
			throw HttpResponse.json(
				{
					type: "/problems/query-too-large",
					title: "Too large",
					status: 422,
					detail: DETAIL,
				},
				{
					status: 422,
					headers: { "content-type": "application/problem+json" },
				},
			);
		return chart(body);
	};
}

test("Too much data offers Add a filter, which opens Customise on the Filters tab", async () => {
	// Arrange
	tooLarge();
	await renderWithRouter({ initialLocation: PAGE });
	const big = await card("Installed capacity by carrier");
	expect(await within(big).findByText("Narrow it with a filter.")).toBeTruthy();

	// Act
	await userEvent.click(
		within(big).getByRole("button", { name: "Add a filter" }),
	);

	// Assert
	const drawer = await screen.findByRole("complementary", {
		name: "Customise",
	});
	expect(within(drawer).getByRole("tab", { name: /^Filters/ })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	expect(
		within(drawer).getByRole("combobox", { name: "Add filter" }),
	).toBeTruthy();
});

test("Too much data on a card a filter cannot narrow shows the server's detail alone", async () => {
	// Arrange
	tooLarge();
	withFilter([], "all", {
		value: {
			id: "formula:mixed",
			name: "mixed",
			expression: "Generator.p_nom + Line.s_nom",
			unit: null,
		},
	});
	await renderWithRouter({ initialLocation: PAGE });

	// Act
	const big = await card("mixed by carrier");

	// Assert
	expect(await within(big).findByText(DETAIL)).toBeTruthy();
	expect(within(big).queryByText(/^Narrow/)).toBeNull();
	expect(
		within(big).queryByRole("button", { name: "Add a filter" }),
	).toBeNull();
});

test("on an earlier version Too much data offers no Add a filter", async () => {
	// Arrange
	tooLarge();

	// Act
	await renderWithRouter({
		initialLocation: "/projects/gb/networks/zonal/versions/v6/visualisation",
	});

	// Assert
	const big = await card("Installed capacity by carrier");
	expect(await within(big).findByText(DETAIL)).toBeTruthy();
	expect(within(big).queryByText("Narrow it with a filter.")).toBeNull();
	expect(
		within(big).queryByRole("button", { name: "Add a filter" }),
	).toBeNull();
});

test("a filtered answer whose components hold no value says Nothing to chart, not that none match", async () => {
	// Arrange
	const chart = respond;
	respond = (body) =>
		body.aggregate !== "count" && body.filter
			? {
					...answer(body),
					keys: [
						{ by: "carrier", values: ["coal"], total: 1, has_other: false },
					],
					series: [{ groups: [], values: [null], negative: null }],
				}
			: chart(body);
	withFilter([row("carrier", ["coal"])]);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const filtered = await card("Installed capacity by carrier for coal");
	expect(await within(filtered).findByText("Nothing to chart")).toBeTruthy();
	expect(
		within(filtered).queryByText("No generators match these filters"),
	).toBeNull();
});

test("the no-match state stays until a tick in the picker is saved", async () => {
	// Arrange
	emptyWhenFiltered();
	withFilter([row("carrier", ["coal"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const filtered = await card("Installed capacity by carrier for coal");
	await within(filtered).findByText("No generators match these filters");
	const drawer = await filtersTab("Installed capacity by carrier for coal");
	const dialog = await picker(drawer, "Carrier values");
	const coal = await within(dialog).findByRole("checkbox", { name: "coal" });
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

	// Act
	fireEvent.click(coal);
	await act(async () => vi.advanceTimersByTime(299));
	await settle();
	const held = within(editing()).queryByText(
		"No generators match these filters",
	);
	await act(async () => vi.advanceTimersByTime(1));
	await settle();

	// Assert
	expect(held).toBeTruthy();
	expect(
		within(editing()).queryByText("No generators match these filters"),
	).toBeNull();
});

test("Clear filters gives the focus to the card's Customise", async () => {
	// Arrange
	emptyWhenFiltered();
	withFilter([row("carrier", ["coal"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const filtered = await card("Installed capacity by carrier for coal");
	const clear = await within(filtered).findByRole("button", {
		name: "Clear filters",
	});
	act(() => clear.focus());

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	const after = await card("Installed capacity by carrier");
	await waitFor(() =>
		expect(document.activeElement).toBe(
			within(after).getAllByRole("button", { name: /^Customise/ })[0],
		),
	);
});

test("in full view Clear filters gives the focus to the card's first button", async () => {
	// Arrange
	emptyWhenFiltered();
	withFilter([row("carrier", ["coal"])]);
	await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(
		within(await card("Installed capacity by carrier for coal")).getByRole(
			"button",
			{ name: "Full view" },
		),
	);
	const full = await screen.findByRole("region", {
		name: /^Generators · Installed capacity/,
	});
	const clear = await within(full).findByRole("button", {
		name: "Clear filters",
	});
	act(() => clear.focus());

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(document.activeElement).toBe(
			within(full).getByRole("button", { name: "Export" }),
		),
	);
});

test("Clear filters sends the unfiltered request at once", async () => {
	// Arrange
	emptyWhenFiltered();
	withFilter([row("carrier", ["coal"])]);
	await renderWithRouter({ initialLocation: PAGE });
	const filtered = await card("Installed capacity by carrier for coal");
	const clear = await within(filtered).findByRole("button", {
		name: "Clear filters",
	});
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const before = bodies.length;

	// Act
	fireEvent.click(clear);
	await settle();

	// Assert
	expect(bodies.slice(before).map(({ filter }) => filter)).toContain(undefined);
});

test("a type the version holds none of still names its components in the plural", async () => {
	// Arrange
	current = { ...current, component_counts: { lines: 5 } };
	emptyWhenFiltered();
	withFilter([row("carrier", ["coal"])], "all", {
		value: {
			id: "formula:Generator.p_nom",
			name: "written",
			expression: "Generator.p_nom",
			unit: null,
		},
	});

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await within(await card(/^written by carrier/)).findByText(
			"No generators match these filters",
		),
	).toBeTruthy();
});

test("Add a filter keeps an open drawer's formula draft", async () => {
	// Arrange
	tooLarge();
	await renderWithRouter({ initialLocation: PAGE });
	const big = await card("Installed capacity by carrier");
	await within(big).findByText("Narrow it with a filter.");
	const panel = await writeFormula("Installed capacity by carrier");
	await userEvent.type(
		within(panel).getByRole("textbox", { name: "Expression" }),
		"Generator.p_nom",
	);

	// Act
	await userEvent.click(
		within(editing()).getByRole("button", { name: "Add a filter" }),
	);

	// Assert
	expect(
		within(panel).getByRole("textbox", { name: "Expression", hidden: true }),
	).toHaveTextContent("Generator.p_nom");
	expect(within(panel).getByRole("tab", { name: /^Filters/ })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	expect(
		within(panel).getByRole("combobox", { name: "Add filter" }),
	).toBeVisible();

	// Act
	await userEvent.click(within(panel).getByRole("tab", { name: "Chart" }));

	// Assert
	const back = screen.getByRole("complementary", { name: "Customise" });
	await waitFor(() =>
		expect(document.activeElement).toBe(
			within(back).getByRole("textbox", { name: "Expression" }),
		),
	);
});

test("Customise opened on the Filters tab puts the focus on Add filter", async () => {
	// Arrange
	tooLarge();
	await renderWithRouter({ initialLocation: PAGE });
	const big = await card("Installed capacity by carrier");

	// Act
	await userEvent.click(
		await within(big).findByRole("button", { name: "Add a filter" }),
	);

	// Assert
	const drawer = await screen.findByRole("complementary", {
		name: "Customise",
	});
	await waitFor(() =>
		expect(document.activeElement).toBe(
			within(drawer).getByRole("combobox", { name: "Add filter" }),
		),
	);
});

test("Add a filter in full view opens Customise on the Filters tab", async () => {
	// Arrange
	tooLarge();
	const { router } = await renderWithRouter({ initialLocation: PAGE });
	await userEvent.click(
		within(await card("Installed capacity by carrier")).getByRole("button", {
			name: "Full view",
		}),
	);
	const full = await screen.findByRole("region", {
		name: /^Generators · Installed capacity/,
	});

	// Act
	await userEvent.click(
		await within(full).findByRole("button", { name: "Add a filter" }),
	);

	// Assert
	const drawer = await screen.findByRole("complementary", {
		name: "Customise",
	});
	expect(within(drawer).getByRole("tab", { name: /^Filters/ })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	expect(router.state.location.search).toEqual({ tab: "filters" });
	await waitFor(() =>
		expect(document.activeElement).toBe(
			within(drawer).getByRole("combobox", { name: "Add filter" }),
		),
	);
});

test("both filtered card states have no accessibility violations", async () => {
	// Arrange
	const chart = respond;
	respond = (body) => {
		if (body.aggregate === "count") return chart(body);
		if (body.expression === "Generator.marginal_cost")
			throw HttpResponse.json(
				{
					type: "/problems/query-too-large",
					title: "Too large",
					status: 422,
					detail: DETAIL,
				},
				{
					status: 422,
					headers: { "content-type": "application/problem+json" },
				},
			);
		return body.filter
			? {
					...answer(body),
					keys: [{ by: "carrier", values: [], total: 0, has_other: false }],
					series: [],
				}
			: chart(body);
	};
	withCards([
		changedPreset("installed-capacity", {
			filter: { match: "all", conditions: [row("carrier", ["coal"])] },
		}),
		presetCard("marginal-cost"),
	]);
	await renderWithRouter({ initialLocation: PAGE });
	await within(await card("Installed capacity by carrier for coal")).findByText(
		"No generators match these filters",
	);
	await within(await card("Marginal cost by carrier")).findByText(
		"Narrow it with a filter.",
	);

	// Assert
	expect((await axe.run(document.body)).violations).toEqual([]);
});

function ungroupedAnswer(componentTypes: string[]) {
	const chart = respond;
	respond = (body) =>
		body.aggregate !== "count" && body.filter
			? {
					...answer(body),
					component_types: componentTypes,
					keys: [],
					series: [{ groups: [], values: [null], negative: null }],
				}
			: chart(body);
}

test("an ungrouped filter that keeps nothing says no components match", async () => {
	// Arrange
	ungroupedAnswer([]);
	withFilter([row("carrier", ["coal"])], "all", { x: "" });

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const filtered = await card("p_nom for coal");
	expect(
		await within(filtered).findByText("No generators match these filters"),
	).toBeTruthy();
	expect(
		within(filtered).getByRole("button", { name: "Clear filters" }),
	).toBeTruthy();
});

test("an ungrouped filter whose components hold no value says Nothing to chart", async () => {
	// Arrange
	ungroupedAnswer(["Generator"]);
	withFilter([row("carrier", ["coal"])], "all", { x: "" });

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const filtered = await card("p_nom for coal");
	expect(await within(filtered).findByText("Nothing to chart")).toBeTruthy();
	expect(
		within(filtered).queryByText("No generators match these filters"),
	).toBeNull();
});

test("a formula reduced over its components never says none match", async () => {
	// Arrange
	ungroupedAnswer([]);
	withFilter([row("carrier", ["coal"])], "all", {
		x: "",
		value: {
			id: "formula:mean(Generator.p_nom)",
			name: "reduced",
			expression: "mean(Generator.p_nom)",
			unit: null,
		},
	});

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	const filtered = await card(/^reduced/);
	expect(await within(filtered).findByText("Nothing to chart")).toBeTruthy();
	expect(
		within(filtered).queryByRole("button", { name: "Clear filters" }),
	).toBeNull();
});

test("a zoom on a filtered chart whose window holds no rows keeps the chart and Reset zoom", async () => {
	// Arrange
	const chart = respond;
	respond = (body) =>
		body.aggregate !== "count" && body.filter && (body.time?.offset ?? 0) > 0
			? { ...answer(body), keys: [], series: [] }
			: chart(body);
	withCards([
		changedPreset("availability", {
			filter: { match: "all", conditions: [row("carrier", ["coal"])] },
		}),
	]);
	await renderWithRouter({ initialLocation: PAGE });
	const title = "Availability over time by carrier for coal";
	const filtered = await card(title);
	await within(filtered).findByRole("img", { name: title });

	// Act
	await zoomIn(filtered);
	await settle();

	// Assert
	expect(within(filtered).getByRole("img", { name: title })).toBeTruthy();
	expect(
		within(filtered).getByRole("button", { name: "Reset zoom" }),
	).toBeTruthy();
	expect(
		within(filtered).queryByText("No generators match these filters"),
	).toBeNull();
});

test("Add a filter on an open drawer switches it to Filters and focuses Add filter", async () => {
	// Arrange
	tooLarge();
	await renderWithRouter({ initialLocation: PAGE });
	const big = await card("Installed capacity by carrier");
	await within(big).findByText("Narrow it with a filter.");
	const drawer = await customise("Installed capacity by carrier");

	// Act
	await userEvent.click(
		within(editing()).getByRole("button", { name: "Add a filter" }),
	);

	// Assert
	await waitFor(() =>
		expect(document.activeElement).toBe(
			within(drawer).getByRole("combobox", { name: "Add filter" }),
		),
	);
});

test("Customise reopened from its button after Add a filter opens on Chart", async () => {
	// Arrange
	tooLarge();
	await renderWithRouter({ initialLocation: PAGE });
	const big = await card("Installed capacity by carrier");
	await userEvent.click(
		await within(big).findByRole("button", { name: "Add a filter" }),
	);
	await screen.findByRole("complementary", { name: "Customise" });
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByRole("complementary", { name: "Customise" }),
		).toBeNull(),
	);

	// Act
	const drawer = await customise("Installed capacity by carrier");

	// Assert
	expect(within(drawer).getByRole("tab", { name: "Chart" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await waitFor(() =>
		expect(document.activeElement).toBe(
			within(drawer).getByLabelText("Component"),
		),
	);
});
