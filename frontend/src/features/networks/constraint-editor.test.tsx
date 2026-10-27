import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { getListComponentsMockHandler } from "#/sdk/generated/components/components.msw";
import type { CheckedConstraint } from "#/sdk/generated/model/checkedConstraint";
import type { Constraint } from "#/sdk/generated/model/constraint";
import type { NetworkConstraints } from "#/sdk/generated/model/networkConstraints";
import {
	getCheckNetworkConstraintsMockHandler,
	getGetNetworkMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "#/sdk/generated/registry/registry.msw";
import {
	component,
	componentPage,
	componentTypeSummary,
	componentTypeSummaryPage,
	framework,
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
import { CHECK_DELAY_MS } from "./constraint-check";

const CONSTRAINTS = "*/projects/:project/networks/:name/constraints";

const CAP: Constraint = {
	name: "Gas cap",
	expression: 'sum(Generator.p[carrier="gas"]) <= 4000',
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

function optionTexts() {
	return within(screen.getByRole("listbox", { name: "Completions" }))
		.getAllByRole("option")
		.map((option) => option.firstChild?.textContent);
}

test("typing sum(Li offers the Link quantities, and the arrow keys and Enter write one in", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();

	// Act
	await userEvent.type(box, "sum(Li");

	// Assert
	expect(optionTexts()).toEqual([
		"Line.s_nom",
		"Link.p_nom",
		"Link.p0",
		"Link.p1",
	]);
	await userEvent.keyboard("{ArrowDown}{Enter}");
	expect(box).toHaveValue("sum(Link.p_nom");
	expect(
		screen.queryByRole("listbox", { name: "Completions" }),
	).not.toBeInTheDocument();
});

test("inside [carrier= the carriers the quantity's components hold are offered", async () => {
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
	await userEvent.type(box, "sum(Generator.p[[carrier=");

	// Assert
	await waitFor(() => expect(optionTexts()).toEqual(["solar", "wind"]));
	await userEvent.keyboard("{ArrowDown}{Tab}");
	expect(box).toHaveValue('sum(Generator.p[carrier="wind"');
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
	expect(optionTexts()).toEqual([
		"Line.s_nom",
		"Link.p_nom",
		"Link.p0",
		"Link.p1",
		"Load.p_set",
	]);
});

test("accepting a quantity from inside a word replaces the whole word", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();
	await enter(box, "sum(Link.p_nom) <= 10");
	await userEvent.keyboard("{Home}{ArrowRight>6/}");

	// Act
	await userEvent.keyboard("{Control>}[Space]{/Control}");
	await userEvent.keyboard("{ArrowDown}{Enter}");

	// Assert
	expect(box).toHaveValue("sum(Link.p_nom) <= 10");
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
	await enter(box, 'sum(Generator.p[carrier="so\\"lar"]) <= 1');
	await userEvent.keyboard("{Home}{ArrowRight>27/}");

	// Act
	await userEvent.keyboard("{Control>}[Space]{/Control}");
	await waitFor(() => expect(optionTexts()).toEqual(["solar"]));
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(box).toHaveValue('sum(Generator.p[carrier="solar"]) <= 1');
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
	await userEvent.type(box, "sum(Generator.p[[carrier=");
	await waitFor(() =>
		expect(optionTexts()).toEqual([String.raw`say "hi" \ bye`]),
	);
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(box).toHaveValue(
		String.raw`sum(Generator.p[carrier="say \"hi\" \\ bye"`,
	);
});

test("after a value holding an escaped quote, the next filter key is offered", async () => {
	// Arrange
	serveNetwork();
	const { box } = await openAddDialog();

	// Act
	await enter(box, String.raw`sum(Link.p_nom[carrier="a\"b", bu`);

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
	await userEvent.type(box, "sum(Link.p_nom[[bus1=");

	// Assert
	await waitFor(() => expect(optionTexts()).toEqual(["battery", "zone_2"]));
	await userEvent.clear(box);
	await userEvent.type(box, "sum(Link.p_nom[[bus=");
	await waitFor(() => expect(optionTexts()).toEqual(["battery", "zone_1"]));
});

test("a syntax error is underlined at its position, with its message", async () => {
	// Arrange
	serveNetwork();
	const expression = "sum(Link.p_nom) <= 5 5";
	serveCheck(expression, {
		problems: [
			{
				severity: "error",
				message: "Expected the end, found `5`.",
				position: 21,
			},
		],
	});
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, expression);

	// Assert
	expect(
		await within(dialog).findByText("Expected the end, found `5`."),
	).toBeInTheDocument();
	const underline = within(dialog).getByTestId("expression-underline");
	expect(underline).toHaveTextContent("5");
	expect(underline.previousSibling?.textContent).toBe("sum(Link.p_nom) <= 5 ");
	expect(box).toHaveAttribute("aria-invalid", "true");
});

test("an error at a quoted value underlines the whole value, escaped quotes and all", async () => {
	// Arrange
	serveNetwork();
	const expression = String.raw`sum(Generator.p[carrier="a\"b"]) <= 5`;
	serveCheck(expression, {
		problems: [{ severity: "error", message: "Not a carrier.", position: 24 }],
	});
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, expression);

	// Assert
	const underline = await within(dialog).findByTestId("expression-underline");
	expect(underline).toHaveTextContent(String.raw`"a\"b"`);
});

test("a position past a character outside the Basic Multilingual Plane is counted in code points", async () => {
	// Arrange
	serveNetwork();
	const expression = 'sum(Generator.p[carrier="🌞"]) <= 5 5';
	serveCheck(expression, {
		problems: [
			{
				severity: "error",
				message: "Expected the end, found `5`.",
				position: 35,
			},
		],
	});
	const { dialog, box } = await openAddDialog();

	// Act
	await enter(box, expression);

	// Assert
	const underline = await within(dialog).findByTestId("expression-underline");
	expect(underline.previousSibling?.textContent).toBe(
		'sum(Generator.p[carrier="🌞"]) <= 5 ',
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
	expect(written).toEqual([{ constraints: [{ ...CAP, description: "" }] }]);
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
						position: 4,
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
		await within(dialog).findByText("There is no quantity `Link.p_max`."),
	).toBeInTheDocument();
	expect(within(dialog).getByTestId("expression-underline")).toHaveTextContent(
		"Link.p_max",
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
			},
			{
				severity: "warning",
				message: "No Generator matches all of these filters.",
				position: 0,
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
	await within(row).findByText(edited);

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
