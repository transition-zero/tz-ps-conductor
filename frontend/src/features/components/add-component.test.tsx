import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { describe, expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import {
	storeDraft,
	storeDraftFromAnotherTab,
	storedDraft,
} from "#/test/draft";
import { tree } from "#/test/explorer";
import {
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	fieldReference,
	network,
	networkPage,
	portFamily,
	project,
	projectPage,
	version,
} from "#/test/fixtures";
import { renderComponentGrid } from "#/test/networks";
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

const DESCRIPTIONS: Record<string, ComponentTypeDescription> = {
	generators: componentTypeDescription("Generator", "generators", {
		fields: [
			field("bus", {
				display_name: "Bus",
				value_type: "string",
				required: true,
				references: fieldReference("Bus"),
			}),
			field("carrier", {
				display_name: "Carrier",
				value_type: "string",
				default: "",
				references: fieldReference("Carrier", { strength: "advisory" }),
			}),
			field("p_nom", {
				display_name: "P Nom",
				description:
					"Nominal power in MW~elec~. Ignored if `p_nom_extendable=True`.",
				unit: "MW",
				default: 0,
			}),
			field("marginal_cost", {
				display_name: "Marginal Cost",
				unit: "currency/MWh",
				default: 0,
			}),
			field("efficiency", { display_name: "Efficiency", default: 1 }),
			field("overnight_cost", {
				display_name: "Overnight Cost",
				unit: "currency/MW",
				default: "NaN",
			}),
			field("p_max_pu", {
				display_name: "P Max Pu",
				default: 1,
				series_support: "required",
			}),
			field("p", { display_name: "P", is_output: true }),
		],
	}),
	buses: componentTypeDescription("Bus", "buses", {
		fields: [field("v_nom", { display_name: "V Nom", unit: "kV", default: 1 })],
		referenced_by: [
			{
				component_type: "Generator",
				field: "bus",
				pattern: null,
			},
		],
	}),
	carriers: componentTypeDescription("Carrier", "carriers"),
	global_constraints: componentTypeDescription(
		"GlobalConstraint",
		"global_constraints",
		{
			fields: [
				field("type", {
					display_name: "Type",
					value_type: "string",
					default: "primary_energy",
					default_rank: 1,
				}),
				field("sense", {
					display_name: "Sense",
					value_type: "string",
					default: "==",
					default_rank: 2,
				}),
				field("constant", { display_name: "Constant", default: 0 }),
			],
		},
	),
};

const SAVED: Record<string, ComponentBody[]> = {
	generators: [
		component("Generator", "ES1-solar", {
			bus: "ES1",
			carrier: "solar",
			p_nom: 4200,
		}),
		component("Generator", "New generator 1", { bus: "ES1" }),
	],
	buses: [component("Bus", "ES1"), component("Bus", "ES2")],
	carriers: [component("Carrier", "solar")],
};

const IBERIA = network("Iberia 2035", "iberia-base", {
	version_id: "v-8",
	component_counts: { generators: 2, buses: 2, carriers: 1 },
});

function arrange(saved: Record<string, ComponentBody[]> = SAVED) {
	const sent: unknown[] = [];
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Iberia 2035")]),
		),
		getGetNetworkMockHandler(IBERIA),
		getListNetworksMockHandler(networkPage([IBERIA])),
		getListNetworkVersionsMockHandler({
			items: [version(9, "Edit", { version_id: "v-9" })],
		}),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Carrier", "carriers"),
				componentTypeSummary("Generator", "generators"),
			]),
		),
		http.get("*/frameworks/:framework/component-types/:type", ({ params }) =>
			HttpResponse.json(DESCRIPTIONS[String(params.type)]),
		),
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			({ params }) =>
				HttpResponse.json(componentPage(saved[String(params.type)] ?? [])),
		),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-8", series: {} }),
		http.post(
			"*/projects/:project/networks/:name/components\\:batch",
			async ({ request }) => {
				sent.push(await request.json());
				return HttpResponse.json({
					version_id: "v-9",
					components: [],
					warnings: [],
					removed: [],
				});
			},
		),
	);
	return sent;
}

// Answers `generators` with `description` and every other type as `arrange` does.
function describeGenerators(description: ComponentTypeDescription) {
	return getGetFrameworkComponentTypeMockHandler(({ params }) =>
		params.type === "generators"
			? description
			: (DESCRIPTIONS[String(params.type)] as ComponentTypeDescription),
	);
}

async function openSheet(label = "Add generator") {
	await userEvent.click(await screen.findByRole("button", { name: label }));
	return within(await screen.findByRole("dialog", { name: label }));
}

async function pick(
	sheet: ReturnType<typeof within>,
	label: string,
	option: string,
	search?: string,
) {
	await userEvent.click(sheet.getByRole("combobox", { name: label }));
	if (search !== undefined) {
		await userEvent.type(
			await screen.findByRole("combobox", { name: `Find a name for ${label}` }),
			search,
		);
	}
	await userEvent.click(await screen.findByRole("option", { name: option }));
}

async function typeInto(
	sheet: ReturnType<typeof within>,
	label: string,
	text: string,
) {
	const input = sheet.getByRole("textbox", { name: label });
	await userEvent.clear(input);
	await userEvent.type(input, text);
}

test("Add puts a create in the draft, shown first in the grid, which the tree counts too", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();

	// Act
	await typeInto(sheet, "Name", "ES1-battery-gen");
	await pick(sheet, "Bus", "ES2");
	await typeInto(sheet, "P Nom", "500");
	await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	const created = await screen.findByTestId(
		gridTestId.rowNode("ES1-battery-gen"),
	);
	expect(created.getAttribute("row-index")).toBe("0");
	expect(created).toHaveClass("[&_.ag-cell]:bg-success/10");
	expect(storedDraft().entries).toEqual([
		{
			op: "create",
			type: "generators",
			name: "ES1-battery-gen",
			body: { bus: "ES2", p_nom: 500 },
		},
	]);
	const types = tree().getByRole("list", { name: "iberia-base types" });
	const generators = within(types).getByRole("link", { name: /^Generator/ });
	expect(generators).toHaveAccessibleName(/3\s*components/);
	expect(generators).toHaveTextContent("unsaved changes");
	expect(
		within(screen.getByRole("main")).getByText(/^3 components/),
	).toBeInTheDocument();
});

test("a field's unit is written out in full beside its input, never cut short", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();

	// Act
	const sheet = await openSheet();

	// Assert
	const unit = sheet.getByText("MW", { exact: true });
	expect(unit.className).not.toMatch(/truncate|max-w-/);
	expect(unit).not.toHaveAttribute("title");
});

test("a type with no saved components stays in the tree while the draft creates one", async () => {
	// Arrange
	arrange();
	server.use(
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Carrier", "carriers"),
				componentTypeSummary("Generator", "generators"),
				componentTypeSummary("Load", "loads"),
				componentTypeSummary("Store", "stores"),
			]),
		),
	);
	storeDraft([{ op: "create", type: "loads", name: "ES1-load", body: {} }]);

	// Act
	await renderComponentGrid();

	// Assert
	const types = tree().getByRole("list", { name: "iberia-base types" });
	const loads = await within(types).findByRole("link", { name: /^Load/ });
	expect(loads).toHaveAccessibleName(/1\s*component/);
	expect(loads).toHaveTextContent("unsaved changes");
	expect(within(types).queryByRole("link", { name: /^Store/ })).toBeNull();
	expect(within(types).getByText("+ 1 empty type")).toBeVisible();
});

test("the sheet offers the required and common fields first, then all, never outputs, and a series-only field without an input", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();

	// Act
	const before = sheet.queryByRole("textbox", { name: "Efficiency" });
	await userEvent.click(
		sheet.getByRole("button", { name: "Show all 7 fields" }),
	);

	// Assert
	expect(before).toBeNull();
	expect(sheet.getByRole("combobox", { name: "Bus" })).toBeInTheDocument();
	expect(sheet.getByRole("combobox", { name: "Carrier" })).toBeInTheDocument();
	expect(sheet.getByRole("textbox", { name: "P Nom" })).toHaveAttribute(
		"placeholder",
		"default 0",
	);
	expect(
		sheet.getByRole("textbox", { name: "Efficiency" }),
	).toBeInTheDocument();
	expect(sheet.queryByRole("textbox", { name: "P Max Pu" })).toBeNull();
	expect(
		sheet.getByRole("button", { name: "Add series for P Max Pu" }),
	).toBeInTheDocument();
	expect(sheet.queryByRole("textbox", { name: "P" })).toBeNull();
});

test("a field's description opens from the button beside its name, and a field without one has no button", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();
	const about = sheet.getByRole("button", { name: "About P Nom" });

	// Act
	await userEvent.click(about);

	// Assert
	const popover = await screen.findByRole("dialog", { name: "P Nom" });
	expect(about).toHaveAttribute("aria-expanded", "true");
	expect(popover).toHaveAccessibleDescription(
		"Nominal power in MWelec. Ignored if p_nom_extendable=True.",
	);
	expect(within(popover).getByText("p_nom_extendable=True").tagName).toBe(
		"CODE",
	);
	expect(within(popover).getByText("elec").tagName).toBe("SUB");
	expect(sheet.queryByRole("button", { name: "About Bus" })).toBeNull();
});

test("a column's description opens from the button in its header", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const header = await screen.findByTestId(gridTestId.headerCell("p_nom"));

	// Act
	await userEvent.click(
		await within(header).findByRole("button", { name: "About P Nom" }),
	);

	// Assert
	const popover = await screen.findByRole("dialog", { name: "P Nom" });
	expect(popover).toHaveTextContent("p_nom");
	expect(popover).toHaveAccessibleDescription(
		"Nominal power in MWelec. Ignored if p_nom_extendable=True.",
	);
	expect(
		within(await screen.findByTestId(gridTestId.headerCell("bus"))).queryByRole(
			"button",
			{ name: /^About / },
		),
	).toBeNull();
});

test("the grid asks for the type's field descriptions, and shows them", async () => {
	// Arrange
	arrange();
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ request, params }) => {
			const body = DESCRIPTIONS[
				String(params.type)
			] as ComponentTypeDescription;
			const asked =
				new URL(request.url).searchParams.get("descriptions") === "true";
			return asked
				? body
				: {
						...body,
						fields: body.fields.map(({ description: _, ...rest }) => rest),
					};
		}),
	);

	// Act
	await renderComponentGrid();

	// Assert
	const header = await screen.findByTestId(gridTestId.headerCell("p_nom"));
	expect(
		await within(header).findByRole("button", { name: "About P Nom" }),
	).toBeInTheDocument();
});

test("a field whose default is NaN shows no default", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();

	// Act
	await userEvent.click(
		sheet.getByRole("button", { name: "Show all 7 fields" }),
	);

	// Assert
	expect(
		sheet.getByRole("textbox", { name: "Overnight Cost" }),
	).not.toHaveAttribute("placeholder");
});

test("a column the person shows is among the sheet's common fields", async () => {
	// Arrange
	arrange();
	localStorage.setItem(
		"conductor.columns.PyPSA/generators",
		JSON.stringify(["bus", "efficiency"]),
	);
	await renderComponentGrid();

	// Act
	const sheet = await openSheet();

	// Assert
	const common = within(sheet.getByRole("region", { name: "Common fields" }));
	expect(common.getByRole("textbox", { name: "Efficiency" })).toBeVisible();
});

test("the sheet's common fields are the ranked fields in rank order, whatever columns the grid shows", async () => {
	// Arrange
	arrange();
	server.use(
		http.get("*/frameworks/:framework/component-types/generators", () =>
			HttpResponse.json(
				componentTypeDescription("Generator", "generators", {
					fields: [
						field("bus", {
							display_name: "Bus",
							value_type: "string",
							required: true,
							references: fieldReference("Bus"),
							default_rank: 1,
						}),
						field("p_nom", { display_name: "P Nom", default: 0 }),
						field("marginal_cost", {
							display_name: "Marginal Cost",
							default: 0,
							default_rank: 3,
						}),
						field("efficiency", {
							display_name: "Efficiency",
							default: 1,
							default_rank: 2,
						}),
					],
				}),
			),
		),
	);
	localStorage.setItem(
		"conductor.columns.PyPSA/generators",
		JSON.stringify(["bus"]),
	);
	await renderComponentGrid();

	// Act
	const sheet = await openSheet();

	// Assert
	const common = within(sheet.getByRole("region", { name: "Common fields" }));
	expect(
		common.getAllByRole("textbox").map((input) => input.getAttribute("id")),
	).toEqual(["add-component-efficiency", "add-component-marginal_cost"]);
	expect(sheet.queryByRole("textbox", { name: "P Nom" })).toBeNull();
});

async function openConstraintSheet() {
	server.use(
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("GlobalConstraint", "global_constraints"),
			]),
		),
	);
	await renderComponentGrid("global_constraints");
	return openSheet("Add global constraint");
}

const SENSE_WARNING =
	"With == the total is held at the constant; a cap needs <=.";

test("a primary energy constraint left at the default sense warns that it is not a cap", async () => {
	// Arrange
	arrange();

	// Act
	const sheet = await openConstraintSheet();

	// Assert
	expect(await sheet.findByText(SENSE_WARNING)).toBeVisible();
});

test("a primary energy constraint whose sense is <= does not warn", async () => {
	// Arrange
	arrange();
	const sheet = await openConstraintSheet();

	// Act
	await userEvent.type(sheet.getByRole("textbox", { name: "Sense" }), "<=");

	// Assert
	expect(sheet.queryByText(SENSE_WARNING)).toBeNull();
});

test("a constraint of another type set to == does not warn", async () => {
	// Arrange
	arrange();
	const sheet = await openConstraintSheet();

	// Act
	await userEvent.type(
		sheet.getByRole("textbox", { name: "Type" }),
		"operational_limit",
	);
	await userEvent.type(sheet.getByRole("textbox", { name: "Sense" }), "==");

	// Assert
	expect(sheet.queryByText(SENSE_WARNING)).toBeNull();
});

test("the name suggested is the next free New generator", async () => {
	// Arrange
	arrange();
	storeDraft([
		{ op: "create", type: "generators", name: "New generator 2", body: {} },
	]);
	await renderComponentGrid();

	// Act
	const sheet = await openSheet();

	// Assert
	expect(sheet.getByRole("textbox", { name: "Name" })).toHaveValue(
		"New generator 3",
	);
});

test("the sheet opens on the name with it selected, so typing replaces it", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();
	const name = sheet.getByRole("textbox", { name: "Name" });
	await waitFor(() => expect(name).toHaveFocus());

	// Act
	await userEvent.keyboard("Gas turbine");

	// Assert
	expect(name).toHaveValue("Gas turbine");
});

test("a name in use and an empty required field are refused in the sheet", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();

	// Act
	await typeInto(sheet, "Name", "ES1-solar");
	await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(await sheet.findByText("ES1-solar is already in use.")).toBeVisible();
	expect(sheet.getByText("Bus is required.")).toBeVisible();
	expect(storedDraft()).toBeNull();
	expect(screen.getByRole("dialog", { name: "Add generator" })).toBeVisible();
});

test("a name that differs only in case is not in use", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();

	// Act
	await typeInto(sheet, "Name", "es1-solar");
	await pick(sheet, "Bus", "ES1");
	await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(storedDraft().entries[0]).toMatchObject({ name: "es1-solar" });
});

test("a value that does not parse is refused with the reason", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();

	// Act
	await pick(sheet, "Bus", "ES1");
	await typeInto(sheet, "P Nom", "lots");
	await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(await sheet.findByText("Enter a number.")).toBeVisible();
	expect(storedDraft()).toBeNull();
});

test("an advisory reference that names nothing warns and is still added", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();

	// Act
	await pick(sheet, "Bus", "ES1");
	await pick(sheet, "Carrier", "Use “battery”", "battery");

	// Assert
	expect(
		await sheet.findByText(
			"No carrier named battery — saving will warn, not refuse.",
		),
	).toBeVisible();
	await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(storedDraft().entries[0].body).toEqual({
		bus: "ES1",
		carrier: "battery",
	});
});

test("a required reference offers only the names listed", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();

	// Act
	await userEvent.click(sheet.getByRole("combobox", { name: "Bus" }));
	await userEvent.type(
		await screen.findByRole("combobox", { name: "Find a name for Bus" }),
		"ES9",
	);

	// Assert
	expect(await screen.findByText("No name matches.")).toBeVisible();
	expect(screen.queryByRole("option", { name: /ES9/ })).toBeNull();
});

test("a required reference with one name to take is filled with it, and closing asks nothing", async () => {
	// Arrange
	arrange({ ...SAVED, buses: [component("Bus", "ES1")] });
	await renderComponentGrid();

	// Act
	const sheet = await openSheet();

	// Assert
	await waitFor(() =>
		expect(sheet.getByRole("combobox", { name: "Bus" })).toHaveTextContent(
			"ES1",
		),
	);
	expect(
		sheet.getByRole("combobox", { name: "Carrier" }),
	).not.toHaveTextContent("solar");
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { hidden: true })).toBeNull(),
	);
	expect(screen.queryByRole("alertdialog", { hidden: true })).toBeNull();
});

test("a required reference with two names to take is left empty", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();

	// Act
	const sheet = await openSheet();
	await userEvent.click(sheet.getByRole("combobox", { name: "Bus" }));
	await screen.findByRole("option", { name: "ES2" });

	// Assert
	expect(sheet.getByRole("combobox", { name: "Bus" })).toHaveTextContent(
		"Choose a bus",
	);
});

test("the sheet tells assistive technology which fields are required", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();

	// Act
	const sheet = await openSheet();

	// Assert
	expect(sheet.getByRole("textbox", { name: "Name" })).toBeRequired();
	expect(sheet.getByRole("combobox", { name: "Bus" })).toBeRequired();
	expect(sheet.getByRole("textbox", { name: "P Nom" })).not.toBeRequired();
});

test("each name's own value of a required field is required", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();
	await userEvent.click(
		sheet.getByRole("button", { name: "Add another name" }),
	);
	await typeInto(sheet, "Name 1", "a");
	await typeInto(sheet, "Name 2", "b");

	// Act
	await userEvent.click(
		sheet.getByRole("button", { name: "Separate values for Bus" }),
	);

	// Assert
	expect(sheet.getByRole("textbox", { name: "Name 1" })).toBeRequired();
	expect(sheet.getByRole("combobox", { name: "Bus for a" })).toBeRequired();
	expect(sheet.getByRole("combobox", { name: "Bus for b" })).toBeRequired();
});

test("saving sends the create with only the fields set", async () => {
	// Arrange
	const sent = arrange();
	await renderComponentGrid();
	const sheet = await openSheet();
	await typeInto(sheet, "Name", "ES1-battery-gen");
	await pick(sheet, "Bus", "ES2");
	await typeInto(sheet, "P Nom", "500");
	await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	expect(dialog.getByText("2 fields set")).toBeInTheDocument();
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]).toEqual({
		title: "Add 1 generator",
		operations: [
			{
				op: "create",
				type: "generators",
				name: "ES1-battery-gen",
				body: { bus: "ES2", p_nom: 500 },
			},
		],
	});
});

test("a type with no components offers Add once", async () => {
	// Arrange
	arrange({ ...SAVED, generators: [] });
	await renderComponentGrid();
	await screen.findByText(/^0 components/);

	// Act
	const adds = screen.getAllByRole("button", { name: "Add generator" });
	await userEvent.click(adds[0] as HTMLElement);

	// Assert
	expect(adds).toHaveLength(1);
	const sheet = within(
		await screen.findByRole("dialog", { name: "Add generator" }),
	);
	expect(sheet.getByRole("textbox", { name: "Name" })).toHaveValue(
		"New generator 1",
	);
});

async function duplicate(row: string) {
	await userEvent.click(
		within(
			await screen.findByTestId(gridTestId.cell(row, "actions")),
		).getByRole("button", { name: `Duplicate ${row}` }),
	);
	return within(
		await screen.findByRole("dialog", { name: `Duplicate ${row}` }),
	);
}

test("Duplicate opens the sheet with the row's values as the draft shows them, and a free name", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "ES1-solar",
			patch: { p_nom: 4300 },
			before: { p_nom: 4200 },
		},
	]);
	await renderComponentGrid();

	// Act
	const sheet = await duplicate("ES1-solar");

	// Assert
	expect(sheet.getByRole("textbox", { name: "Name" })).toHaveValue(
		"ES1-solar 2",
	);
	expect(sheet.getByRole("combobox", { name: "Bus" })).toHaveTextContent("ES1");
	expect(sheet.getByRole("combobox", { name: "Carrier" })).toHaveTextContent(
		"solar",
	);
	expect(sheet.getByRole("textbox", { name: "P Nom" })).toHaveValue("4300");
	await userEvent.click(sheet.getByRole("button", { name: /^Show all/ }));
	expect(sheet.getByRole("textbox", { name: "Marginal Cost" })).toHaveValue("");
	expect(sheet.queryByText(/Series are not copied/)).toBeNull();
});

test("Add from a duplicate puts a create with exactly the row's set fields", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await duplicate("ES1-solar");

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(
		await screen.findByTestId(gridTestId.rowNode("ES1-solar 2")),
	).toHaveClass("[&_.ag-cell]:bg-success/10");
	expect(storedDraft().entries).toEqual([
		{
			op: "create",
			type: "generators",
			name: "ES1-solar 2",
			body: { bus: "ES1", carrier: "solar", p_nom: 4200 },
		},
	]);
});

test("a deleted row has no Duplicate", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "delete",
			type: "generators",
			name: "ES1-solar",
			cascade: false,
			referrers: [],
		},
	]);

	// Act
	await renderComponentGrid();

	// Assert
	expect(
		within(
			await screen.findByTestId(gridTestId.cell("ES1-solar", "actions")),
		).queryByRole("button", { name: "Duplicate ES1-solar" }),
	).toBeNull();
	expect(
		within(
			screen.getByTestId(gridTestId.cell("New generator 1", "actions")),
		).getByRole("button", { name: "Duplicate New generator 1" }),
	).toBeInTheDocument();
});

test("a duplicated row's series that cannot be read is named, and Add still adds the row", async () => {
	// Arrange
	arrange();
	server.use(
		getGetNetworkSeriesIndexMockHandler({
			version_id: "v-8",
			series: { generators: { p_max_pu: { "ES1-solar": 8760 } } },
		}),
		http.get(
			"*/projects/:project/networks/:name/series/generators/p_max_pu/ES1-solar",
			() =>
				problemResponse(500, "internal-error", "The series could not be read."),
		),
	);
	await renderComponentGrid();

	// Act
	const sheet = await duplicate("ES1-solar");

	// Assert
	expect(
		await sheet.findByText("Series could not be copied: P Max Pu."),
	).toBeInTheDocument();
	expect(sheet.getByRole("button", { name: "Add to draft" })).toBeEnabled();
});

async function edit(row: string) {
	await userEvent.click(
		within(
			await screen.findByTestId(gridTestId.cell(row, "actions")),
		).getByRole("button", { name: `Edit ${row}` }),
	);
	return within(await screen.findByRole("dialog", { name: `Edit ${row}` }));
}

test("Edit opens the sheet with the row's values as the draft shows them", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "ES1-solar",
			patch: { p_nom: 4300 },
			before: { p_nom: 4200 },
		},
	]);
	await renderComponentGrid();

	// Act
	const sheet = await edit("ES1-solar");

	// Assert
	expect(sheet.getByRole("textbox", { name: "Name" })).toHaveValue("ES1-solar");
	expect(sheet.getByRole("combobox", { name: "Bus" })).toHaveTextContent("ES1");
	expect(sheet.getByRole("combobox", { name: "Carrier" })).toHaveTextContent(
		"solar",
	);
	expect(sheet.getByRole("textbox", { name: "P Nom" })).toHaveValue("4300");
	await userEvent.click(sheet.getByRole("button", { name: /^Show all/ }));
	expect(sheet.getByRole("textbox", { name: "Marginal Cost" })).toHaveValue("");
	expect(sheet.getByRole("textbox", { name: "Marginal Cost" })).toHaveAttribute(
		"placeholder",
		"default 0",
	);
	expect(
		sheet.getByRole("button", { name: "Apply to draft" }),
	).toBeInTheDocument();
});

test("applying an edit with nothing changed writes nothing, even for a value the form shows empty", async () => {
	// Arrange
	arrange({
		...SAVED,
		generators: [
			component("Generator", "ES1-solar", { bus: "ES1", carrier: "" }),
		],
	});
	await renderComponentGrid();
	const sheet = await edit("ES1-solar");

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(storedDraft()).toBeNull();
});

test("applying an edit puts exactly the changed fields in the draft, and saving sends only them", async () => {
	// Arrange
	const sent = arrange();
	await renderComponentGrid();
	const sheet = await edit("ES1-solar");
	await typeInto(sheet, "P Nom", "5000");
	await userEvent.click(sheet.getByRole("button", { name: /^Show all/ }));
	await typeInto(sheet, "Marginal Cost", "12");

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(storedDraft().entries).toEqual([
		{
			op: "update",
			type: "generators",
			name: "ES1-solar",
			patch: { p_nom: 5000, marginal_cost: 12 },
			before: { p_nom: 4200, marginal_cost: null },
		},
	]);
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.cell("ES1-solar", "p_nom")),
		).toHaveClass("bg-warning-accent/25"),
	);
	expect(
		screen.getByTestId(gridTestId.cell("ES1-solar", "carrier")),
	).not.toHaveClass("bg-warning-accent/25");
	const bar = screen.getByRole("region", { name: "Draft" });
	expect(within(bar).getByText("1 unsaved change")).toBeInTheDocument();
	await userEvent.click(
		within(bar).getByRole("button", { name: "Save version…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));
	await waitFor(() => expect(sent).toHaveLength(1));
	expect((sent[0] as { operations: unknown }).operations).toEqual([
		{
			op: "update",
			type: "generators",
			name: "ES1-solar",
			body: { p_nom: 5000, marginal_cost: 12 },
		},
	]);
});

test("clearing a field in an edit resets it to its default", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await edit("ES1-solar");

	// Act
	await userEvent.clear(sheet.getByRole("textbox", { name: "P Nom" }));
	await userEvent.click(sheet.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(storedDraft().entries).toEqual([
		{
			op: "update",
			type: "generators",
			name: "ES1-solar",
			patch: { p_nom: null },
			before: { p_nom: 4200 },
		},
	]);
});

test("renaming in an edit renames the row and a draft reference follows it", async () => {
	// Arrange
	arrange();
	storeDraft([
		{ op: "create", type: "generators", name: "G-new", body: { bus: "ES1" } },
	]);
	await renderComponentGrid("buses");
	const sheet = await edit("ES1");

	// Act
	await typeInto(sheet, "Name", "ES1-north");
	await userEvent.click(sheet.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(screen.getByTestId(gridTestId.cell("ES1", "name"))).toHaveTextContent(
		"ES1-north",
	);
	expect(storedDraft().entries).toEqual([
		{
			op: "create",
			type: "generators",
			name: "G-new",
			body: { bus: "ES1-north" },
		},
		{
			op: "update",
			type: "buses",
			name: "ES1",
			patch: { name: "ES1-north" },
			before: { name: "ES1" },
		},
	]);
});

test("the edit sheet refuses a name another component holds, not the row's own", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await edit("ES1-solar");

	// Act
	await typeInto(sheet, "Name", "New generator 1");
	await userEvent.click(sheet.getByRole("button", { name: "Apply to draft" }));

	// Assert
	expect(
		await sheet.findByText("New generator 1 is already in use."),
	).toBeVisible();
	expect(storedDraft()).toBeNull();
});

test("editing a row the draft creates updates the create", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "create",
			type: "generators",
			name: "ES1-battery-gen",
			body: { bus: "ES2", p_nom: 500 },
		},
	]);
	await renderComponentGrid();
	const sheet = await edit("ES1-battery-gen");

	// Act
	await typeInto(sheet, "P Nom", "600");
	await typeInto(sheet, "Name", "ES1-battery");
	await userEvent.click(sheet.getByRole("button", { name: "Apply to draft" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(storedDraft().entries).toEqual([
		{
			op: "create",
			type: "generators",
			name: "ES1-battery",
			body: { bus: "ES2", p_nom: 600 },
		},
	]);
});

test("the edit sheet names the row's series, which it does not edit", async () => {
	// Arrange
	arrange();
	server.use(
		getGetNetworkSeriesIndexMockHandler({
			version_id: "v-8",
			series: { generators: { marginal_cost: { "ES1-solar": 8760 } } },
		}),
	);
	await renderComponentGrid();

	// Act
	const sheet = await edit("ES1-solar");

	// Assert
	expect(
		sheet.getByText("Series are not edited here: Marginal Cost."),
	).toBeInTheDocument();
	await userEvent.click(sheet.getByRole("button", { name: /^Show all/ }));
	expect(sheet.queryByRole("textbox", { name: "Marginal Cost" })).toBeNull();
});

test("a deleted row has no Edit", async () => {
	// Arrange
	arrange();
	storeDraft([
		{
			op: "delete",
			type: "generators",
			name: "ES1-solar",
			cascade: false,
			referrers: [],
		},
	]);

	// Act
	await renderComponentGrid();

	// Assert
	expect(
		within(
			await screen.findByTestId(gridTestId.cell("ES1-solar", "actions")),
		).queryByRole("button", { name: "Edit ES1-solar" }),
	).toBeNull();
	expect(
		within(
			screen.getByTestId(gridTestId.cell("New generator 1", "actions")),
		).getByRole("button", { name: "Edit New generator 1" }),
	).toBeInTheDocument();
});

function discardPrompt() {
	return screen.findByRole("alertdialog", { name: "Discard your input?" });
}

test("Escape with input in the sheet asks first, and Keep editing leaves the input as it was", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();
	await typeInto(sheet, "P Nom", "500");

	// Act
	await userEvent.keyboard("{Escape}");
	await userEvent.click(
		within(await discardPrompt()).getByRole("button", { name: "Keep editing" }),
	);

	// Assert
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(screen.getByRole("dialog", { name: "Add generator" })).toBeVisible();
	expect(sheet.getByRole("textbox", { name: "P Nom" })).toHaveValue("500");
});

test("a click outside the sheet with input in it asks first, and Discard closes it", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();
	await typeInto(sheet, "P Nom", "500");

	// Act
	await userEvent.click(document.body);
	await userEvent.click(
		within(await discardPrompt()).getByRole("button", { name: "Discard" }),
	);

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(storedDraft()).toBeNull();
	await waitFor(() =>
		expect(screen.queryByRole("alertdialog", { hidden: true })).toBeNull(),
	);
	await openSheet();
	expect(screen.queryByRole("alertdialog", { hidden: true })).toBeNull();
});

test("Escape closes a sheet with nothing entered without asking", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await openSheet();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { hidden: true })).toBeNull(),
	);
	expect(screen.queryByRole("alertdialog", { hidden: true })).toBeNull();
});

test("Escape closes an Edit sheet whose values are as opened, and asks once one is changed", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	await edit("ES1-solar");
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { hidden: true })).toBeNull(),
	);
	expect(screen.queryByRole("alertdialog", { hidden: true })).toBeNull();
	const sheet = await edit("ES1-solar");

	// Act
	await typeInto(sheet, "P Nom", "4300");
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(await discardPrompt()).toBeVisible();
});

test("Escape asks first once the name is changed or another name is added", async () => {
	// Arrange
	arrange();
	await renderComponentGrid();
	const sheet = await openSheet();

	// Act
	await userEvent.type(sheet.getByRole("textbox", { name: "Name" }), "x");
	await userEvent.keyboard("{Escape}");

	// Assert
	await userEvent.click(
		within(await discardPrompt()).getByRole("button", { name: "Discard" }),
	);
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	const reopened = await openSheet();
	await userEvent.click(
		reopened.getByRole("button", { name: "Add another name" }),
	);
	await userEvent.keyboard("{Escape}");
	expect(await discardPrompt()).toBeVisible();
});

describe("several names", () => {
	const nameValues = (sheet: ReturnType<typeof within>) =>
		sheet
			.getAllByRole("textbox", { name: /^Name \d+$/ })
			.map((input: HTMLElement) => (input as HTMLInputElement).value);

	test("Add another name adds the next free name, and removing names down to one returns to a single add", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await openSheet();

		// Act
		await userEvent.click(
			sheet.getByRole("button", { name: "Add another name" }),
		);

		// Assert
		expect(nameValues(sheet)).toEqual(["New generator 2", "New generator 3"]);
		expect(sheet.getByRole("textbox", { name: "Name 2" })).toHaveFocus();
		expect(
			sheet.getByRole("button", { name: "Add 2 generators to draft" }),
		).toBeInTheDocument();
		await userEvent.click(sheet.getByRole("button", { name: "Remove name 1" }));
		expect(sheet.getByRole("textbox", { name: "Name" })).toHaveValue(
			"New generator 3",
		);
		expect(sheet.queryByRole("button", { name: /^Remove/ })).toBeNull();
		expect(
			sheet.getByRole("button", { name: "Add to draft" }),
		).toBeInTheDocument();
	});

	test("a new name counts on from the name above, past the names in use", async () => {
		// Arrange
		arrange();
		storeDraft([
			{ op: "create", type: "generators", name: "G2", body: { bus: "ES1" } },
		]);
		await renderComponentGrid();
		const sheet = await openSheet();
		await typeInto(sheet, "Name", "G1");

		// Act
		await userEvent.click(
			sheet.getByRole("button", { name: "Add another name" }),
		);
		await userEvent.click(
			sheet.getByRole("button", { name: "Add another name" }),
		);

		// Assert
		expect(nameValues(sheet)).toEqual(["G1", "G3", "G4"]);
	});

	test("a name ending in a number too long for a double still counts on", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await openSheet();
		await typeInto(sheet, "Name", "G12345678901234567890");

		// Act
		await userEvent.click(
			sheet.getByRole("button", { name: "Add another name" }),
		);
		await userEvent.click(
			sheet.getByRole("button", { name: "Add another name" }),
		);

		// Assert
		expect(nameValues(sheet)).toEqual([
			"G12345678901234567890",
			"G12345678901234567891",
			"G12345678901234567892",
		]);
	});

	test("three names with shared values put three creates in the draft, counted on the button and named in the footer", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await openSheet();
		await typeInto(sheet, "Name", "G1");
		await userEvent.click(
			sheet.getByRole("button", { name: "Add another name" }),
		);
		await userEvent.click(
			sheet.getByRole("button", { name: "Add another name" }),
		);
		await pick(sheet, "Bus", "ES2");
		await typeInto(sheet, "P Nom", "500");
		expect(sheet.getByText("Adds G1, G2 and G3.")).toBeVisible();

		// Act
		await userEvent.click(
			sheet.getByRole("button", { name: "Add 3 generators to draft" }),
		);

		// Assert
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(storedDraft().entries).toEqual(
			["G1", "G2", "G3"].map((name) => ({
				op: "create",
				type: "generators",
				name,
				body: { bus: "ES2", p_nom: 500 },
			})),
		);
		expect(
			await screen.findByText("Added 3 generators to your draft."),
		).toBeVisible();
	});

	const existing = {
		op: "create",
		type: "generators",
		name: "G0",
		body: { bus: "ES1" },
	};

	async function addTwo(sheet: ReturnType<typeof within>) {
		await pick(sheet, "Bus", "ES1");
		await userEvent.click(
			sheet.getByRole("button", { name: "Add another name" }),
		);
		await userEvent.click(
			sheet.getByRole("button", { name: "Add 2 generators to draft" }),
		);
	}

	const newGenerator = () =>
		storedDraft().entries.find(
			(entry: { name: string }) => entry.name === "New generator 2",
		);

	const draftUndo = () =>
		within(screen.getByRole("region", { name: "Draft" })).getByRole("button", {
			name: "Undo",
		});

	const gridCell = (row: string, column: string) =>
		screen.queryByTestId(gridTestId.cell(row, column));

	const addedRowsGone = () =>
		waitFor(() => {
			expect(gridCell("New generator 2", "name")).toBeNull();
			expect(gridCell("New generator 3", "name")).toBeNull();
		});

	test("the add's toast has no Undo, and the draft bar's Undo restores the draft", async () => {
		// Arrange
		arrange();
		storeDraft([existing]);
		await renderComponentGrid();
		await addTwo(await openSheet());
		const added = await screen.findByText("Added 2 generators to your draft.");
		await waitFor(() => expect(storedDraft().entries).toHaveLength(3));
		const toast = added.closest<HTMLElement>("[data-sonner-toast]");

		// Act
		expect(
			within(toast as HTMLElement).queryByRole("button", { name: "Undo" }),
		).toBeNull();
		await waitFor(() => expect(draftUndo()).toBeEnabled());
		await userEvent.click(draftUndo());

		// Assert
		expect(storedDraft().entries).toEqual([existing]);
		await addedRowsGone();
		expect(gridCell("G0", "name")).not.toBeNull();
	});

	test("Ctrl+Z restores the draft as it was before a multi-add", async () => {
		// Arrange
		arrange();
		storeDraft([existing]);
		await renderComponentGrid();
		await addTwo(await openSheet());
		await waitFor(() => expect(storedDraft().entries).toHaveLength(3));
		await waitFor(() => expect(draftUndo()).toBeEnabled());

		await userEvent.click(
			await screen.findByTestId(gridTestId.cell("G0", "name")),
		);

		// Act
		await userEvent.keyboard("{Control>}z{/Control}");

		// Assert
		await waitFor(() => expect(storedDraft().entries).toEqual([existing]));
		await addedRowsGone();
	});

	test("an edit after a multi-add, then two Undos, takes back the edit and then the add", async () => {
		// Arrange
		arrange();
		storeDraft([existing]);
		await renderComponentGrid();
		await addTwo(await openSheet());
		await waitFor(() => expect(storedDraft().entries).toHaveLength(3));
		await waitFor(() => expect(draftUndo()).toBeEnabled());
		await userEvent.click(
			await screen.findByTestId(gridTestId.cell("New generator 2", "p_nom")),
		);
		await userEvent.paste("7");
		await waitFor(() =>
			expect(newGenerator().body).toMatchObject({ p_nom: 7 }),
		);

		// Act
		await userEvent.click(draftUndo());

		// Assert
		await waitFor(() =>
			expect(newGenerator().body).not.toHaveProperty("p_nom"),
		);
		expect(storedDraft().entries).toHaveLength(3);
		await waitFor(() =>
			expect(gridCell("New generator 2", "p_nom")).not.toHaveTextContent("7"),
		);
		await userEvent.click(draftUndo());
		await waitFor(() => expect(storedDraft().entries).toEqual([existing]));
		await addedRowsGone();
	});

	test("an edit before a multi-add survives the add's Undo, and the next Undo takes it back", async () => {
		// Arrange
		arrange();
		storeDraft([existing]);
		await renderComponentGrid();
		await userEvent.click(
			await screen.findByTestId(gridTestId.cell("G0", "p_nom")),
		);
		await userEvent.paste("7");
		await waitFor(() => expect(gridCell("G0", "p_nom")).toHaveTextContent("7"));
		await addTwo(await openSheet());
		await waitFor(() => expect(storedDraft().entries).toHaveLength(3));
		await waitFor(() => expect(draftUndo()).toBeEnabled());

		// Act
		await userEvent.click(draftUndo());

		// Assert
		await addedRowsGone();
		expect(gridCell("G0", "p_nom")).toHaveTextContent("7");
		await userEvent.click(draftUndo());
		await waitFor(() =>
			expect(gridCell("G0", "p_nom")).not.toHaveTextContent("7"),
		);
		expect(storedDraft().entries).toEqual([existing]);
	});

	test("closing an add begun from the network page stays on an empty type's grid", async () => {
		// Arrange
		arrange({ buses: SAVED.buses ?? [], carriers: SAVED.carriers ?? [] });
		server.use(
			getGetNetworkMockHandler(
				network("Iberia 2035", "iberia-base", {
					version_id: "v-8",
					component_counts: { buses: 2, carriers: 1 },
				}),
			),
		);
		const { router } = await renderWithRouter({
			initialLocation: "/projects/Iberia%202035/networks/iberia-base",
		});
		await userEvent.click(
			await screen.findByRole("button", { name: "Add component" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Generator" }),
		);
		await screen.findByRole("dialog", { name: "Add generator" });

		// Act
		await userEvent.keyboard("{Escape}");

		// Assert
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", { name: "Add generator" }),
			).not.toBeInTheDocument(),
		);
		expect(router.state.location.pathname).toBe(
			"/projects/Iberia 2035/networks/iberia-base/components/generators",
		);
		expect(router.state.location.search).not.toHaveProperty("add");
		expect(
			await screen.findByRole("button", { name: /import/i }),
		).toBeVisible();
		await userEvent.click(
			screen.getByRole("button", { name: "Add generator" }),
		);
		expect(
			await screen.findByRole("dialog", { name: "Add generator" }),
		).toBeVisible();
	});

	test("a search change that sets add opens the sheet again on a mounted grid whose sheet was closed", async () => {
		// Arrange
		arrange();
		const { router } = await renderWithRouter({
			initialLocation:
				"/projects/Iberia%202035/networks/iberia-base/components/generators?add=true",
		});
		const addAgain = () =>
			router.navigate({
				to: "/projects/$project/networks/$name/components/$type",
				params: {
					project: "Iberia 2035",
					name: "iberia-base",
					type: "generators",
				},
				search: { add: true },
			});
		await screen.findByRole("dialog", { name: "Add generator" });
		await userEvent.keyboard("{Escape}");
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", { name: "Add generator" }),
			).not.toBeInTheDocument(),
		);

		// Act
		await addAgain();

		// Assert
		expect(
			await screen.findByRole("dialog", { name: "Add generator" }),
		).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", { name: "Add generator" }),
			).not.toBeInTheDocument(),
		);
		await addAgain();
		expect(
			await screen.findByRole("dialog", { name: "Add generator" }),
		).toBeVisible();
	});

	test("an add begun from the network page stays on the type's grid after Add to draft", async () => {
		// Arrange
		arrange();
		const { router } = await renderWithRouter({
			initialLocation: "/projects/Iberia%202035/networks/iberia-base",
		});
		await userEvent.click(
			await screen.findByRole("button", { name: "Add component" }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Generator" }),
		);
		const sheet = within(
			await screen.findByRole("dialog", { name: "Add generator" }),
		);
		await pick(sheet, "Bus", "ES1");

		// Act
		await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));

		// Assert
		await waitFor(() => expect(storedDraft().entries).toHaveLength(1));
		await waitFor(() =>
			expect(router.state.location.pathname).toBe(
				"/projects/Iberia 2035/networks/iberia-base/components/generators",
			),
		);
	});

	test("a single add gets no toast", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await openSheet();
		await pick(sheet, "Bus", "ES1");

		// Act
		await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));

		// Assert
		await waitFor(() => expect(storedDraft().entries).toHaveLength(1));
		await expect(
			screen.findByText(/to your draft\./, {}, { timeout: 300 }),
		).rejects.toThrow();
	});

	test("a name in use, a name listed twice and an empty name are each refused on their own input", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await openSheet();
		await typeInto(sheet, "Name", "G1");
		for (let i = 0; i < 3; i++) {
			await userEvent.click(
				sheet.getByRole("button", { name: "Add another name" }),
			);
		}
		await typeInto(sheet, "Name 2", "ES1-solar");
		await typeInto(sheet, "Name 3", "G1");
		await userEvent.clear(sheet.getByRole("textbox", { name: "Name 4" }));
		await pick(sheet, "Bus", "ES1");

		// Act
		await userEvent.click(
			sheet.getByRole("button", { name: "Add 4 generators to draft" }),
		);

		// Assert
		expect(sheet.getByRole("textbox", { name: "Name 1" })).not.toHaveAttribute(
			"aria-invalid",
			"true",
		);
		expect(
			sheet.getByRole("textbox", { name: "Name 2" }),
		).toHaveAccessibleDescription("ES1-solar is already in use.");
		expect(
			sheet.getByRole("textbox", { name: "Name 3" }),
		).toHaveAccessibleDescription("G1 is listed twice.");
		expect(
			sheet.getByRole("textbox", { name: "Name 4" }),
		).toHaveAccessibleDescription("A name is required.");
		expect(storedDraft()).toBeNull();
	});

	test("pasting lines into a name splits them into names on newlines and tabs, never commas", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await openSheet();
		await userEvent.clear(sheet.getByRole("textbox", { name: "Name" }));

		// Act
		await userEvent.paste("G1\r\nG2\tG3,G4\n");

		// Assert
		expect(nameValues(sheet)).toEqual(["G1", "G2", "G3,G4"]);
	});

	test("Enter in a name adds the next name after it instead of submitting", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await openSheet();
		await pick(sheet, "Bus", "ES1");
		await userEvent.click(
			sheet.getByRole("button", { name: "Add another name" }),
		);
		await userEvent.click(sheet.getByRole("textbox", { name: "Name 1" }));

		// Act
		await userEvent.keyboard("{Enter}");

		// Assert
		expect(nameValues(sheet)).toEqual([
			"New generator 2",
			"New generator 4",
			"New generator 3",
		]);
		expect(sheet.getByRole("textbox", { name: "Name 2" })).toHaveFocus();
		expect(storedDraft()).toBeNull();
	});

	test("the sheet takes at most 100 names and points to Import for more", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await openSheet();
		await userEvent.clear(sheet.getByRole("textbox", { name: "Name" }));

		// Act
		await userEvent.paste(
			Array.from({ length: 105 }, (_, i) => `G${i + 1}`).join("\n"),
		);

		// Assert
		expect(nameValues(sheet)).toHaveLength(100);
		expect(
			sheet.queryByRole("button", { name: "Add another name" }),
		).toBeNull();
		expect(
			sheet.getByText(
				"The sheet adds up to 100 names. Import a file for more.",
			),
		).toBeVisible();
	});

	test("Edit has no Add another name", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();

		// Act
		const sheet = await edit("ES1-solar");

		// Assert
		expect(sheet.getByRole("textbox", { name: "Name" })).toBeInTheDocument();
		expect(
			sheet.queryByRole("button", { name: "Add another name" }),
		).toBeNull();
	});

	test("Duplicate adds several copies, each with the source's values", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await duplicate("ES1-solar");

		// Act
		await userEvent.click(
			sheet.getByRole("button", { name: "Add another name" }),
		);
		await userEvent.click(
			sheet.getByRole("button", { name: "Add 2 generators to draft" }),
		);

		// Assert
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(storedDraft().entries).toEqual(
			["ES1-solar 2", "ES1-solar 3"].map((name) => ({
				op: "create",
				type: "generators",
				name,
				body: { bus: "ES1", carrier: "solar", p_nom: 4200 },
			})),
		);
	});
});

describe("separate values", () => {
	async function sheetWithNames(names: readonly string[]) {
		const sheet = await openSheet();
		await typeInto(sheet, "Name", names[0] ?? "");
		for (const [index, name] of names.slice(1).entries()) {
			await userEvent.click(
				sheet.getByRole("button", { name: "Add another name" }),
			);
			await typeInto(sheet, `Name ${index + 2}`, name);
		}
		return sheet;
	}

	const separate = (sheet: ReturnType<typeof within>, field: string) =>
		userEvent.click(
			sheet.getByRole("button", { name: `Separate values for ${field}` }),
		);

	const valuesOf = (
		sheet: ReturnType<typeof within>,
		field: string,
		names: readonly string[],
	) =>
		names.map(
			(name) =>
				(
					sheet.getByRole("textbox", {
						name: `${field} for ${name}`,
					}) as HTMLInputElement
				).value,
		);

	const submit = (sheet: ReturnType<typeof within>, count: number) =>
		userEvent.click(
			sheet.getByRole("button", { name: `Add ${count} generators to draft` }),
		);

	test("Separate values shows only with two or more names", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await openSheet();
		const single = sheet.queryByRole("button", {
			name: "Separate values for P Nom",
		});

		// Act
		await userEvent.click(
			sheet.getByRole("button", { name: "Add another name" }),
		);

		// Assert
		expect(single).toBeNull();
		expect(
			sheet.getByRole("button", { name: "Separate values for P Nom" }),
		).toBeInTheDocument();
	});

	test("switching to separate values copies the shared value into every name, and focus stays on the link", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await sheetWithNames(["G1", "G2", "G3"]);
		await typeInto(sheet, "P Nom", "100");

		// Act
		await separate(sheet, "P Nom");

		// Assert
		expect(valuesOf(sheet, "P Nom", ["G1", "G2", "G3"])).toEqual([
			"100",
			"100",
			"100",
		]);
		expect(sheet.queryByRole("textbox", { name: "P Nom" })).toBeNull();
		expect(
			sheet.getByRole("button", { name: "Single value for P Nom" }),
		).toHaveFocus();
	});

	test("three names with P Nom separate and Bus shared give three creates", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await sheetWithNames(["G1", "G2", "G3"]);
		await pick(sheet, "Bus", "ES2");
		await separate(sheet, "P Nom");
		await typeInto(sheet, "P Nom for G1", "100");
		await typeInto(sheet, "P Nom for G2", "250");

		// Act
		await submit(sheet, 3);

		// Assert
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(storedDraft().entries).toEqual([
			{
				op: "create",
				type: "generators",
				name: "G1",
				body: { bus: "ES2", p_nom: 100 },
			},
			{
				op: "create",
				type: "generators",
				name: "G2",
				body: { bus: "ES2", p_nom: 250 },
			},
			{ op: "create", type: "generators", name: "G3", body: { bus: "ES2" } },
		]);
	});

	test("a separate field gives each name its own value, a shared field gives every name the same one, and an empty value is left out", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await sheetWithNames(["G1", "G2", "G3"]);
		await pick(sheet, "Bus", "ES2");
		await userEvent.click(sheet.getByRole("button", { name: /^Show all/ }));
		await typeInto(sheet, "Marginal Cost", "7");
		await separate(sheet, "P Nom");
		await typeInto(sheet, "P Nom for G1", "100");
		await typeInto(sheet, "P Nom for G3", "300");

		// Act
		await submit(sheet, 3);

		// Assert
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(
			storedDraft().entries.map((entry: { body: unknown }) => entry.body),
		).toEqual([
			{ bus: "ES2", marginal_cost: 7, p_nom: 100 },
			{ bus: "ES2", marginal_cost: 7 },
			{ bus: "ES2", marginal_cost: 7, p_nom: 300 },
		]);
	});

	test("a column pasted into a separate input spreads down the names, split on lines and tabs, never commas", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await sheetWithNames(["G1", "G2", "G3"]);
		await separate(sheet, "P Nom");
		await userEvent.click(sheet.getByRole("textbox", { name: "P Nom for G1" }));
		await userEvent.paste("100,250,400");
		const unsplit = valuesOf(sheet, "P Nom", ["G1", "G2", "G3"]);
		await userEvent.clear(sheet.getByRole("textbox", { name: "P Nom for G2" }));

		// Act
		await userEvent.paste("1,250\r\n400\t500\n");

		// Assert
		expect(unsplit).toEqual(["100,250,400", "", ""]);
		expect(valuesOf(sheet, "P Nom", ["G1", "G2", "G3"])).toEqual([
			"100,250,400",
			"1,250",
			"400",
		]);
	});

	test("a table pasted into a name, a header row and a row per component, fills the names and each field, sharing a column whose rows agree", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await openSheet();
		await userEvent.clear(sheet.getByRole("textbox", { name: "Name" }));

		// Act
		await userEvent.paste("name\tbus\tp_nom\nG1\tES2\t100\nG2\tES2\t250\n");
		await submit(sheet, 2);

		// Assert
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(storedDraft().entries).toEqual([
			{
				op: "create",
				type: "generators",
				name: "G1",
				body: { bus: "ES2", p_nom: 100 },
			},
			{
				op: "create",
				type: "generators",
				name: "G2",
				body: { bus: "ES2", p_nom: 250 },
			},
		]);
	});

	test.each([
		[
			"a value under no header",
			"name\tp_nom\nG1\t100\t5\n",
			"Column 3 has values but no header.",
		],
		[
			"a row with values and no name",
			"name\tp_nom\nG1\t100\n\t250\n",
			"Row 3 has no name.",
		],
		[
			"a column that matches no field",
			"name\tp_nmo\nG1\t100\n",
			"p_nmo matches no field.",
		],
		[
			"two columns that name one field",
			"name\tp_nom\tP Nom [MW]\nG1\t100\t100\n",
			"p_nom and P Nom [MW] both name p_nom.",
		],
		[
			"a column in a unit other than its field's",
			"name\tP Nom [kW]\nG1\t100\n",
			"P Nom [kW] names a unit other than its field's.",
		],
	])(
		"a table pasted with %s is refused and leaves the sheet as it was",
		async (_, text, message) => {
			// Arrange
			arrange();
			await renderComponentGrid();
			const sheet = await openSheet();
			await userEvent.clear(sheet.getByRole("textbox", { name: "Name" }));

			// Act
			await userEvent.paste(text);

			// Assert
			expect(sheet.getByText(message)).toBeVisible();
			expect(sheet.getByRole("textbox", { name: "Name" })).toHaveValue("");
			expect(
				sheet.getByRole("button", { name: /^Show all/ }),
			).toBeInTheDocument();
		},
	);

	test.each<{ header: string; names: Record<string, string>; field: string }>([
		{
			header: "P Nom",
			names: { p_nom: "Capacity" },
			field: "p_nom",
		},
		{
			header: "P Nom [MW]",
			names: { p_nom: "Capacity" },
			field: "p_nom",
		},
		{
			header: "Marginal Cost",
			names: { p_nom: "Marginal Cost", marginal_cost: "Marginal cost" },
			field: "p_nom",
		},
	])(
		"a table pasted with a $header header fills $field, as an import would",
		async ({ header, names, field }) => {
			// Arrange
			arrange();
			const generators = DESCRIPTIONS.generators as ComponentTypeDescription;
			server.use(
				describeGenerators({
					...generators,
					fields: generators.fields.map((each) => ({
						...each,
						display_name: names[each.name] ?? each.display_name,
					})),
				}),
			);
			await renderComponentGrid();
			const sheet = await openSheet();
			await userEvent.clear(sheet.getByRole("textbox", { name: "Name" }));

			// Act
			await userEvent.paste(
				`name\tbus\t${header}\nG1\tES2\t100\nG2\tES2\t250\n`,
			);
			await submit(sheet, 2);

			// Assert
			await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
			expect(storedDraft().entries).toEqual([
				{
					op: "create",
					type: "generators",
					name: "G1",
					body: { bus: "ES2", [field]: 100 },
				},
				{
					op: "create",
					type: "generators",
					name: "G2",
					body: { bus: "ES2", [field]: 250 },
				},
			]);
		},
	);

	test.each(["bus2", "Bus2"])(
		"a table pasted with a %s header fills a port the grid has no column for",
		async (header) => {
			// Arrange
			arrange();
			server.use(
				describeGenerators({
					...(DESCRIPTIONS.generators as ComponentTypeDescription),
					port_families: [
						portFamily("bus", "bus", { references: fieldReference("Bus") }),
					],
				}),
			);
			await renderComponentGrid();
			const sheet = await openSheet();
			await userEvent.clear(sheet.getByRole("textbox", { name: "Name" }));

			// Act
			await userEvent.paste(`name\tbus\t${header}\nG1\tES1\tES2\n`);
			await userEvent.click(
				sheet.getByRole("button", { name: "Add to draft" }),
			);

			// Assert
			await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
			expect(storedDraft().entries).toEqual([
				{
					op: "create",
					type: "generators",
					name: "G1",
					body: { bus: "ES1", bus2: "ES2" },
				},
			]);
		},
	);

	test("a pasted port column with no values adds no field and leaves the others folded", async () => {
		// Arrange
		arrange();
		server.use(
			describeGenerators({
				...(DESCRIPTIONS.generators as ComponentTypeDescription),
				port_families: [
					portFamily("bus", "bus", { references: fieldReference("Bus") }),
				],
			}),
		);
		await renderComponentGrid();
		const sheet = await openSheet();
		await userEvent.clear(sheet.getByRole("textbox", { name: "Name" }));

		// Act
		await userEvent.paste("name\tbus\tbus2\nG1\tES1\t\n");

		// Assert
		expect(sheet.queryByText("Bus 2", { selector: "label" })).toBeNull();
		expect(sheet.getByRole("button", { name: /^Show all/ })).toBeVisible();
	});

	test("a pasted port that the grid's fields then gain is shown once", async () => {
		// Arrange
		arrange();
		server.use(
			describeGenerators({
				...(DESCRIPTIONS.generators as ComponentTypeDescription),
				port_families: [
					portFamily("bus", "bus", { references: fieldReference("Bus") }),
				],
			}),
		);
		await renderComponentGrid();
		const sheet = await openSheet();
		await userEvent.clear(sheet.getByRole("textbox", { name: "Name" }));
		await userEvent.paste("name\tbus\tbus2\nG1\tES1\tES2\n");
		await sheet.findByRole("combobox", { name: "Bus 2" });

		// Act
		storeDraftFromAnotherTab([
			{
				op: "create",
				type: "generators",
				name: "G9",
				body: { bus: "ES1", bus2: "ES2" },
			},
		]);

		// Assert
		await screen.findByTestId(gridTestId.rowNode("G9"));
		expect(sheet.getAllByText("Bus 2", { selector: "label" })).toHaveLength(1);
	});

	test("a table pasted into a name shows an otherwise hidden field it fills", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await openSheet();
		await userEvent.clear(sheet.getByRole("textbox", { name: "Name" }));

		// Act
		await userEvent.paste("name\tmarginal_cost\nG1\t7\n");

		// Assert
		expect(sheet.getByRole("textbox", { name: "Marginal Cost" })).toHaveValue(
			"7",
		);
		expect(sheet.queryByRole("button", { name: /^Show all/ })).toBeNull();
	});

	test("a pasted column with no values leaves what was typed in its field", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await openSheet();
		await userEvent.click(sheet.getByRole("button", { name: /^Show all/ }));
		await typeInto(sheet, "Marginal Cost", "55");
		await userEvent.clear(sheet.getByRole("textbox", { name: "Name" }));

		// Act
		await userEvent.paste("name\tmarginal_cost\nG1\t\nG2\t\n");

		// Assert
		expect(sheet.getByRole("textbox", { name: "Marginal Cost" })).toHaveValue(
			"55",
		);
	});

	test("separate bool and reference fields use their own controls, named for each name", async () => {
		// Arrange
		arrange();
		server.use(
			http.get("*/frameworks/:framework/component-types/generators", () =>
				HttpResponse.json(
					componentTypeDescription("Generator", "generators", {
						fields: [
							field("bus", {
								display_name: "Bus",
								value_type: "string",
								required: true,
								references: fieldReference("Bus"),
							}),
							field("committable", {
								display_name: "Committable",
								value_type: "bool",
								default: false,
								default_rank: 1,
							}),
						],
					}),
				),
			),
		);
		await renderComponentGrid();
		const sheet = await sheetWithNames(["G1", "G2"]);
		await separate(sheet, "Bus");
		await separate(sheet, "Committable");

		// Act
		await pick(sheet, "Bus for G1", "ES1");
		await pick(sheet, "Bus for G2", "ES2");
		await userEvent.click(
			sheet.getByRole("checkbox", { name: "Committable for G2, default" }),
		);
		await submit(sheet, 2);

		// Assert
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(
			storedDraft().entries.map((entry: { body: unknown }) => entry.body),
		).toEqual([{ bus: "ES1" }, { bus: "ES2", committable: true }]);
	});

	test("Single value reverts the field to the first name's value, with no prompt", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await sheetWithNames(["G1", "G2"]);
		await pick(sheet, "Bus", "ES1");
		await separate(sheet, "P Nom");
		await typeInto(sheet, "P Nom for G1", "100");
		await typeInto(sheet, "P Nom for G2", "250");

		// Act
		await userEvent.click(
			sheet.getByRole("button", { name: "Single value for P Nom" }),
		);

		// Assert
		expect(screen.queryByRole("alertdialog")).toBeNull();
		expect(sheet.getByRole("textbox", { name: "P Nom" })).toHaveValue("100");
		expect(
			sheet.getByRole("button", { name: "Separate values for P Nom" }),
		).toHaveFocus();
		await submit(sheet, 2);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(
			storedDraft().entries.map((entry: { body: unknown }) => entry.body),
		).toEqual([
			{ bus: "ES1", p_nom: 100 },
			{ bus: "ES1", p_nom: 100 },
		]);
	});

	test("a shared required field is checked once, and a separate one on each name with the error on that name's input", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await sheetWithNames(["G1", "G2", "G3"]);
		await submit(sheet, 3);
		const shared = sheet.getAllByText("Bus is required.");
		await separate(sheet, "Bus");
		await pick(sheet, "Bus for G1", "ES1");

		// Act
		await submit(sheet, 3);

		// Assert
		expect(shared).toHaveLength(1);
		expect(
			sheet.getByRole("combobox", { name: "Bus for G1" }),
		).not.toHaveAttribute("aria-invalid", "true");
		expect(
			sheet.getByRole("combobox", { name: "Bus for G2" }),
		).toHaveAccessibleDescription("Bus is required.");
		expect(
			sheet.getByRole("combobox", { name: "Bus for G3" }),
		).toHaveAccessibleDescription("Bus is required.");
		expect(storedDraft()).toBeNull();
	});

	test("a separate value that does not parse refuses the add, with the error on that name's input", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await sheetWithNames(["G1", "G2"]);
		await pick(sheet, "Bus", "ES1");
		await separate(sheet, "P Nom");
		await typeInto(sheet, "P Nom for G2", "lots");

		// Act
		await submit(sheet, 2);

		// Assert
		expect(
			sheet.getByRole("textbox", { name: "P Nom for G1" }),
		).not.toHaveAttribute("aria-invalid", "true");
		expect(
			sheet.getByRole("textbox", { name: "P Nom for G2" }),
		).toHaveAccessibleDescription("Enter a number.");
		expect(storedDraft()).toBeNull();
	});

	test("a reference warning shows on the name whose value names nothing", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await sheetWithNames(["G1", "G2"]);
		await separate(sheet, "Carrier");

		// Act
		await userEvent.click(
			sheet.getByRole("combobox", { name: "Carrier for G2" }),
		);
		await userEvent.type(
			await screen.findByRole("combobox", { name: "Find a name for Carrier" }),
			"battery",
		);
		await userEvent.click(
			await screen.findByRole("option", { name: "Use “battery”" }),
		);

		// Assert
		expect(
			sheet.getByRole("combobox", { name: "Carrier for G2" }),
		).toHaveAccessibleDescription(
			"No carrier named battery — saving will warn, not refuse.",
		);
		expect(
			sheet.getByRole("combobox", { name: "Carrier for G1" }),
		).not.toHaveAccessibleDescription();
	});

	test("a new name copies the separate values of the name above it", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await sheetWithNames(["G1", "G2"]);
		await separate(sheet, "P Nom");
		await typeInto(sheet, "P Nom for G1", "100");
		await typeInto(sheet, "P Nom for G2", "250");

		// Act
		await userEvent.click(
			sheet.getByRole("button", { name: "Add another name" }),
		);

		// Assert
		expect(valuesOf(sheet, "P Nom", ["G1", "G2", "G3"])).toEqual([
			"100",
			"250",
			"250",
		]);
	});

	test("removing names down to one returns the plain sheet, keeping the remaining name's value", async () => {
		// Arrange
		arrange();
		await renderComponentGrid();
		const sheet = await sheetWithNames(["G1", "G2"]);
		await separate(sheet, "P Nom");
		await typeInto(sheet, "P Nom for G1", "100");
		await typeInto(sheet, "P Nom for G2", "250");

		// Act
		await userEvent.click(sheet.getByRole("button", { name: "Remove name 1" }));

		// Assert
		expect(sheet.getByRole("textbox", { name: "P Nom" })).toHaveValue("250");
		expect(
			sheet.queryByRole("button", { name: /^(Separate|Single) value/ }),
		).toBeNull();
	});
});

function useCommitmentGenerator() {
	server.use(
		http.get("*/frameworks/:framework/component-types/generators", () =>
			HttpResponse.json(
				componentTypeDescription("Generator", "generators", {
					fields: [
						field("bus", {
							display_name: "Bus",
							value_type: "string",
							required: true,
							references: fieldReference("Bus"),
						}),
						field("p_nom", { display_name: "P Nom", default_rank: 1 }),
						field("committable", {
							display_name: "Committable",
							value_type: "bool",
							default: false,
							group: "unit_commitment",
						}),
						field("start_up_cost", {
							display_name: "Start Up Cost",
							default: 0,
							group: "unit_commitment",
						}),
						field("ramp_limit_up", {
							display_name: "Ramp Limit Up",
							group: "operation",
						}),
						field("ramp_limit_down", {
							display_name: "Ramp Limit Down",
							group: "operation",
						}),
					],
				}),
			),
		),
	);
}

test("a separate Committable ticked for one name reveals the unit commitment section", async () => {
	// Arrange
	arrange();
	useCommitmentGenerator();
	await renderComponentGrid();
	const sheet = await openSheet();
	await typeInto(sheet, "Name", "G1");
	await userEvent.click(
		sheet.getByRole("button", { name: "Add another name" }),
	);
	await typeInto(sheet, "Name 2", "G2");
	await userEvent.click(
		sheet.getByRole("button", { name: "Separate values for Committable" }),
	);

	// Act
	await userEvent.click(
		sheet.getByRole("checkbox", { name: "Committable for G2, default" }),
	);

	// Assert
	const section = within(
		await sheet.findByRole("region", { name: "Unit commitment" }),
	);
	expect(section.getByRole("textbox", { name: "Start Up Cost" })).toBeVisible();
});

test("Committable is a common field, and ticking it reveals the unit commitment section, while the ramp limits stay under Show all fields", async () => {
	// Arrange
	arrange();
	useCommitmentGenerator();
	await renderComponentGrid();

	// Act
	const sheet = await openSheet();

	// Assert
	const common = within(sheet.getByRole("region", { name: "Common fields" }));
	const committable = common.getByRole("checkbox", { name: /^Committable/ });
	expect(sheet.queryByRole("region", { name: "Unit commitment" })).toBeNull();

	// Act
	await userEvent.click(committable);

	// Assert
	const section = within(
		await sheet.findByRole("region", { name: "Unit commitment" }),
	);
	expect(section.getByRole("textbox", { name: "Start Up Cost" })).toBeVisible();
	expect(section.queryAllByRole("textbox", { name: /^Ramp Limit/ })).toEqual(
		[],
	);

	// Act
	await userEvent.click(committable);
	await userEvent.click(sheet.getByRole("button", { name: /^Show all/ }));

	// Assert
	expect(sheet.queryByRole("region", { name: "Unit commitment" })).toBeNull();
	const other = within(sheet.getByRole("region", { name: "Other fields" }));
	for (const name of ["Ramp Limit Up", "Ramp Limit Down"]) {
		expect(other.getByRole("textbox", { name })).toBeVisible();
	}
});
