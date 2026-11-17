import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import type { ConstraintCheckProblem } from "@tz-ps-conductor/sdk/generated/model/constraintCheckProblem";
import type { DerivedValue } from "@tz-ps-conductor/sdk/generated/model/derivedValue";
import type { ExpressionPreview } from "@tz-ps-conductor/sdk/generated/model/expressionPreview";
import type { ExpressionPreviewRequest } from "@tz-ps-conductor/sdk/generated/model/expressionPreviewRequest";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkDerivedValues } from "@tz-ps-conductor/sdk/generated/model/networkDerivedValues";
import {
	getCheckNetworkDerivedValuesMockHandler,
	getGetNetworkMockHandler,
	getPreviewNetworkExpressionMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getGetFrameworkMeasuresMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse, http } from "msw";
import { act } from "react";
import { expect, test } from "vitest";
import { readDraft, writeDraft } from "#/features/components/draft/store";
import { CHECK_DELAY_MS } from "#/features/networks/constraint-check";
import { colouredText, expressionOf } from "#/test/expression";
import {
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	fieldReference,
	measureDescription,
	network,
	version,
} from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

const DERIVED_VALUES = "*/projects/:project/networks/:name/derived-values";

const FACTOR: DerivedValue = {
	name: "Wind capacity factor",
	expression: 'capacity_factor(Generator[carrier="wind"])',
	unit: "p.u.",
	description: "Per wind farm",
};
const PRICE: DerivedValue = {
	name: "Mean price",
	expression: "mean(Bus.marginal_price, over=time)",
	unit: "currency/MWh",
	description: "",
};

interface Sent {
	ifMatch: string | null;
	body: unknown;
}

function serveDerivedValues(
	derivedValues: DerivedValue[] | undefined,
	parent: string | null = "v-7",
) {
	const state = {
		network: network("Iberia 2035", "iberia-base", {
			version_id: "v-7",
			derived_values: derivedValues,
		}) as Network,
		written: [] as Sent[],
	};
	server.use(
		getGetNetworkMockHandler(() => state.network),
		http.put(DERIVED_VALUES, async ({ request }) => {
			const body = (await request.json()) as {
				derived_values: DerivedValue[];
			};
			state.written.push({ ifMatch: request.headers.get("If-Match"), body });
			state.network = {
				...state.network,
				version_id: "v-8",
				derived_values: body.derived_values,
			};
			return HttpResponse.json(
				version(8, "Saved custom statistics", { parent_version_id: parent }),
			);
		}),
	);
	return state;
}

const TYPES: Record<string, ComponentTypeDescription> = {
	buses: componentTypeDescription("Bus", "buses", {
		fields: [
			field("carrier", { value_type: "string" }),
			field("v_nom", { display_name: "Nominal voltage", unit: "kV" }),
			field("marginal_price", {
				is_output: true,
				series_support: "optional",
				unit: "currency/MWh",
				display_name: "Marginal price",
			}),
		],
	}),
	generators: componentTypeDescription("Generator", "generators", {
		fields: [
			field("bus", {
				value_type: "string",
				references: fieldReference("Bus"),
			}),
			field("carrier", { value_type: "string" }),
			field("p", {
				is_output: true,
				kind: "variable",
				series_support: "optional",
				unit: "MW",
				display_name: "Active power",
			}),
			field("p_set", { unit: "MW" }),
			field("p_nom_opt", {
				is_output: true,
				unit: "MW",
				display_name: "Optimal nominal power",
			}),
		],
	}),
};

function serveTypes() {
	server.use(
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
				componentTypeSummary("GlobalConstraint", "global_constraints"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(
			({ params }) =>
				TYPES[String(params.type)] ??
				componentTypeDescription(String(params.type), String(params.type)),
		),
	);
}

function servePreview(
	answer: (sent: ExpressionPreviewRequest) => ExpressionPreview,
) {
	const sent: ExpressionPreviewRequest[] = [];
	server.use(
		getPreviewNetworkExpressionMockHandler(async ({ request }) => {
			const body = (await request.json()) as ExpressionPreviewRequest;
			sent.push(body);
			return answer(body);
		}),
	);
	return sent;
}

function preview(
	overrides: Partial<ExpressionPreview> = {},
): ExpressionPreview {
	return {
		version_id: "v-7",
		timesteps: [],
		matched: 0,
		components: [],
		value: null,
		problem: null,
		...overrides,
	};
}

async function openPage() {
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base/statistics",
	});
	await screen.findByRole("heading", { name: "Custom statistics" });
	return within(screen.getByRole("region", { name: "Custom statistics" }));
}

async function openAddDialog() {
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Add custom statistic" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Add custom statistic",
	});
	return { dialog, box: within(dialog).getByLabelText("Expression") };
}

async function fillDialog(
	dialog: HTMLElement,
	values: {
		name?: string;
		unit?: string;
		description?: string;
		expression?: string;
	},
) {
	for (const [label, value] of [
		["Name", values.name],
		["Unit (optional)", values.unit],
		["Description (optional)", values.description],
		["Expression", values.expression],
	] as const) {
		if (value !== undefined) {
			const box = within(dialog).getByLabelText(label);
			await userEvent.clear(box);
			await userEvent.click(box);
			await userEvent.paste(value);
		}
	}
}

function optionLabels() {
	return within(screen.getByRole("listbox", { name: "Completions" }))
		.getAllByRole("option")
		.map((option) => option.textContent);
}

test("the Custom statistics section lists each one's name, unit, expression and description", async () => {
	// Arrange
	serveDerivedValues([FACTOR, PRICE]);

	// Act
	const section = await openPage();

	// Assert
	const rows = [
		...section.getByRole("list", { name: "Custom statistics" }).children,
	];
	expect(rows).toHaveLength(2);
	expect(rows[0]).toHaveTextContent("Wind capacity factor");
	expect(rows[0]).toHaveTextContent("p.u.");
	expect(
		within(rows[0] as HTMLElement).getByText(expressionOf(FACTOR.expression)),
	).toHaveClass("font-mono");
	expect(rows[0]).toHaveTextContent("Per wind farm");
	expect(rows[1]).toHaveTextContent("Mean price");
	expect(rows[1]).toHaveTextContent("currency/MWh");
});

test("a network with no custom statistics says so and offers Add custom statistic", async () => {
	// Arrange
	serveDerivedValues(undefined);

	// Act
	const section = await openPage();

	// Assert
	expect(section.getByText(/No custom statistics/)).toBeInTheDocument();
	expect(
		section.getByRole("button", { name: "Add custom statistic" }),
	).toBeEnabled();
});

test("Add custom statistic writes the whole list with the version's If-Match, titled by what it adds", async () => {
	// Arrange
	const state = serveDerivedValues([FACTOR]);
	const { dialog } = await openAddDialog();

	// Act
	await fillDialog(dialog, {
		name: " Mean price ",
		unit: "currency/MWh",
		expression: PRICE.expression,
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await screen.findByText("Saved custom statistic Mean price."),
	).toBeInTheDocument();
	expect(state.written).toEqual([
		{
			ifMatch: '"v-7"',
			body: {
				derived_values: [FACTOR, PRICE],
				title: "Add custom statistic Mean price",
			},
		},
	]);
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Add custom statistic" }),
		).not.toBeInTheDocument(),
	);
});

test("editing a custom statistic replaces it in place, titled by its name", async () => {
	// Arrange
	const state = serveDerivedValues([FACTOR, PRICE]);
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Edit Wind capacity factor" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Edit custom statistic",
	});
	expect(within(dialog).getByLabelText("Unit (optional)")).toHaveValue("p.u.");

	// Act
	await fillDialog(dialog, {
		expression: "capacity_factor(Generator)",
		description: "Every generator",
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	await screen.findByText("Saved custom statistic Wind capacity factor.");
	expect(state.written).toEqual([
		{
			ifMatch: '"v-7"',
			body: {
				derived_values: [
					{
						...FACTOR,
						expression: "capacity_factor(Generator)",
						description: "Every generator",
					},
					PRICE,
				],
				title: "Edit custom statistic Wind capacity factor",
			},
		},
	]);
});

test("deleting a custom statistic writes the list without it, titled by its name", async () => {
	// Arrange
	const state = serveDerivedValues([FACTOR, PRICE]);
	const section = await openPage();

	// Act
	await userEvent.click(
		section.getByRole("button", { name: "Delete Wind capacity factor" }),
	);
	const confirm = await screen.findByRole("alertdialog", {
		name: "Delete Wind capacity factor?",
	});
	await userEvent.click(
		within(confirm).getByRole("button", { name: "Delete custom statistic" }),
	);

	// Assert
	expect(
		await screen.findByText("Deleted custom statistic Wind capacity factor."),
	).toBeInTheDocument();
	expect(state.written).toEqual([
		{
			ifMatch: '"v-7"',
			body: {
				derived_values: [PRICE],
				title: "Delete custom statistic Wind capacity factor",
			},
		},
	]);
});

test("deleting a custom statistic whose name has a line break sends a one-line title", async () => {
	// Arrange
	const broken: DerivedValue = { ...FACTOR, name: "Wind\ncapacity  factor" };
	const state = serveDerivedValues([broken, PRICE]);
	server.use(
		http.put(DERIVED_VALUES, async ({ request }) => {
			const body = (await request.json()) as { title: string };
			state.written.push({ ifMatch: null, body });
			if (/[\r\n]/.test(body.title)) {
				return problemResponse(422, "invalid-request", "title is not one line");
			}
			return HttpResponse.json(version(8, "Saved custom statistics"));
		}),
	);
	const section = await openPage();

	// Act
	await userEvent.click(section.getByRole("button", { name: /^Delete Wind/ }));
	const confirm = await screen.findByRole("alertdialog");
	await userEvent.click(
		within(confirm).getByRole("button", { name: "Delete custom statistic" }),
	);

	// Assert
	await waitFor(() => expect(state.written).toHaveLength(1));
	expect(state.written[0]?.body).toMatchObject({
		title: "Delete custom statistic Wind capacity factor",
	});
});

test("a comparison is refused as a custom statistic as it is typed, and Save still sends it", async () => {
	// Arrange
	const state = serveDerivedValues([]);
	server.use(
		http.put(DERIVED_VALUES, async ({ request }) => {
			state.written.push({ ifMatch: null, body: await request.json() });
			return problemResponse(
				422,
				"invalid-derived-values",
				"Mean price is not a custom statistic.",
				{
					errors: [
						{
							location: "body.derived_values.0.expression",
							message: "Expected the end, but found `<=`.",
							position: 17,
						},
					],
				},
			);
		}),
	);
	const { dialog, box } = await openAddDialog();

	// Act
	await fillDialog(dialog, {
		name: "Mean price",
		expression: "sum(Generator.p) <= 5",
	});

	// Assert
	await waitFor(() =>
		expect(box).toHaveAccessibleDescription(
			"Expected `+`, `-`, `*`, `/` or the end of the expression, but found `<=`.",
		),
	);
	expect(within(dialog).getByTestId("expression-underline")).toHaveTextContent(
		"<=",
	);
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
	await waitFor(() => expect(state.written).toHaveLength(1));
	await waitFor(() =>
		expect(box).toHaveAccessibleDescription(
			"Expected the end, but found `<=`.",
		),
	);
	expect(
		screen.getByRole("dialog", { name: "Add custom statistic" }),
	).toBeInTheDocument();
});

test("a shape error elsewhere in the expression, such as supply(Generator.p), shows as it is typed", async () => {
	// Arrange
	serveDerivedValues([PRICE]);
	const checked: NetworkDerivedValues[] = [];
	server.use(
		getCheckNetworkDerivedValuesMockHandler(async ({ request }) => {
			const sent = (await request.json()) as NetworkDerivedValues;
			checked.push(sent);
			return {
				derived_values: sent.derived_values.map(({ name, expression }) => ({
					name,
					problems:
						expression === "supply(Generator.p)"
							? [
									{
										severity: "error",
										message:
											"`supply` takes components, or nothing for all of them.",
										position: 0,
										end: 19,
									},
								]
							: [],
				})),
			};
		}),
	);
	const { dialog, box } = await openAddDialog();

	// Act
	await fillDialog(dialog, {
		name: "Supply",
		expression: "supply(Generator.p)",
	});

	// Assert
	await waitFor(() =>
		expect(box).toHaveAccessibleDescription(
			"P of every Generator. `supply` takes components, or nothing for all of them.",
		),
	);
	expect(within(dialog).getByTestId("expression-underline")).toHaveTextContent(
		"supply",
	);
	await waitFor(() =>
		expect(checked.at(-1)).toEqual({
			derived_values: [
				PRICE,
				{ name: "Supply", expression: "supply(Generator.p)" },
			],
		}),
	);
});

test("a measure called on a type it has no rows for is refused as it is typed", async () => {
	// Arrange
	serveDerivedValues([]);
	server.use(
		getCheckNetworkDerivedValuesMockHandler(async () => {
			await delay("infinite");
			return { derived_values: [] };
		}),
	);
	const { dialog, box } = await openAddDialog();

	// Act
	await fillDialog(dialog, {
		name: "Price",
		expression: "load_weighted_price(Generator)",
	});

	// Assert
	await waitFor(() =>
		expect(box).toHaveAccessibleDescription(
			/`load_weighted_price` takes only components of `Bus`\.$/,
		),
	);
});

test("a warning from the check shows below the expression", async () => {
	// Arrange
	serveDerivedValues([]);
	server.use(
		getCheckNetworkDerivedValuesMockHandler(async ({ request }) => {
			const sent = (await request.json()) as NetworkDerivedValues;
			return {
				derived_values: sent.derived_values.map(({ name }) => ({
					name,
					problems: [
						{
							severity: "warning",
							message: "No Generator matches all of these filters.",
							position: 4,
							end: 32,
						},
					],
				})),
			};
		}),
	);
	const { dialog } = await openAddDialog();

	// Act
	await fillDialog(dialog, {
		name: "Solar",
		expression: 'sum(Generator[carrier="solar"].p)',
	});

	// Assert
	const warnings = await within(dialog).findByRole("list", {
		name: "Warnings",
	});
	expect(warnings).toHaveTextContent(
		"No Generator matches all of these filters.",
	);
});

test("the custom statistic editor offers a measure and a built-in with its unit", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "sup");

	// Assert
	await waitFor(() => expect(optionLabels()).toEqual(["supplyMWh"]));
	await userEvent.keyboard("{Enter}");
	expect(box).toHaveValue("supply()");
	await userEvent.clear(box);
	await userEvent.type(box, "capacity_f");
	await waitFor(() => expect(optionLabels()).toEqual(["capacity_factorp.u."]));
});

test("the custom statistic editor offers the measures of the network's framework alone", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	server.use(
		getGetFrameworkMeasuresMockHandler({
			measures: [
				measureDescription("supply", "MWh", ["components"], "Supply."),
			],
			built_ins: [],
		}),
	);
	const { box } = await openAddDialog();

	await userEvent.type(box, "sup");
	await waitFor(() => expect(optionLabels()).toEqual(["supplyMWh"]));

	// Act
	await userEvent.clear(box);
	await userEvent.type(box, "rev");

	// Assert
	expect(
		screen.queryByRole("listbox", { name: "Completions" }),
	).not.toBeInTheDocument();
});

test("the custom statistic editor offers a Calliope measure and the run-level built-ins in the framework's own words, unscaled", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	server.use(
		getGetFrameworkMeasuresMockHandler({
			measures: [
				measureDescription(
					"supply",
					"energy",
					["components", "time"],
					"Supply.",
				),
			],
			built_ins: [
				measureDescription("objective", "cost", [], "Objective."),
				measureDescription(
					"total_timestep_weight",
					"unitless",
					[],
					"The sum of the snapshot weighting that counts energy: generators for PyPSA, or 1 at each timestep for a framework that names none.",
				),
			],
		}),
	);
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "sup");

	// Assert
	await waitFor(() => expect(optionLabels()).toEqual(["supplyenergy"]));
	await userEvent.clear(box);
	await userEvent.type(box, "obj");
	await waitFor(() => expect(optionLabels()).toEqual(["objectivecost"]));
	await userEvent.keyboard("{Enter}");
	expect(box).toHaveValue("objective()");
});

test("the empty expression box shows an example statistic", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();

	// Act
	const { box } = await openAddDialog();

	// Assert
	expect(box).toHaveAttribute(
		"placeholder",
		"e.g. mean(Bus.marginal_price, over=time)",
	);
});

test("the custom statistic editor offers every component type, and a type's results and references", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "G");

	// Assert
	await waitFor(() =>
		expect(optionLabels()).toEqual([
			"Generator",
			"GlobalConstraint",
			"optimal_energy_capacityMWh",
			"installed_energy_capacityMWh",
			"congestion_rentcurrency",
			"load_weighted_pricecurrency/MWh",
			"total_timestep_weightunitless",
		]),
	);
	await userEvent.keyboard("{Enter}.");
	await waitFor(() =>
		expect(optionLabels()).toEqual([
			"pvariable · MW",
			"p_setinput · MW",
			"p_nom_optresult · MW",
			"bus→ Bus",
		]),
	);
	await userEvent.type(box, "bus.");
	await waitFor(() =>
		expect(optionLabels()).toEqual([
			"v_nominput · kV",
			"marginal_priceresult · currency/MWh",
		]),
	);
});

test("the custom statistic editor offers the functions, and accepting one writes its call", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "cou");

	// Assert
	await waitFor(() => expect(optionLabels()).toEqual(["countfunction"]));
	await userEvent.keyboard("{Enter}");
	expect(box).toHaveValue("count()");
	await userEvent.clear(box);
	await userEvent.type(box, "obj");
	await waitFor(() => expect(optionLabels()).toEqual(["objectivecurrency"]));
	await userEvent.keyboard("{Enter}");
	expect(box).toHaveValue("objective()");
});

test("in a condition the custom statistic editor offers and, or and not as they are typed", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "count(Bus.marginal_price > 100 a");

	// Assert
	await waitFor(() => expect(optionLabels()).toEqual(["and"]));
	await userEvent.keyboard("{Enter}");
	expect(box).toHaveValue("count(Bus.marginal_price > 100 and )");
	await userEvent.keyboard("no");
	await waitFor(() => expect(optionLabels()).toEqual(["not"]));
	await userEvent.keyboard("{Enter}");
	await userEvent.keyboard("Bu");
	await waitFor(() => expect(optionLabels()).toEqual(["Bus"]));
	await userEvent.keyboard("{Enter}.mar");
	await waitFor(() =>
		expect(optionLabels()).toEqual(["marginal_priceresult · currency/MWh"]),
	);
});

test("a condition missing after and is refused as it is typed", async () => {
	// Arrange
	serveDerivedValues([]);
	const { dialog, box } = await openAddDialog();

	// Act
	await fillDialog(dialog, {
		name: "Dear hours",
		expression: "count(Bus.marginal_price > 100 and)",
	});

	// Assert
	await waitFor(() =>
		expect(box).toHaveAccessibleDescription(
			"Expected a condition after `and`, but found `)`.",
		),
	);
	expect(within(dialog).getByTestId("expression-underline")).toHaveTextContent(
		")",
	);
});

test("the custom statistic editor offers a type's input fields as filter keys after its bracket", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "mean(Bus[[");

	// Assert
	await waitFor(() =>
		expect(optionLabels()).toEqual(["name", "carrier", "v_nom"]),
	);
});

test("a valid custom statistic previews the values of the reference at the cursor", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const sent = servePreview(() =>
		preview({
			timesteps: ["2030-01-01 00:00", "2030-01-01 01:00"],
			matched: 7,
			components: [
				{ component_type: "Generator", component: "gas_north" },
				{ component_type: "Generator", component: "wind_north" },
			],
			value: {
				dimensions: ["components", "time"],
				rows: [
					{
						component_type: "Generator",
						component: "gas_north",
						total: 300,
						values: [100, 200],
					},
					{
						component_type: "Generator",
						component: "wind_north",
						total: null,
						values: [null, "Infinity"],
					},
				],
			},
		}),
	);
	const { dialog, box } = await openAddDialog();

	// Act
	await fillDialog(dialog, {
		expression: 'Generator[carrier="gas"].p / 2',
	});

	// Assert
	const table = await within(dialog).findByRole("table", { name: "Preview" });
	expect(sent.at(-1)).toEqual({
		mode: "derived",
		reference: 'Generator[carrier="gas"].p',
		limit: 5,
	});
	expect(within(dialog).getByText("Matches 7 components")).toBeInTheDocument();
	expect(
		within(table)
			.getAllByRole("row")
			.map((row) => row.textContent),
	).toEqual([
		"Component2030-01-01 00:002030-01-01 01:00",
		"gas_north100200",
		"wind_north—∞",
	]);
	expect(box).toHaveValue('Generator[carrier="gas"].p / 2');
});

test("a measure's selection previews the components it matches", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const sent = servePreview(() =>
		preview({
			matched: 3,
			components: [
				{ component_type: "Generator", component: "wind_north" },
				{ component_type: "Generator", component: "wind_south" },
			],
		}),
	);
	const { dialog } = await openAddDialog();

	// Act
	await fillDialog(dialog, { expression: FACTOR.expression });

	// Assert
	await waitFor(() => expect(sent.at(-1)?.reference).toBe(FACTOR.expression));
	const reading = within(dialog).getByRole("region", { name: "At the cursor" });
	await waitFor(() =>
		expect(reading).toHaveTextContent(
			'Capacity_factor (p.u.) of each Generator whose carrier is "wind".',
		),
	);
	expect(reading).toHaveTextContent("Matches 3 components");
	expect(reading).toHaveTextContent("wind_north, wind_south and 1 more");
});

test("a measure over time reads with its unit at each timestep", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const { dialog } = await openAddDialog();

	// Act
	await fillDialog(dialog, { expression: "supply(Generator)" });

	// Assert
	const reading = await within(dialog).findByRole("region", {
		name: "At the cursor",
	});
	await waitFor(() =>
		expect(reading).toHaveTextContent(
			"Supply (MWh) of every Generator, at each timestep.",
		),
	);
});

test("a preview the server refuses shows its message", async () => {
	// Arrange
	serveDerivedValues([]);
	servePreview(() =>
		preview({
			problem: {
				message: "`Generator.p_nim` is not an attribute.",
				position: 10,
				end: 15,
				severity: "error",
			},
		}),
	);
	const { dialog } = await openAddDialog();

	// Act
	await fillDialog(dialog, { expression: "Generator.p_nim" });

	// Assert
	const reading = within(dialog).getByRole("region", { name: "At the cursor" });
	await waitFor(() =>
		expect(reading).toHaveTextContent("`Generator.p_nim` is not an attribute."),
	);
	expect(within(reading).queryByRole("table")).not.toBeInTheDocument();
});

test("a refusal underlines the position the server gives, not the syntax check's", async () => {
	// Arrange
	const state = serveDerivedValues([]);
	server.use(
		http.put(DERIVED_VALUES, async ({ request }) => {
			state.written.push({ ifMatch: null, body: await request.json() });
			return problemResponse(
				422,
				"invalid-derived-values",
				"Mean price is not a custom statistic.",
				{
					errors: [
						{
							location: "body.derived_values.0.expression",
							message: "`Generator.p_nim` is not an attribute.",
							position: 10,
							end: 15,
						},
					],
				},
			);
		}),
	);
	const { dialog } = await openAddDialog();
	await fillDialog(dialog, {
		name: "Mean price",
		expression: "Generator.p_nim * 2",
	});

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	await waitFor(() =>
		expect(
			within(dialog).getByTestId("expression-underline"),
		).toHaveTextContent("p_nim"),
	);
});

test("after a 412 and Reload, Save sends the version Reload fetched", async () => {
	// Arrange
	const state = serveDerivedValues([FACTOR]);
	let refuse = true;
	server.use(
		http.put(DERIVED_VALUES, async ({ request }) => {
			state.written.push({
				ifMatch: request.headers.get("If-Match"),
				body: await request.json(),
			});
			if (refuse) {
				refuse = false;
				return problemResponse(
					412,
					"precondition-failed",
					"The network changed.",
				);
			}
			return HttpResponse.json(version(10, "Saved custom statistics"));
		}),
	);
	const { dialog } = await openAddDialog();
	await fillDialog(dialog, {
		name: "Mean price",
		expression: PRICE.expression,
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
	await within(dialog).findByText("iberia-base changed since you opened it.");
	state.network = { ...state.network, version_id: "v-9" };

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
	await waitFor(() =>
		expect(
			within(dialog).queryByText("iberia-base changed since you opened it."),
		).not.toBeInTheDocument(),
	);
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	await screen.findByText("Saved custom statistic Mean price.");
	expect(state.written.map(({ ifMatch }) => ifMatch)).toEqual([
		'"v-7"',
		'"v-9"',
	]);
});

test("a refusal of another custom statistic in the list names it", async () => {
	// Arrange
	serveDerivedValues([FACTOR, PRICE]);
	server.use(
		http.put(DERIVED_VALUES, () =>
			problemResponse(
				422,
				"invalid-derived-values",
				"A custom statistic is not valid.",
				{
					errors: [
						{
							location: "body.derived_values.0.expression",
							message: "`capacity_factor` is not a measure.",
							position: 0,
						},
					],
				},
			),
		),
	);
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Edit Mean price" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Edit custom statistic",
	});

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await within(dialog).findByText(
			"Wind capacity factor: `capacity_factor` is not a measure.",
		),
	).toBeInTheDocument();
});

test("each custom statistic's expression is coloured by class", async () => {
	// Arrange
	serveDerivedValues([PRICE]);

	// Act
	const section = await openPage();

	// Assert
	const expression = section.getByText(expressionOf(PRICE.expression));
	expect(colouredText(expression)).toEqual([
		["function", "mean"],
		["type", "Bus"],
		["attribute", "marginal_price"],
		["keyword", "over"],
		["attribute", "time"],
	]);
});

test("a custom statistic's expression is coloured by class as it is typed", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const { box } = await openAddDialog();

	// Act
	await userEvent.click(box);
	await userEvent.paste("mean(Bus.marginal_price, over=time)");

	// Assert
	const overlay = box.parentElement?.querySelector("[aria-hidden]");
	expect(colouredText(overlay as Element)).toEqual([
		["function", "mean"],
		["type", "Bus"],
		["attribute", "marginal_price"],
		["keyword", "over"],
		["attribute", "time"],
	]);
});

test("the caret inside where( shows its signature and description, with the current argument marked", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const { dialog, box } = await openAddDialog();

	// Act
	await userEvent.click(box);
	await userEvent.paste("where(");

	// Assert
	const reading = within(dialog).getByRole("region", { name: "At the cursor" });
	expect(reading).toHaveTextContent("where(condition, value, otherwise?)");
	expect(reading).toHaveTextContent(
		"The value where the condition holds, else otherwise, else nothing.",
	);
	expect(markedArgument(reading)).toBe("condition");
	await userEvent.paste("1, ");
	expect(markedArgument(reading)).toBe("value");
});

test("a measure's signature and description come from its framework", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const { dialog, box } = await openAddDialog();

	// Act
	await userEvent.click(box);
	await userEvent.paste("capacity_factor(");

	// Assert
	const reading = within(dialog).getByRole("region", { name: "At the cursor" });
	await waitFor(() =>
		expect(reading).toHaveTextContent("capacity_factor(components?)"),
	);
	expect(reading).toHaveTextContent(
		"The supply over the horizon as a share of what the optimal capacity could supply.",
	);
	expect(markedArgument(reading)).toBe("components?");
});

test("moving the caret between arguments updates the signature in the live region", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const { dialog, box } = await openAddDialog();
	await userEvent.click(box);
	await userEvent.paste("where(1, 2, 3)");
	const reading = () =>
		within(dialog).queryByRole("region", { name: "At the cursor" });

	// Act
	await userEvent.keyboard("{Home}{ArrowRight>9/}");

	// Assert
	expect(reading()?.closest("[aria-live=polite]")).not.toBeNull();
	expect(markedArgument(reading())).toBe("value");
	await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
	expect(markedArgument(reading())).toBe("otherwise?");
	await userEvent.keyboard("{End}");
	expect(reading()?.textContent ?? "").not.toContain("where(condition");
});

test("an attribute offer shows its unit beside its kind", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "Generator.p_s");

	// Assert
	await waitFor(() => expect(optionLabels()).toEqual(["p_setinput · MW"]));
});

test("Alt+Space opens the completions, and the field's tooltip names both shortcuts", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const { box } = await openAddDialog();
	await userEvent.click(box);
	await userEvent.paste("Gen");
	await userEvent.keyboard("{Escape}");
	expect(
		screen.queryByRole("listbox", { name: "Completions" }),
	).not.toBeInTheDocument();

	// Act
	await userEvent.keyboard("{Alt>}[Space]{/Alt}");

	// Assert
	await waitFor(() => expect(optionLabels()).toEqual(["Generator"]));
	expect(box).toHaveValue("Gen");
	expect(box).toHaveAttribute("title", "Completions: Ctrl+Space or Alt+Space");
});

function markedArgument(reading: HTMLElement | null) {
	return reading?.querySelector("[aria-current=true]")?.textContent;
}

// Holds every check until the test answers it, with the same problems for each
// custom statistic sent.
function holdChecks() {
	const held: {
		expressions: string[];
		answer: (problems: ConstraintCheckProblem[]) => void;
	}[] = [];
	server.use(
		getCheckNetworkDerivedValuesMockHandler(async ({ request }) => {
			const sent = (await request.json()) as NetworkDerivedValues;
			const problems = await new Promise<ConstraintCheckProblem[]>((answer) =>
				held.push({
					expressions: sent.derived_values.map(({ expression }) => expression),
					answer,
				}),
			);
			return {
				derived_values: sent.derived_values.map(({ name }) => ({
					name,
					problems,
				})),
			};
		}),
	);
	return held;
}

function unknownNames(box: HTMLElement) {
	const overlay = box.parentElement?.querySelector("[aria-hidden]");
	return [...(overlay?.querySelectorAll("[data-unknown]") ?? [])].map(
		(span) => span.textContent,
	);
}

const NOT_AN_ATTRIBUTE = "`Generator.pp` is not an attribute.";

test("an attribute the type does not have is refused while the check is held", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const held = holdChecks();
	const { dialog, box } = await openAddDialog();

	// Act
	await fillDialog(dialog, { name: "Total", expression: "sum(Generator.pp)" });

	// Assert
	await waitFor(() =>
		expect(box).toHaveAccessibleDescription(
			expect.stringContaining(NOT_AN_ATTRIBUTE),
		),
	);
	expect(within(dialog).getByTestId("expression-underline")).toHaveTextContent(
		"pp",
	);
	await waitFor(() => expect(held).toHaveLength(1));
	held[0]?.answer([]);
});

test("once the check answers the text typed, its problems replace the browser's", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const held = holdChecks();
	const { dialog, box } = await openAddDialog();
	await fillDialog(dialog, { name: "Total", expression: "sum(Generator.pp)" });
	await within(dialog).findByTestId("expression-underline");
	await waitFor(() => expect(held).toHaveLength(1));

	// Act
	held[0]?.answer([
		{ severity: "error", message: "The server says no.", position: 0, end: 3 },
	]);

	// Assert
	await waitFor(() =>
		expect(
			within(dialog).getByTestId("expression-underline"),
		).toHaveTextContent("sum"),
	);
	expect(box).toHaveAccessibleDescription(
		expect.stringContaining("The server says no."),
	);
	expect(box).not.toHaveAccessibleDescription(
		expect.stringContaining(NOT_AN_ATTRIBUTE),
	);
});

test("a measure the framework does not list is left to the check", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	server.use(
		getGetFrameworkMeasuresMockHandler({
			measures: [
				measureDescription("supply", "MWh", ["components", "time"], ""),
			],
			built_ins: [],
		}),
	);
	const held = holdChecks();
	const { dialog, box } = await openAddDialog();
	await fillDialog(dialog, { name: "Total", expression: "sum(revenue())" });
	await waitFor(() => expect(held).toHaveLength(1));
	expect(
		within(dialog).queryByTestId("expression-underline"),
	).not.toBeInTheDocument();

	// Act
	held[0]?.answer([
		{
			severity: "error",
			message: "`revenue` needs prices.",
			position: 4,
			end: 13,
		},
	]);

	// Assert
	await waitFor(() =>
		expect(box).toHaveAccessibleDescription(
			expect.stringContaining("`revenue` needs prices."),
		),
	);
	expect(box).not.toHaveAccessibleDescription(
		expect.stringContaining("can't be used in a derived value yet"),
	);
});

test("a type or an attribute the framework does not have is coloured as an error as it is typed", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	holdChecks();
	const { box } = await openAddDialog();

	// Act
	await userEvent.click(box);
	await userEvent.paste("sum(Generatr.p) + sum(Generator.pp) + sum(Bus.v_nom)");

	// Assert
	await waitFor(() => expect(unknownNames(box)).toEqual(["Generatr", "pp"]));
});

test("typing fast sends one check and reads each named type's fields once", async () => {
	// Arrange
	serveDerivedValues([]);
	serveTypes();
	const checked: string[] = [];
	server.use(
		getCheckNetworkDerivedValuesMockHandler(async ({ request }) => {
			const sent = (await request.json()) as NetworkDerivedValues;
			checked.push(...sent.derived_values.map(({ expression }) => expression));
			return {
				derived_values: sent.derived_values.map(({ name }) => ({
					name,
					problems: [],
				})),
			};
		}),
	);
	const read: string[] = [];
	server.events.on("request:start", ({ request }) => {
		const path = new URL(request.url).pathname;
		if (path.includes("/component-types/")) {
			read.push(path.split("/").at(-1) ?? "");
		}
	});
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "sum(Generator.p) + sum(Bus.v_nom)", {
		delay: 10,
	});
	await new Promise((resolve) => setTimeout(resolve, CHECK_DELAY_MS + 300));

	// Assert
	server.events.removeAllListeners("request:start");
	expect(checked).toEqual(["sum(Generator.p) + sum(Bus.v_nom)"]);
	expect([...read].sort()).toEqual(["buses", "generators"]);
});

const EDIT = {
	op: "update",
	type: "generators",
	name: "ES1-ccgt",
	patch: { p_nom: 3600 },
	before: { p_nom: 3300 },
} as const;

function draftOn(baseVersion: string) {
	act(() =>
		writeDraft("Iberia 2035", "iberia-base", { baseVersion, entries: [EDIT] }),
	);
}

test("a custom statistic save moves a pending draft onto the new version", async () => {
	// Arrange
	serveDerivedValues([FACTOR]);
	draftOn("v-7");
	const { dialog } = await openAddDialog();

	// Act
	await fillDialog(dialog, {
		name: "Mean price",
		unit: "currency/MWh",
		expression: PRICE.expression,
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
	await screen.findByText("Saved custom statistic Mean price.");

	// Assert
	await waitFor(() =>
		expect(readDraft("Iberia 2035", "iberia-base")?.baseVersion).toBe("v-8"),
	);
});

test("a custom statistic delete moves a pending draft onto the new version", async () => {
	// Arrange
	serveDerivedValues([FACTOR, PRICE]);
	draftOn("v-7");
	const section = await openPage();

	// Act
	await userEvent.click(
		section.getByRole("button", { name: "Delete Wind capacity factor" }),
	);
	const confirm = await screen.findByRole("alertdialog", {
		name: "Delete Wind capacity factor?",
	});
	await userEvent.click(
		within(confirm).getByRole("button", { name: "Delete custom statistic" }),
	);
	await screen.findByText("Deleted custom statistic Wind capacity factor.");

	// Assert
	await waitFor(() =>
		expect(readDraft("Iberia 2035", "iberia-base")?.baseVersion).toBe("v-8"),
	);
});

test("on storage that keeps no history, a custom statistic save moves a pending draft on the version it replaced", async () => {
	// Arrange
	serveDerivedValues([FACTOR], null);
	draftOn("v-7");
	const { dialog } = await openAddDialog();

	// Act
	await fillDialog(dialog, {
		name: "Mean price",
		unit: "currency/MWh",
		expression: PRICE.expression,
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
	await screen.findByText("Saved custom statistic Mean price.");

	// Assert
	await waitFor(() =>
		expect(readDraft("Iberia 2035", "iberia-base")?.baseVersion).toBe("v-8"),
	);
});

test("on storage that keeps no history, a custom statistic delete moves a pending draft on the version it replaced", async () => {
	// Arrange
	serveDerivedValues([FACTOR, PRICE], null);
	draftOn("v-7");
	const section = await openPage();

	// Act
	await userEvent.click(
		section.getByRole("button", { name: "Delete Wind capacity factor" }),
	);
	const confirm = await screen.findByRole("alertdialog", {
		name: "Delete Wind capacity factor?",
	});
	await userEvent.click(
		within(confirm).getByRole("button", { name: "Delete custom statistic" }),
	);
	await screen.findByText("Deleted custom statistic Wind capacity factor.");

	// Assert
	await waitFor(() =>
		expect(readDraft("Iberia 2035", "iberia-base")?.baseVersion).toBe("v-8"),
	);
});

test("a custom statistic save whose version has another parent than the draft's base leaves the draft on the version it was made on", async () => {
	// Arrange
	serveDerivedValues([FACTOR], "v-6");
	draftOn("v-7");
	const { dialog } = await openAddDialog();

	// Act
	await fillDialog(dialog, {
		name: "Mean price",
		unit: "currency/MWh",
		expression: PRICE.expression,
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
	await screen.findByText("Saved custom statistic Mean price.");

	// Assert
	expect(readDraft("Iberia 2035", "iberia-base")?.baseVersion).toBe("v-7");
});

test("closing a sheet whose expression was changed asks to discard, and Keep editing keeps it open", async () => {
	// Arrange
	serveDerivedValues([PRICE]);
	serveTypes();
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Edit Mean price" }),
	);
	const sheet = await screen.findByRole("dialog", {
		name: "Edit custom statistic",
	});
	const box = within(sheet).getByLabelText("Expression");
	await userEvent.click(box);
	await userEvent.paste("1");
	await userEvent.tab();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	const ask = await screen.findByRole("alertdialog", {
		name: "Discard changes?",
	});
	await userEvent.click(
		within(ask).getByRole("button", { name: "Keep editing" }),
	);
	await waitFor(() =>
		expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
	);
	expect(
		screen.getByRole("dialog", { name: "Edit custom statistic" }),
	).toBeInTheDocument();
	expect(box).toHaveValue(`${PRICE.expression}1`);

	// Act
	await userEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Discard",
		}),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
});

test("typing and then undoing closes the sheet without asking", async () => {
	// Arrange
	serveDerivedValues([PRICE]);
	serveTypes();
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Edit Mean price" }),
	);
	const sheet = await screen.findByRole("dialog", {
		name: "Edit custom statistic",
	});
	const box = within(sheet).getByLabelText("Expression");
	await userEvent.click(box);
	await userEvent.keyboard("{End}1{Backspace}");
	await userEvent.tab();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
	expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
});
