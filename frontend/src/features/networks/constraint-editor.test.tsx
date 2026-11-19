import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { CheckedConstraint } from "@tz-ps-conductor/sdk/generated/model/checkedConstraint";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import type { Constraint } from "@tz-ps-conductor/sdk/generated/model/constraint";
import type { ConstraintCheckProblem } from "@tz-ps-conductor/sdk/generated/model/constraintCheckProblem";
import type { NetworkConstraints } from "@tz-ps-conductor/sdk/generated/model/networkConstraints";
import {
	getCheckNetworkConstraintsMockHandler,
	getGetNetworkMockHandler,
	getPreviewNetworkExpressionMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getGetFrameworkConstraintVocabularyMockHandler,
	getGetFrameworkMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { colouredText, expressionOf } from "#/test/expression";
import {
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	fieldReference,
	framework,
	network,
	pypsaConstraintVocabulary,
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
import { CHECK_DELAY_MS } from "./constraint-check";

const CONSTRAINTS = "*/projects/:project/networks/:name/constraints";

const CAP: Constraint = {
	name: "Gas cap",
	expression: 'sum(Generator[carrier="gas"].p) <= 4000',
};
const RATIO: Constraint = {
	name: "Battery ratio",
	expression: "sum(Link.p_nom) <= 10",
};

function serveNetwork(constraints: Constraint[] = []) {
	const written: unknown[] = [];
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", { version_id: "v-7", constraints }),
		),
		http.put(CONSTRAINTS, async ({ request }) => {
			written.push(await request.json());
			return HttpResponse.json(version(8, "Saved constraints"));
		}),
	);
	return written;
}

// Answers every check with `checked` for the constraint whose expression is
// `expression`, and no problems for the rest.
function serveCheck(expression: string, checked: Partial<CheckedConstraint>) {
	server.use(
		getCheckNetworkConstraintsMockHandler(async ({ request }) => {
			const { constraints } = (await request.json()) as NetworkConstraints;
			return {
				constraints: constraints.map((constraint) => ({
					name: constraint.name,
					problems: [],
					quantities: [],
					...(constraint.expression === expression ? checked : {}),
				})),
			};
		}),
	);
}

async function openPage() {
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await screen.findByRole("heading", { name: "Constraints" });
	return within(screen.getByRole("region", { name: "Constraints" }));
}

async function openAddDialog() {
	const section = await openPage();
	await userEvent.click(
		section.getByRole("button", { name: "Add constraint" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "Add constraint" });
	return { dialog, box: within(dialog).getByLabelText("Expression") };
}

async function enter(box: HTMLElement, text: string) {
	await userEvent.click(box);
	await userEvent.paste(text);
}

function optionLabels() {
	return within(screen.getByRole("listbox", { name: "Completions" }))
		.getAllByRole("option")
		.map((option) => option.textContent);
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
	links: componentTypeDescription("Link", "links", {
		fields: [
			field("bus0", {
				value_type: "string",
				references: fieldReference("Bus"),
			}),
			field("bus1", {
				value_type: "string",
				references: fieldReference("Bus"),
			}),
			field("p_nom", { kind: "variable", unit: "MW" }),
		],
	}),
	generators: componentTypeDescription("Generator", "generators", {
		fields: [
			field("bus", { value_type: "string", references: fieldReference("Bus") }),
			field("carrier", { value_type: "string" }),
			field("p_nom", {
				kind: "variable",
				unit: "MW",
				display_name: "Nominal power",
			}),
			field("capital_cost", { unit: "currency/MW" }),
			field("p", {
				is_output: true,
				kind: "variable",
				series_support: "optional",
				unit: "MW",
				display_name: "Active power",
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
				componentTypeSummary("Link", "links"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(
			({ params }) =>
				TYPES[String(params.type)] ??
				componentTypeDescription(String(params.type), String(params.type)),
		),
	);
}

function optionTexts() {
	return within(screen.getByRole("listbox", { name: "Completions" }))
		.getAllByRole("option")
		.map((option) => option.firstChild?.textContent);
}

test("typing sum(Li offers the component types, and the arrow keys and Enter write one in", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "sum(Li");

	// Assert
	expect(optionTexts()).toEqual(["Line", "Link"]);
	await userEvent.keyboard("{ArrowDown}{Enter}");
	expect(box).toHaveValue("sum(Link)");
	expect(
		screen.queryByRole("listbox", { name: "Completions" }),
	).not.toBeInTheDocument();
});

test("after a type's dot its attributes are offered, each with its kind", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "sum(Link.");

	// Assert
	await waitFor(() =>
		expect(optionLabels()).toEqual([
			"p_nomvariable · MW",
			"p0variable",
			"p1variable",
			"efficiencyinput",
			"bus0→ Bus",
			"bus1→ Bus",
		]),
	);
	await userEvent.keyboard("{Enter}");
	expect(box).toHaveValue("sum(Link.p_nom)");
});

test("after a type's filters, a dot offers the type's attributes", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();

	// Act
	await enter(box, 'sum(Generator[carrier="gas"].');

	// Assert
	expect(optionTexts()).toEqual(["p_nom", "p", "p_max_pu"]);
});

test("after [ the type's filter keys are offered", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "sum(Transformer[[");

	// Assert
	expect(optionTexts()).toEqual(["name", "bus", "bus0", "bus1"]);
});

test("inside [carrier= the carriers the type's components hold are offered", async () => {
	// Arrange
	serveNetwork();
	server.use(
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
				componentTypeSummary("Link", "links"),
			]),
		),
		getListComponentsMockHandler(({ params }) =>
			params.type === "generators"
				? componentPage([
						component("Generator", "sun-1", { carrier: "solar" }),
						component("Generator", "wind-1", { carrier: "wind" }),
						component("Generator", "sun-2", { carrier: "solar" }),
					])
				: componentPage([component("Link", "hvdc", { carrier: "DC" })]),
		),
	);
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "sum(Generator[[carrier=");

	// Assert
	await waitFor(() => expect(optionTexts()).toEqual(["solar", "wind"]));
	await userEvent.keyboard("{ArrowDown}{Tab}");
	expect(box).toHaveValue('sum(Generator[carrier="wind"])');
});

test("a reference written bare, with no function around it, completes its type and attribute", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "Li");

	// Assert
	expect(optionTexts()).toEqual(["Line", "Link"]);
	await userEvent.type(box, "nk.p");
	expect(optionTexts()).toEqual(["p_nom", "p0", "p1"]);
});

test("after over= the dimensions a function collapses are offered", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "sum(Generator.p, over=");

	// Assert
	expect(optionTexts()).toEqual(["components", "time"]);
	await userEvent.keyboard("{ArrowDown}{Enter}");
	expect(box).toHaveValue("sum(Generator.p, over=time)");
});

test("after each filter operator the type's values are offered, and after a comma its keys", async () => {
	// Arrange
	serveNetwork();
	server.use(
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]),
		),
		getListComponentsMockHandler(() =>
			componentPage([
				component("Generator", "sun-1", { carrier: "solar" }),
				component("Generator", "wind-1", { carrier: "wind" }),
			]),
		),
	);
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "Generator[[carrier != ");

	// Assert
	await waitFor(() => expect(optionTexts()).toEqual(["solar", "wind"]));
	await userEvent.clear(box);
	await userEvent.type(box, "Generator[[carrier not in (");
	await waitFor(() => expect(optionTexts()).toEqual(["solar", "wind"]));
	await userEvent.clear(box);
	await userEvent.type(box, 'Generator[[carrier like "w');
	await waitFor(() => expect(optionTexts()).toEqual(["wind"]));
	await userEvent.clear(box);
	await userEvent.type(box, "Generator[[carrier=wind, ");
	expect(optionTexts()).toEqual(["name", "carrier", "bus"]);
});

test("after a type's dot, an attribute naming a component is offered as bus → Bus", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "Generator.");

	// Assert
	await waitFor(() =>
		expect(optionLabels()).toEqual([
			"p_nomvariable · MW",
			"pvariable · MW",
			"p_max_puinput",
			"bus→ Bus",
		]),
	);
});

test("after a step's dot, the attributes of the type it names are offered", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	server.use(
		getGetFrameworkConstraintVocabularyMockHandler({
			...pypsaConstraintVocabulary(),
			quantities: [
				...pypsaConstraintVocabulary().quantities,
				{ name: "Bus.v_mag_pu_set", kind: "input", filter_keys: ["name"] },
			],
		}),
	);
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "Generator.bus.");

	// Assert
	await waitFor(() => expect(optionLabels()).toEqual(["v_mag_pu_setinput"]));
	await userEvent.keyboard("{Enter}");
	expect(box).toHaveValue("Generator.bus.v_mag_pu_set");
});

test("in a filter, a key naming a component is offered as bus → Bus, and after its dot the inputs of the type it names", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "Generator[[");

	// Assert
	await waitFor(() =>
		expect(optionLabels()).toEqual(["name", "carrier", "bus→ Bus"]),
	);
	await userEvent.keyboard("bus.");
	await waitFor(() => expect(optionTexts()).toEqual(["carrier", "v_nom"]));
});

test("in a link's filter, bus is offered as bus → Bus, and after its dot the fields of the Bus", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "sum(Link[[");

	// Assert
	await waitFor(() =>
		expect(optionLabels()).toEqual([
			"name",
			"carrier",
			"bus→ Bus",
			"bus0→ Bus",
			"bus1→ Bus",
		]),
	);
	await userEvent.keyboard("bus.");
	await waitFor(() => expect(optionTexts()).toEqual(["carrier", "v_nom"]));
});

test("the reference at the cursor is the textarea's description, so it is read on focus", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	const { box } = await openAddDialog();

	// Act
	await enter(box, 'sum(Generator[carrier="gas"].p) <= 5');

	// Assert
	await waitFor(() =>
		expect(box).toHaveAccessibleDescription(
			'Active power (MW) of each Generator whose carrier is "gas", at each timestep. A variable.',
		),
	);
});

test("the reference at the cursor reads in words, its filters and steps included", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	const { box } = await openAddDialog();

	// Act
	await enter(
		box,
		'sum(Generator[carrier="gas"].p) <= sum(Generator[bus.carrier in (AC, DC)].p_nom)',
	);

	// Assert
	const reading = await screen.findByRole("region", { name: "At the cursor" });
	await waitFor(() =>
		expect(reading).toHaveTextContent(
			'Nominal power (MW) of each Generator whose bus\'s carrier is "AC" or "DC". A variable.',
		),
	);
	await userEvent.keyboard(
		"{Home}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}",
	);
	await waitFor(() =>
		expect(reading).toHaveTextContent(
			'Active power (MW) of each Generator whose carrier is "gas", at each timestep. A variable.',
		),
	);
});

test("an attribute read through a step reads as the referenced component's", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	const { box } = await openAddDialog();

	// Act
	await enter(box, 'Generator["gas"].bus.v_nom <= 5');

	// Assert
	const reading = await screen.findByRole("region", { name: "At the cursor" });
	await waitFor(() =>
		expect(reading).toHaveTextContent(
			'Nominal voltage (kV) of the bus (Bus) of Generator "gas". An input.',
		),
	);
});

test("a valid constraint previews the input at the cursor", async () => {
	// Arrange
	serveNetwork();
	const sent: unknown[] = [];
	server.use(
		getPreviewNetworkExpressionMockHandler(async ({ request }) => {
			sent.push(await request.json());
			return {
				version_id: "v-7",
				timesteps: [],
				matched: 1,
				components: [{ component_type: "Link", component: "hvdc" }],
				value: {
					dimensions: ["components"],
					rows: [
						{
							component_type: "Link",
							component: "hvdc",
							total: 0.95,
							values: null,
						},
					],
				},
				problem: null,
			};
		}),
	);
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, "sum(Link.p0) <= Link.efficiency");

	// Assert
	const table = await within(dialog).findByRole("table", { name: "Preview" });
	expect(sent.at(-1)).toEqual({
		mode: "constraint",
		reference: "Link.efficiency",
		limit: 5,
	});
	expect(within(dialog).getByText("Matches 1 component")).toBeInTheDocument();
	expect(
		within(table)
			.getAllByRole("row")
			.map((row) => row.textContent),
	).toEqual(["ComponentValue", "hvdc0.95"]);
});

test("a constraint offers no measure or built-in, which are results", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "capacity_f");

	// Assert
	expect(
		screen.queryByRole("listbox", { name: "Completions" }),
	).not.toBeInTheDocument();
});

test("Ctrl+Space opens the completions for the word at the cursor", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();
	await userEvent.type(box, "sum(Li{Escape}{ArrowLeft}");
	expect(
		screen.queryByRole("listbox", { name: "Completions" }),
	).not.toBeInTheDocument();

	// Act
	await userEvent.keyboard("{Control>}[Space]{/Control}");

	// Assert
	expect(optionTexts()).toEqual(["Line", "Link", "Load"]);
});

test("accepting a type from inside a word replaces the whole word, and not the attribute after it", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();
	await enter(box, "sum(Line.p0) <= 10");
	await userEvent.keyboard("{Home}{ArrowRight>6/}");

	// Act
	await userEvent.keyboard("{Control>}[Space]{/Control}");
	await userEvent.keyboard("{ArrowDown}{Enter}");

	// Assert
	expect(box).toHaveValue("sum(Link.p0) <= 10");
});

test("accepting a value from inside a quoted value replaces the whole value", async () => {
	// Arrange
	serveNetwork();
	server.use(
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]),
		),
		getListComponentsMockHandler(
			componentPage([component("Generator", "sun-1", { carrier: "solar" })]),
		),
	);
	const { box } = await openAddDialog();
	await enter(box, 'sum(Generator[carrier="so\\"lar"].p) <= 1');
	await userEvent.keyboard("{Home}{ArrowRight>25/}");

	// Act
	await userEvent.keyboard("{Control>}[Space]{/Control}");
	await waitFor(() => expect(optionTexts()).toEqual(["solar"]));
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(box).toHaveValue('sum(Generator[carrier="solar"].p) <= 1');
});

test("typing a name sends one check once typing settles, not one per keystroke", async () => {
	// Arrange
	serveNetwork();
	let checks = 0;
	server.use(
		http.post(`${CONSTRAINTS}\\:check`, async ({ request }) => {
			checks += 1;
			const { constraints } = (await request.json()) as NetworkConstraints;
			return HttpResponse.json({
				constraints: constraints.map(({ name }) => ({
					name,
					problems: [],
					quantities: [],
				})),
			});
		}),
	);
	const { dialog, box } = await openAddDialog();
	await enter(box, "sum(Link.p_nom) <= 10");
	await waitFor(() => expect(checks).toBe(1));

	// Act
	await userEvent.type(within(dialog).getByLabelText("Name"), "Gas cap");
	await new Promise((resolve) => setTimeout(resolve, CHECK_DELAY_MS + 300));

	// Assert
	expect(checks).toBe(2);
});

test("a completed value escapes its backslashes and quotes", async () => {
	// Arrange
	serveNetwork();
	server.use(
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]),
		),
		getListComponentsMockHandler(
			componentPage([
				component("Generator", "odd-1", {
					carrier: String.raw`say "hi" \ bye`,
				}),
			]),
		),
	);
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "sum(Generator[[carrier=");
	await waitFor(() =>
		expect(optionTexts()).toEqual([String.raw`say "hi" \ bye`]),
	);
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(box).toHaveValue(
		String.raw`sum(Generator[carrier="say \"hi\" \\ bye"])`,
	);
});

test("after a value holding an escaped quote, the next filter key is offered", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();

	// Act
	await enter(box, String.raw`sum(Link[carrier="a\"b", bu`);

	// Assert
	expect(optionTexts()).toEqual(["bus", "bus0", "bus1"]);
});

test("inside [bus1= and [bus= a link's bus1 and bus0 values are offered", async () => {
	// Arrange
	serveNetwork();
	server.use(
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([componentTypeSummary("Link", "links")]),
		),
		getListComponentsMockHandler(
			componentPage([
				component("Link", "charger", { bus0: "zone_1", bus1: "battery" }),
				component("Link", "discharger", { bus0: "battery", bus1: "zone_2" }),
			]),
		),
	);
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "sum(Link[[bus1=");

	// Assert
	await waitFor(() => expect(optionTexts()).toEqual(["battery", "zone_2"]));
	await userEvent.clear(box);
	await userEvent.type(box, "sum(Link[[bus=");
	await waitFor(() => expect(optionTexts()).toEqual(["battery", "zone_1"]));
});

function countChecks() {
	const sent: string[] = [];
	server.use(
		getCheckNetworkConstraintsMockHandler(async ({ request }) => {
			const { constraints } = (await request.json()) as NetworkConstraints;
			sent.push(...constraints.map(({ expression }) => expression));
			return {
				constraints: constraints.map(({ name }) => ({
					name,
					problems: [],
					quantities: [],
				})),
			};
		}),
	);
	return sent;
}

test("a syntax error is underlined at its position, with its message, and no check is sent", async () => {
	// Arrange
	serveNetwork();
	const sent = countChecks();
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, "sum(Link.p_nom) <= 5 5");

	// Assert
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		"Expected `+`, `-`, `*`, `/` or the end of the constraint, but found `5`.",
	);
	const underline = within(dialog).getByTestId("expression-underline");
	expect(underline).toHaveTextContent("5");
	expect(underline.previousSibling?.textContent).toBe("sum(Link.p_nom) <= 5 ");
	expect(box).toHaveAttribute("aria-invalid", "true");
	await new Promise((resolve) => setTimeout(resolve, CHECK_DELAY_MS + 300));
	expect(sent).toEqual([]);
});

test("an unclosed quote is refused at the quote, before the syntax error after it", async () => {
	// Arrange
	serveNetwork();
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, 'sum(Link[bus="a].p_nom) <= ');

	// Assert
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		'This value has no closing ".',
	);
	expect(within(dialog).getByTestId("expression-underline")).toHaveTextContent(
		'"a].p_nom) <=',
	);
});

test("once the syntax error is fixed, the expression is checked", async () => {
	// Arrange
	serveNetwork();
	const sent = countChecks();
	const { dialog, box } = await openAddDialog();
	await enter(box, "sum(Link.p_nom) <= 5 5");
	await within(dialog).findByTestId("expression-underline");

	// Act
	await userEvent.keyboard("{Backspace}{Backspace}");

	// Assert
	await waitFor(() => expect(sent).toEqual(["sum(Link.p_nom) <= 5"]));
	expect(
		within(dialog).queryByTestId("expression-underline"),
	).not.toBeInTheDocument();
});

test("an error at a quoted value underlines the whole value, escaped quotes and all", async () => {
	// Arrange
	serveNetwork();
	const expression = String.raw`sum(Generator[carrier="a\"b"].p) <= 5`;
	serveCheck(expression, {
		problems: [
			{ severity: "error", message: "Not a carrier.", position: 22, end: 28 },
		],
	});
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, expression);

	// Assert
	const underline = await within(dialog).findByTestId("expression-underline");
	expect(underline).toHaveTextContent(String.raw`"a\"b"`);
});

test("a refusal past a character outside the Basic Multilingual Plane is underlined where it is", async () => {
	// Arrange
	serveNetwork();
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, 'sum(Generator[carrier="🌞"].p) <= 5 5');

	// Assert
	const underline = await within(dialog).findByTestId("expression-underline");
	expect(underline.previousSibling?.textContent).toBe(
		'sum(Generator[carrier="🌞"].p) <= 5 ',
	);
});

test("a position the API names past a character outside the Basic Multilingual Plane is counted in code points", async () => {
	// Arrange
	serveNetwork();
	const expression = 'sum(Generator[carrier="🌞"].pp) <= 5';
	serveCheck(expression, {
		problems: [
			{
				severity: "error",
				message: "Not an attribute.",
				position: 27,
				end: 29,
			},
		],
	});
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, expression);

	// Assert
	const underline = await within(dialog).findByTestId("expression-underline");
	expect(underline).toHaveTextContent("pp");
	expect(underline.previousSibling?.textContent).toBe(
		'sum(Generator[carrier="🌞"].',
	);
});

test("a valid expression shows what each quantity matches", async () => {
	// Arrange
	serveNetwork();
	const expression = "sum(Link.p_nom) <= sum(Generator.p)";
	serveCheck(expression, {
		quantities: [
			{ quantity: "Link.p_nom", position: 0, variables: 2, constants: 1 },
			{ quantity: "Generator.p", position: 19, variables: 3, constants: 0 },
		],
	});
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, expression);

	// Assert
	const matches = await within(dialog).findByRole("list", { name: "Matches" });
	expect(
		within(matches)
			.getAllByRole("listitem")
			.map((item) => item.textContent),
	).toEqual(["Link.p_nom: 2 extendable, 1 fixed", "Generator.p: 3 components"]);
	expect(
		within(dialog).queryByTestId("expression-underline"),
	).not.toBeInTheDocument();
});

test("warnings show under the expression, and Save still writes it", async () => {
	// Arrange
	const written = serveNetwork();
	serveCheck(CAP.expression, {
		problems: [
			{
				severity: "warning",
				message: "No Generator has carrier `gas`.",
				position: 16,
				end: 27,
			},
		],
		quantities: [],
	});
	const { dialog, box } = await openAddDialog();
	await userEvent.type(within(dialog).getByLabelText("Name"), "Gas cap");
	await enter(box, CAP.expression);

	// Act
	const warnings = await within(dialog).findByRole("list", {
		name: "Warnings",
	});
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(warnings).toHaveTextContent("No Generator has carrier `gas`.");
	expect(
		await screen.findByText("Saved constraint Gas cap."),
	).toBeInTheDocument();
	expect(written).toEqual([
		{
			constraints: [{ ...CAP, description: "" }],
			title: "Add constraint Gas cap",
		},
	]);
});

test("a refused save underlines the position the API names", async () => {
	// Arrange
	serveNetwork();
	server.use(
		http.put(CONSTRAINTS, () =>
			problemResponse(422, "invalid-constraints", "A constraint is invalid.", {
				errors: [
					{
						location: "body.constraints.0.expression",
						message: "There is no quantity `Link.p_max`.",
						position: 9,
						end: 14,
					},
				],
			}),
		),
	);
	const { dialog, box } = await openAddDialog();
	await userEvent.type(within(dialog).getByLabelText("Name"), "Cap");
	await enter(box, "sum(Link.p_max) <= 5");

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		"There is no quantity `Link.p_max`.",
	);
	expect(within(dialog).getByTestId("expression-underline")).toHaveTextContent(
		"p_max",
	);
});

test("each listed constraint shows its check: a tick, or how many warnings it has", async () => {
	// Arrange
	serveNetwork([RATIO, CAP]);
	serveCheck(CAP.expression, {
		problems: [
			{
				severity: "warning",
				message: "No Generator has carrier `gas`.",
				position: 16,
				end: 27,
			},
			{
				severity: "warning",
				message: "No Generator matches all of these filters.",
				position: 0,
				end: 31,
			},
		],
	});

	// Act
	const section = await openPage();

	// Assert
	const [ratio, cap] = section.getAllByRole("listitem") as [
		HTMLElement,
		HTMLElement,
	];
	expect(await within(ratio).findByText("No problems")).toBeInTheDocument();
	expect(within(cap).getByText("2 warnings")).toBeInTheDocument();
});

test("a name typed in another case beside one in use still shows the live check", async () => {
	// Arrange
	serveNetwork([CAP]);
	const expression = "sum(Link.p_nom) <= 10";
	server.use(
		http.post(`${CONSTRAINTS}\\:check`, async ({ request }) => {
			const { constraints } = (await request.json()) as NetworkConstraints;
			const names = constraints.map(({ name }) => name.toLowerCase());
			if (new Set(names).size < names.length) {
				return problemResponse(
					422,
					"duplicate-constraint-name",
					"Two constraints share a name.",
				);
			}
			return HttpResponse.json({
				constraints: constraints.map((constraint) => ({
					name: constraint.name,
					problems: [],
					quantities:
						constraint.expression === expression
							? [
									{
										quantity: "Link.p_nom",
										position: 4,
										variables: 2,
										constants: 1,
									},
								]
							: [],
				})),
			});
		}),
	);
	const { dialog, box } = await openAddDialog();

	// Act
	await userEvent.type(within(dialog).getByLabelText("Name"), "gas cap");
	await enter(box, expression);

	// Assert
	const matches = await within(dialog).findByRole("list", { name: "Matches" });
	expect(matches).toHaveTextContent("Link.p_nom: 2 extendable, 1 fixed");
});

test("a listed constraint shows no check state while its new expression is checked", async () => {
	// Arrange
	const edited = "sum(Generator.p) <= 10";
	let current = network("Iberia 2035", "iberia-base", {
		version_id: "v-7",
		constraints: [CAP],
	});
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetNetworkMockHandler(() => current),
		http.put(CONSTRAINTS, async ({ request }) => {
			const body = (await request.json()) as NetworkConstraints;
			current = {
				...current,
				version_id: "v-8",
				constraints: body.constraints,
			};
			return HttpResponse.json(version(8, "Saved constraints"));
		}),
		getCheckNetworkConstraintsMockHandler(async ({ request }) => {
			const { constraints } = (await request.json()) as NetworkConstraints;
			if (constraints.some(({ expression }) => expression === edited)) {
				await held;
			}
			return {
				constraints: constraints.map(({ name, expression }) => ({
					name,
					problems:
						expression === CAP.expression
							? [
									{
										severity: "warning" as const,
										message: "No Generator has carrier `gas`.",
										position: 16,
										end: 27,
									},
								]
							: [],
					quantities: [],
				})),
			};
		}),
	);
	const section = await openPage();
	expect(await section.findByText("1 warning")).toBeInTheDocument();
	await userEvent.click(section.getByRole("button", { name: "Edit Gas cap" }));
	const dialog = await screen.findByRole("dialog", { name: "Edit constraint" });
	const box = within(dialog).getByLabelText("Expression");
	await userEvent.clear(box);
	await enter(box, edited);

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
	await screen.findByText("Saved constraint Gas cap.");
	const row = await section.findByRole("listitem");
	await within(row).findByText(expressionOf(edited));

	// Assert
	expect(within(row).queryByText("1 warning")).not.toBeInTheDocument();
	expect(within(row).queryByText("No problems")).not.toBeInTheDocument();
	release();
	expect(await within(row).findByText("No problems")).toBeInTheDocument();
});

test("the Constraints section is hidden for a framework that takes no constraints", async () => {
	// Arrange
	serveNetwork([CAP]);
	let asked = false;
	server.use(
		getGetFrameworkMockHandler(() => {
			asked = true;
			return framework("PyPSA", { supports_constraints: false });
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await screen.findByRole("heading", { name: "Time axis" });
	await waitFor(() => expect(asked).toBe(true));
	await new Promise((settled) => setTimeout(settled, 50));

	// Assert
	expect(
		screen.queryByRole("heading", { name: "Constraints" }),
	).not.toBeInTheDocument();
});

test("Escape closes the completions first, and only then the dialog", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();
	await userEvent.type(box, "sum(");
	expect(
		screen.getByRole("listbox", { name: "Completions" }),
	).toBeInTheDocument();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(
		screen.queryByRole("listbox", { name: "Completions" }),
	).not.toBeInTheDocument();
	await new Promise((settled) => setTimeout(settled, 300));
	expect(
		screen.getByRole("dialog", { name: "Add constraint" }),
	).toBeInTheDocument();
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Add constraint" }),
		).not.toBeInTheDocument(),
	);
});

test("the expression is coloured by class as it is typed", async () => {
	// Arrange
	serveNetwork();
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, 'sum(Generator[carrier="gas"].p) <= 4000');

	// Assert
	const overlay = box.parentElement?.querySelector("[aria-hidden]");
	expect(colouredText(overlay as Element)).toEqual([
		["function", "sum"],
		["type", "Generator"],
		["attribute", "carrier"],
		["value", '"gas"'],
		["attribute", "p"],
		["value", "4000"],
	]);
	expect(overlay).toHaveTextContent('sum(Generator[carrier="gas"].p) <= 4000');
	expect(dialog).toContainElement(box);
});

const TWO_PROBLEMS = "sum(Link.p_max) <= sum(Generator.pp)";

test("two problems are underlined, each over its own range", async () => {
	// Arrange
	serveNetwork();
	serveCheck(TWO_PROBLEMS, {
		problems: [
			{
				severity: "error",
				message: "There is no quantity `Link.p_max`.",
				position: 9,
				end: 14,
			},
			{
				severity: "error",
				message: "There is no quantity `Generator.pp`.",
				position: 33,
				end: 35,
			},
		],
	});
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, TWO_PROBLEMS);

	// Assert
	await waitFor(() =>
		expect(within(dialog).getAllByTestId("expression-underline")).toHaveLength(
			2,
		),
	);
	expect(
		within(dialog)
			.getAllByTestId("expression-underline")
			.map((mark) => mark.textContent),
	).toEqual(["p_max", "pp"]);
});

test("a problem in a condition underlines the whole condition", async () => {
	// Arrange
	serveNetwork();
	const expression = "count(Generator.p_nom > 1) >= 1";
	serveCheck(expression, {
		problems: [
			{
				severity: "error",
				message: "A condition needs a number on each side.",
				position: 6,
				end: 25,
			},
		],
	});
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, expression);

	// Assert
	expect(
		(await within(dialog).findByTestId("expression-underline")).textContent,
	).toBe("Generator.p_nom > 1");
});

test("a problem with a position and no end is underlined over the token at the position", async () => {
	// Arrange
	serveNetwork();
	serveCheck(TWO_PROBLEMS, {
		problems: [
			{
				severity: "error",
				message: "There is no quantity `Link.p_max`.",
				position: 9,
				end: null,
			},
		],
	});
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, TWO_PROBLEMS);

	// Assert
	expect(
		(await within(dialog).findByTestId("expression-underline")).textContent,
	).toBe("p_max");
});

test("a refused save with a position and no end is underlined over the token at the position", async () => {
	// Arrange
	serveNetwork();
	server.use(
		http.put(CONSTRAINTS, () =>
			problemResponse(422, "invalid-constraints", "A constraint is invalid.", {
				errors: [
					{
						location: "body.constraints.0.expression",
						message: "There is no quantity `Link.p_max`.",
						position: 9,
					},
				],
			}),
		),
	);
	const { dialog, box } = await openAddDialog();
	await userEvent.type(within(dialog).getByLabelText("Name"), "Cap");
	await enter(box, "sum(Link.p_max) <= 5");

	// Act
	await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

	// Assert
	expect(
		(await within(dialog).findByTestId("expression-underline")).textContent,
	).toBe("p_max");
});

test("a warning is underlined apart from an error", async () => {
	// Arrange
	serveNetwork();
	serveCheck(TWO_PROBLEMS, {
		problems: [
			{
				severity: "error",
				message: "There is no quantity `Link.p_max`.",
				position: 9,
				end: 14,
			},
			{
				severity: "warning",
				message: "No Generator has carrier `gas`.",
				position: 33,
				end: 35,
			},
		],
	});
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, TWO_PROBLEMS);

	// Assert
	await waitFor(() =>
		expect(within(dialog).getAllByTestId("expression-underline")).toHaveLength(
			2,
		),
	);
	expect(
		within(dialog)
			.getAllByTestId("expression-underline")
			.map((mark) => [mark.textContent, mark.getAttribute("data-severity")]),
	).toEqual([
		["p_max", "error"],
		["pp", "warning"],
	]);
});

test("the message of the problem at the caret shows in a live region, and follows the caret", async () => {
	// Arrange
	serveNetwork();
	serveCheck(TWO_PROBLEMS, {
		problems: [
			{
				severity: "error",
				message: "There is no quantity `Link.p_max`.",
				position: 9,
				end: 14,
			},
			{
				severity: "warning",
				message: "No Generator has carrier `gas`.",
				position: 33,
				end: 35,
			},
		],
	});
	const { dialog, box } = await openAddDialog();
	await enter(box, TWO_PROBLEMS);
	await waitFor(() =>
		expect(within(dialog).getAllByTestId("expression-underline")).toHaveLength(
			2,
		),
	);
	const panel = () =>
		within(dialog).getByRole("region", { name: "At the cursor" });

	// Act
	await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");

	// Assert
	expect(
		within(panel()).getByText("No Generator has carrier `gas`."),
	).toBeInTheDocument();
	expect(panel().closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
	await userEvent.keyboard("{Home}");
	await userEvent.keyboard("{ArrowRight>10/}");
	expect(
		within(panel()).getByText("There is no quantity `Link.p_max`."),
	).toBeInTheDocument();
	expect(
		within(panel()).queryByText("No Generator has carrier `gas`."),
	).not.toBeInTheDocument();
});

test("a problem that ends where the text ends is underlined as a blank", async () => {
	// Arrange
	serveNetwork();
	const expression = "sum(Link.p_nom) <=";
	serveCheck(expression, {
		problems: [
			{
				severity: "error",
				message: "Expected a value.",
				position: 18,
				end: 18,
			},
		],
	});
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, expression);

	// Assert
	const underline = await within(dialog).findByTestId("expression-underline");
	expect(underline.textContent).toBe(" ");
	expect(underline.previousSibling?.textContent).toBe(expression);
});

test("the caret inside sum( shows its signature and description", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, "sum(");

	// Assert
	const reading = within(dialog).getByRole("region", { name: "At the cursor" });
	expect(reading).toHaveTextContent("sum(value)");
	expect(reading).toHaveTextContent(
		"The total of the values, over components and time or over one of them.",
	);
	expect(reading.querySelector("[aria-current=true]")?.textContent).toBe(
		"value",
	);
});

test("a constraint offers the functions it may use where a name starts, and no others", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	const { box } = await openAddDialog();

	// Act
	await userEvent.click(box);
	await userEvent.keyboard("{Control>}[Space]{/Control}");

	// Assert
	const functions = within(screen.getByRole("listbox", { name: "Completions" }))
		.getAllByRole("option")
		.filter((option) => option.textContent?.endsWith("function"))
		.map((option) => option.firstChild?.textContent);
	expect(functions).toEqual(["sum", "mean", "min", "max", "abs"]);
	expect(optionTexts()).not.toContain("where");
	expect(optionTexts()).not.toContain("optimal_capacity");
	await userEvent.keyboard("{Escape}");
	await userEvent.type(box, "sum(m");
	expect(optionTexts()).toContain("max");
});

test("Alt+Space opens the completions, and the field's tooltip names both shortcuts", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	const { box } = await openAddDialog();
	await enter(box, "sum(Li");
	await userEvent.keyboard("{Escape}");
	expect(
		screen.queryByRole("listbox", { name: "Completions" }),
	).not.toBeInTheDocument();

	// Act
	await userEvent.keyboard("{Alt>}[Space]{/Alt}");

	// Assert
	expect(optionTexts()).toEqual(["Line", "Link"]);
	expect(box).toHaveValue("sum(Li");
	expect(box).toHaveAttribute("title", "Completions: Ctrl+Space or Alt+Space");
});

function matchedBrackets(box: HTMLElement) {
	return [
		...(box.parentElement?.querySelectorAll("[data-bracket-match]") ?? []),
	].map((mark) => mark.textContent);
}

test("the caret beside a bracket marks it and its pair, and moving away unmarks them", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();
	await enter(box, "sum(Link.p_nom) <= 10");
	expect(matchedBrackets(box)).toEqual([]);

	// Act
	await userEvent.keyboard("{ArrowLeft>6/}");

	// Assert
	expect(matchedBrackets(box)).toEqual(["(", ")"]);
	await userEvent.keyboard("{Home}{ArrowRight>3/}");
	expect(matchedBrackets(box)).toEqual(["(", ")"]);
	await userEvent.keyboard("{ArrowRight>2/}");
	expect(matchedBrackets(box)).toEqual([]);
});

test("a bracket inside a quoted value is not paired", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();
	await enter(box, 'sum(Generator[name="a)"].p)');

	// Act
	await userEvent.keyboard("{ArrowLeft>5/}");

	// Assert
	expect(matchedBrackets(box)).toEqual([]);
});

test("an unmatched bracket is not marked", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();

	// Act
	await enter(box, "sum(Link.p_nom");
	await userEvent.keyboard("{Home}{ArrowRight>3/}");

	// Assert
	expect(matchedBrackets(box)).toEqual([]);
	await userEvent.keyboard("{End}]");
	expect(matchedBrackets(box)).toEqual([]);
});

test("typing ( gives () with the caret inside, and [ and a quote pair the same way", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "sum(");

	// Assert
	expect(box).toHaveValue("sum()");
	expect((box as HTMLTextAreaElement).selectionStart).toBe(4);
	await userEvent.keyboard("Generator[[");
	expect(box).toHaveValue("sum(Generator[])");
	await userEvent.keyboard('carrier="');
	expect(box).toHaveValue('sum(Generator[carrier=""])');
	expect((box as HTMLTextAreaElement).selectionStart).toBe(23);
});

test("typing a closing bracket or quote steps over the one auto-inserted", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, 'sum(Generator[[carrier="gas"])');

	// Assert
	expect(box).toHaveValue('sum(Generator[carrier="gas"])');
	expect((box as HTMLTextAreaElement).selectionStart).toBe(29);
});

test("a quote typed after a word, or a bracket before one, is left alone, and a replaced selection is not paired", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();
	await enter(box, "abc");

	// Act
	await userEvent.type(box, '"');

	// Assert
	expect(box).toHaveValue('abc"');
	await userEvent.keyboard("{Control>}a{/Control}(");
	expect(box).toHaveValue("(");
	await userEvent.keyboard("{Backspace}Link{Home}(");
	expect(box).toHaveValue("(Link");
});

test("accepting a completion inside an auto-closed pair writes the word, leaves the pair and puts the caret after the word", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();
	await userEvent.type(box, "sum(Li");
	expect(box).toHaveValue("sum(Li)");

	// Act
	await userEvent.keyboard("{ArrowDown}{Enter}");

	// Assert
	expect(box).toHaveValue("sum(Link)");
	expect((box as HTMLTextAreaElement).selectionStart).toBe(8);
	await userEvent.keyboard(".p");
	expect(box).toHaveValue("sum(Link.p)");
});

test("where the browser has execCommand, a completion and an auto-closed bracket are written through insertText", async () => {
	// Arrange
	serveNetwork();
	const written: unknown[][] = [];
	Object.assign(document, {
		execCommand: (...args: unknown[]) => {
			written.push(args);
			return false;
		},
	});
	try {
		const { box } = await openAddDialog();

		// Act
		await userEvent.type(box, "sum(Li");
		await userEvent.keyboard("{ArrowDown}{Enter}");

		// Assert
		expect(written).toEqual([
			["insertText", false, "()"],
			["insertText", false, "nk"],
		]);
		expect(box).toHaveValue("sum(Link)");
	} finally {
		Reflect.deleteProperty(document, "execCommand");
	}
});

test("accepting a function writes its brackets with the caret between them, and a typed ) steps over the closing one", async () => {
	// Arrange
	serveNetwork();
	const { dialog, box } = await openAddDialog();
	await userEvent.type(box, "su");

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(box).toHaveValue("sum()");
	expect((box as HTMLTextAreaElement).selectionStart).toBe(4);
	expect(
		within(dialog).getByRole("region", { name: "At the cursor" }),
	).toHaveTextContent("sum(value)");
	await userEvent.keyboard(")");
	expect(box).toHaveValue("sum()");
	expect((box as HTMLTextAreaElement).selectionStart).toBe(5);
});

test("accepting a function before a bracket already there adds no second pair and puts the caret inside it", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();
	await enter(box, "su(Link.p_nom)");
	await userEvent.keyboard("{ArrowLeft>12/}");

	// Act
	await userEvent.keyboard("{Control>}[Space]{/Control}{Enter}");

	// Assert
	expect(box).toHaveValue("sum(Link.p_nom)");
	expect((box as HTMLTextAreaElement).selectionStart).toBe(4);
});

test("accepting a function is one insertText, so one Undo takes back the name and its brackets", async () => {
	// Arrange
	serveNetwork();
	const written: unknown[][] = [];
	Object.assign(document, {
		execCommand: (...args: unknown[]) => {
			written.push(args);
			return false;
		},
	});
	try {
		const { box } = await openAddDialog();
		await userEvent.type(box, "su");
		written.length = 0;

		// Act
		await userEvent.keyboard("{Enter}");

		// Assert
		expect(written).toEqual([["insertText", false, "m()"]]);
	} finally {
		Reflect.deleteProperty(document, "execCommand");
	}
});

test("accepting a function while insertText fires input at once leaves the cursor inside its brackets", async () => {
	// Arrange
	serveNetwork();
	const setValue = Object.getOwnPropertyDescriptor(
		HTMLTextAreaElement.prototype,
		"value",
	)?.set;
	const { dialog, box } = await openAddDialog();
	await userEvent.type(box, "max(su");
	Object.assign(document, {
		execCommand: (_command: string, _ui: boolean, text: string) => {
			const area = document.activeElement as HTMLTextAreaElement;
			const { selectionStart, selectionEnd, value } = area;
			setValue?.call(
				area,
				value.slice(0, selectionStart) + text + value.slice(selectionEnd),
			);
			area.setSelectionRange(
				selectionStart + text.length,
				selectionStart + text.length,
			);
			area.dispatchEvent(new Event("input", { bubbles: true }));
			return true;
		},
	});
	try {
		// Act
		await userEvent.keyboard("{Enter}");

		// Assert
		expect(box).toHaveValue("max(sum())");
		expect((box as HTMLTextAreaElement).selectionStart).toBe(8);
		expect(
			within(dialog).getByRole("region", { name: "At the cursor" }),
		).toHaveTextContent("sum(value)");
	} finally {
		Reflect.deleteProperty(document, "execCommand");
	}
});

// Holds every check until the test answers it, with the same problems for each
// constraint sent.
function holdChecks() {
	const held: {
		expressions: string[];
		answer: (problems: ConstraintCheckProblem[]) => void;
	}[] = [];
	server.use(
		getCheckNetworkConstraintsMockHandler(async ({ request }) => {
			const { constraints } = (await request.json()) as NetworkConstraints;
			const problems = await new Promise<ConstraintCheckProblem[]>((answer) =>
				held.push({
					expressions: constraints.map(({ expression }) => expression),
					answer,
				}),
			);
			return {
				constraints: constraints.map(({ name }) => ({
					name,
					problems,
					quantities: [],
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

const PRODUCT =
	"Two variables can't be multiplied: a constraint must be linear, so a variable can only be multiplied by an input or a number.";

test("a product of two variables is refused at its operator while the check is held", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	const held = holdChecks();
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, "Generator.p * Generator.p_nom <= 5");

	// Assert
	await waitFor(() =>
		expect(box).toHaveAccessibleDescription(expect.stringContaining(PRODUCT)),
	);
	expect(within(dialog).getByTestId("expression-underline")).toHaveTextContent(
		"*",
	);
	await waitFor(() => expect(held).toHaveLength(1));
	held[0]?.answer([]);
});

test("once the check answers the text typed, its problems replace the browser's", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	const held = holdChecks();
	const { dialog, box } = await openAddDialog();
	await enter(box, "Generator.p * Generator.p_nom <= 5");
	await within(dialog).findByTestId("expression-underline");
	await waitFor(() => expect(held).toHaveLength(1));

	// Act
	held[0]?.answer([
		{ severity: "error", message: "The server says no.", position: 0, end: 9 },
	]);

	// Assert
	await waitFor(() =>
		expect(
			within(dialog).getByTestId("expression-underline"),
		).toHaveTextContent("Generator"),
	);
	expect(box).toHaveAccessibleDescription(
		expect.stringContaining("The server says no."),
	);
	expect(box).not.toHaveAccessibleDescription(expect.stringContaining(PRODUCT));
});

test("a check that finds nothing clears the browser's refusal", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	const held = holdChecks();
	const { dialog, box } = await openAddDialog();
	await enter(box, "Generator.p * Generator.p_nom <= 5");
	await within(dialog).findByTestId("expression-underline");
	await waitFor(() => expect(held).toHaveLength(1));

	// Act
	held[0]?.answer([]);

	// Assert
	await waitFor(() =>
		expect(
			within(dialog).queryByTestId("expression-underline"),
		).not.toBeInTheDocument(),
	);
	expect(box).not.toHaveAttribute("aria-invalid", "true");
});

test("a type or an attribute the vocabulary does not hold is coloured as an error as it is typed", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	holdChecks();
	const { box } = await openAddDialog();

	// Act
	await enter(
		box,
		"sum(Generatr.p) + sum(Generator.pp) + sum(Link.p_nom) <= 5",
	);

	// Assert
	await waitFor(() => expect(unknownNames(box)).toEqual(["Generatr", "pp"]));
});

test("an input the type holds that the vocabulary does not, as it does not vary over time, is not coloured as an error", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	const held = holdChecks();
	const { box } = await openAddDialog();

	// Act
	await enter(box, "Generator.capital_cost <= 5");
	await waitFor(() => expect(held).toHaveLength(1));
	held[0]?.answer([]);

	// Assert
	await waitFor(() => expect(unknownNames(box)).toEqual([]));
	expect(box).not.toHaveAttribute("aria-invalid");
});

test("typing fast sends one check and reads each named type's fields once", async () => {
	// Arrange
	serveNetwork();
	serveTypes();
	const sent = countChecks();
	const read: string[] = [];
	server.events.on("request:start", ({ request }) => {
		const path = new URL(request.url).pathname;
		if (path.includes("/component-types/")) {
			read.push(path.split("/").at(-1) ?? "");
		}
	});
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "sum(Generator.p) + sum(Link.p_nom) <= 4000", {
		delay: 10,
	});
	await new Promise((resolve) => setTimeout(resolve, CHECK_DELAY_MS + 300));

	// Assert
	server.events.removeAllListeners("request:start");
	expect(sent).toEqual(["sum(Generator.p) + sum(Link.p_nom) <= 4000"]);
	expect([...read].sort()).toEqual(["generators", "links"]);
});

test.each(["Meta", "Control"])(
	"%s+Enter in the expression submits the form instead of picking the offered completion",
	async (modifier) => {
		// Arrange
		const written = serveNetwork();
		const { dialog, box } = await openAddDialog();
		await userEvent.type(within(dialog).getByLabelText("Name"), "Gas cap");
		await userEvent.type(box, "sum(Li");
		expect(optionTexts()).toEqual(["Line", "Link"]);

		// Act
		await userEvent.keyboard(`{${modifier}>}{Enter}{/${modifier}}`);

		// Assert
		await waitFor(() => expect(written).toHaveLength(1));
		expect(written).toEqual([
			{
				constraints: [
					{ name: "Gas cap", expression: "sum(Li)", description: "" },
				],
				title: "Add constraint Gas cap",
			},
		]);
	},
);
