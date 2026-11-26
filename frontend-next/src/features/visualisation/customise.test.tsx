import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	FieldDescription,
	GroupedValues,
	Network,
	ValueQuery,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getQueryNetworkValuesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getGetFrameworkMeasuresMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import axe from "axe-core";
import { afterEach, beforeEach, expect, test } from "vitest";
import { HOURS, stubPlotRect } from "@/components/chart/testing";
import { moveDraftOnRename } from "@/features/drafts/move-on-rename";
import { useChartLists } from "@/features/visualisation/use-chart-lists";
import {
	act,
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
		field("bus", "Bus", { value_type: "string" }),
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
	carriers: [field("co2_emissions", "CO2 emissions")],
};

let current: Network;
let bodies: ValueQuery[];
let respond: (body: ValueQuery) => GroupedValues;

function answer(body: ValueQuery): GroupedValues {
	const keys = body.group_by ?? [];
	const overTime = keys[0] === "time";
	const limit = body.time?.limit ?? LABELS.length;
	const starts =
		body.time?.bucket_starts ?? Array.from({ length: limit }, (_, at) => at);
	const grouped = keys
		.filter((key) => key !== "time")
		.map((by) => ({ by, values: [`${by} a`], total: 1, has_other: false }));
	return {
		version_id: "v7",
		results_run_id: current.results_run_id ?? null,
		expression: body.expression,
		unit: null,
		varies_over_time: overTime,
		component_types: ["Generator"],
		aggregate: body.aggregate ?? "sum",
		time: overTime ? { offset: 0, limit, reduced_by: "mean", starts } : null,
		keys: grouped,
		series: [
			{
				groups: grouped.slice(overTime ? 0 : 1).map(() => 0),
				values: Array.from({ length: overTime ? starts.length : 1 }, () => 5),
				negative: null,
			},
		],
	};
}

function sent(expression: string) {
	return bodies.filter((body) => body.expression === expression);
}

const card = (title: string) => screen.findByRole("region", { name: title });

async function customise(title: string) {
	await userEvent.click(
		within(await card(title)).getByRole("button", { name: /^Customise/ }),
	);
	return screen.findByRole("dialog", { name: "Customise" });
}

async function choose(popover: HTMLElement, label: string, option: string) {
	await userEvent.click(within(popover).getByLabelText(label));
	await userEvent.click(await screen.findByRole("option", { name: option }));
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
	const options = within(list)
		.getAllByRole("option")
		.map((option) => option.textContent);
	await userEvent.keyboard("{Escape}");
	return options;
}

beforeEach(() => {
	act(() => useChartLists.setState(useChartLists.getInitialState(), true));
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
	const stubbed = Element.prototype.getBoundingClientRect;
	Element.prototype.getBoundingClientRect = function (this: Element) {
		if (this.matches('[data-slot="chart-card-body"]'))
			return new DOMRect(0, 0, 600, 280);
		return stubbed.call(this);
	};
	server.use(
		getGetNetworkMockHandler(({ params }) => ({
			...current,
			name: String(params.name),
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
				port_families: [],
				referenced_by: [],
			};
		}),
		getGetFrameworkMeasuresMockHandler({
			measures: ["supply", "curtailment", "capex", "opex"].map((name) => ({
				name,
				arguments: ["components"],
				description: "",
				unit: "MWh",
				dimensions: ["components" as const, "time" as const],
				component_types: null,
			})),
			built_ins: [],
		}),
		getListComponentsMockHandler({
			version_id: "v7",
			items: [],
			total: 0,
			limit: null,
			offset: 0,
		}),
		getQueryNetworkValuesMockHandler(async ({ request }) => {
			const body = (await request.clone().json()) as ValueQuery;
			bodies.push(body);
			return respond(body);
		}),
	);
});

const unstubbed = Element.prototype.getBoundingClientRect;

afterEach(() => {
	Element.prototype.getBoundingClientRect = unstubbed;
});

test("changing Component changes the Value list and resets the other options", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Marginal cost by carrier");

	// Act
	await choose(popover, "Component", "Lines");

	// Assert
	expect(within(popover).queryByLabelText("X axis")).toBeNull();
	expect(await valueOptions(popover)).toEqual(["Capacity (s_nom)· MVA"]);
	await userEvent.click(screen.getByRole("option", { name: /s_nom/ }));
	expect(within(popover).getByLabelText("X axis")).toHaveTextContent(
		"Each component",
	);
	expect(within(popover).getByLabelText("Colour by")).toHaveTextContent("None");
	expect(within(popover).getByLabelText("Aggregation")).toHaveTextContent(
		"Sum",
	);
	await waitFor(() =>
		expect(sent("Line.s_nom")).toContainEqual(
			expect.objectContaining({ group_by: ["component"], aggregate: "sum" }),
		),
	);
});

test("before a solve the Value list holds inputs only, and Time and the groupings follow the value and the X axis", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	const popover = await customise("Installed capacity by carrier");

	// Act
	const values = await valueOptions(popover);
	await userEvent.keyboard("{Escape}");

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
	]);
	expect(await selectOptions(popover, "Colour by")).toEqual([
		"None",
		"Bus",
		"Each component",
	]);
	await userEvent.click(within(popover).getByLabelText("Value"));
	await userEvent.click(
		await screen.findByRole("option", { name: /p_max_pu/ }),
	);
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
	await userEvent.click(
		await screen.findByRole("option", { name: /p_max_pu/ }),
	);
	await userEvent.click(within(popover).getByLabelText("Value"));
	await userEvent.click(
		await screen.findByRole("option", { name: /Emissions/ }),
	);
	await userEvent.click(within(popover).getByLabelText("Value"));
	await userEvent.click(
		await screen.findByRole("option", { name: /Fuel use/ }),
	);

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
	const changed = await card("p_nom by carrier");
	expect(
		within(changed).getByRole("button", {
			name: "Customise, changed from its preset",
		}),
	).toBeTruthy();
	await waitFor(() =>
		expect(sent("Generator.p_nom")).toContainEqual(
			expect.objectContaining({ group_by: ["carrier"], aggregate: "mean" }),
		),
	);
	await within(changed).findByText("Average of p_nom by carrier");

	// Act
	await userEvent.click(
		within(popover).getByRole("button", { name: "Reset to preset" }),
	);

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
	]);
});

test("the list survives a reload, and two networks keep separate lists", async () => {
	// Arrange
	const first = await renderWithRouter({ initialLocation: PAGE });
	await choose(
		await customise("Installed capacity by carrier"),
		"Chart type",
		"Bar",
	);
	await card("p_nom by carrier");
	first.unmount();
	const stored = localStorage.getItem("conductor:chart-lists") ?? "";
	act(() => useChartLists.setState(useChartLists.getInitialState(), true));
	localStorage.setItem("conductor:chart-lists", stored);

	// Act
	await act(() => useChartLists.persist.rehydrate());
	const again = await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(await card("p_nom by carrier")).toBeTruthy();
	again.unmount();
	await renderWithRouter({
		initialLocation: "/projects/gb/networks/other/visualisation",
	});
	expect(await card("Installed capacity by carrier")).toBeTruthy();
});

test("a list follows its network's rename", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: PAGE });
	await choose(
		await customise("Installed capacity by carrier"),
		"Chart type",
		"Bar",
	);
	await card("p_nom by carrier");

	// Act
	await moveDraftOnRename("gb", "zonal", "renamed");

	// Assert
	expect(useChartLists.getState().lists.gb?.renamed).toContainEqual(
		expect.objectContaining({ id: "installed-capacity", type: "bar" }),
	);
	expect(useChartLists.getState().lists.gb?.zonal).toBeUndefined();
});

test("Show all N and Others as one bar change the request and are saved with the card", async () => {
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

	// Act
	await userEvent.click(
		await within(chart).findByRole("button", { name: "Show all 852" }),
	);

	// Assert
	await waitFor(() =>
		expect(sent("Line.s_nom")).toContainEqual(
			expect.objectContaining({ limits: {} }),
		),
	);

	// Act
	await userEvent.click(
		within(chart).getByRole("button", { name: "Others as one bar" }),
	);

	// Assert
	await waitFor(() =>
		expect(sent("Line.s_nom")).toContainEqual(
			expect.objectContaining({
				limits: { component: { count: 20, other: true } },
			}),
		),
	);
	expect(useChartLists.getState().lists.gb?.zonal).toContainEqual(
		expect.objectContaining({ id: "line-capacity", xLimit: "other" }),
	);
});

test("Customise has no accessibility violations", async () => {
	// Arrange
	const { container } = await renderWithRouter({ initialLocation: PAGE });
	await customise("Installed capacity by carrier");

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
});
