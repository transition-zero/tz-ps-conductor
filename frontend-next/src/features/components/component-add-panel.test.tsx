import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { useAddWay } from "@/features/components/use-add-way";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	forgetLoadedDrafts,
} from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { storedInIndexedDb } from "@/test/indexed-db";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";

const KEY = draftKey("gb", "zonal");

const BUS_REFERENCE: FieldDescription["references"] = {
	kind: "component",
	component_types: ["Bus"],
	type_from_field: null,
	component_type: null,
	strength: "required",
	also_catalogue: false,
};

const FIELDS: FieldDescription[] = [
	{
		...field("bus", { value_type: "string", required: true, rank: 1 }),
		references: BUS_REFERENCE,
	},
	field("carrier", { value_type: "string", rank: 2 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
	field("efficiency", { group: "operation", default: 1 }),
	field("p_max_pu", { group: "operation", default: 1, series: "optional" }),
];

const CONSTRAINT_FIELDS: FieldDescription[] = [
	field("type", { value_type: "string", default: "primary_energy", rank: 1 }),
	field("sense", { value_type: "string", default: "==", rank: 2 }),
	field("constant", { default: 0, rank: 3 }),
];

const GENERATORS = [
	{ component_type: "Generator", name: "Z1 gas", bus: "Z1", p_nom: 1600 },
	{ component_type: "Generator", name: "Z2 wind", bus: "Z2", p_nom: 900 },
] as ComponentBody[];

const BUSES = [
	{ component_type: "Bus", name: "Z1" },
	{ component_type: "Bus", name: "Z2" },
] as ComponentBody[];

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS, global_constraints: CONSTRAINT_FIELDS },
		rows: { generators: GENERATORS, buses: BUSES, global_constraints: [] },
		series: { generators: { p_max_pu: { "Z1 gas": 24 } } },
	});
});

async function open(path = `${NETWORK}/components/generators`) {
	const rendered = await renderWithRouter({ initialLocation: path });
	await screen.findByTestId(
		gridTestId.cell("Z1 gas", "name"),
		{},
		{ timeout: 5000 },
	);
	return rendered;
}

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

async function stored() {
	await act(() => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY);
}

async function openPanel() {
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add generators" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Add in a panel…" }),
	);
	return within(await screen.findByRole("form", { name: "Add generators" }));
}

async function setText(
	panel: ReturnType<typeof within>,
	label: string,
	text: string,
) {
	const input = panel.getByLabelText(label, { exact: false });
	await userEvent.clear(input);
	await userEvent.type(input, text);
}

async function pickBus(panel: ReturnType<typeof within>, bus: string) {
	const input = panel.getByRole("combobox", { name: /^Bus/ });
	await userEvent.clear(input);
	await userEvent.type(input, bus);
	await userEvent.keyboard("{Escape}");
}

const create = (name: string, body: object) => ({
	op: "create",
	type: "generators",
	name,
	body,
});

test("Add in a panel… adds each name to the draft with the fields it shares", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	expect(panel.getByLabelText("Names", { exact: false })).toHaveValue(
		"New generator 1",
	);

	// Act
	await setText(panel, "Names", "G1{Enter}G2");
	await pickBus(panel, "Z1");
	await setText(panel, "P nom", "50");
	await userEvent.click(
		panel.getByRole("button", { name: "Add 2 generators to draft" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			create("G1", { bus: "Z1", p_nom: 50 }),
			create("G2", { bus: "Z1", p_nom: 50 }),
		],
	});
	expect(
		await screen.findByText("Added 2 generators to your draft."),
	).toBeVisible();
	expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull();
	await waitFor(() => expect(cell("G1", "bus")).toHaveTextContent("Z1"));
});

test("one Undo takes back everything the panel added", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await setText(panel, "Names", "G1{Enter}G2");
	await pickBus(panel, "Z1");
	await userEvent.click(
		panel.getByRole("button", { name: "Add 2 generators to draft" }),
	);
	await screen.findByTestId(gridTestId.cell("G2", "name"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	expect(await stored()).toBeUndefined();
});

test("a required field left empty keeps the panel open with its reason", async () => {
	// Arrange
	await open();
	const panel = await openPanel();

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(panel.getByText("Bus is required.")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a name in use, or listed twice, is refused", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");

	// Act
	await setText(panel, "Names", "Z1 gas{Enter}G1{Enter}G1");
	await userEvent.click(
		panel.getByRole("button", { name: "Add 3 generators to draft" }),
	);

	// Assert
	expect(panel.getByText("Z1 gas is already in use.")).toBeVisible();
	expect(panel.getByText("G1 is listed twice.")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("required fields come first, and More fields… shows the rest", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	expect(panel.queryByLabelText("Efficiency", { exact: false })).toBeNull();
	expect(
		panel.getByText("Bus").compareDocumentPosition(panel.getByText("Carrier")),
	).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "More fields…" }));

	// Assert
	expect(panel.getByLabelText("Efficiency", { exact: false })).toBeVisible();
});

test("?add opens the panel, and closing it takes ?add off the address", async () => {
	// Arrange
	const { router } = await open(`${NETWORK}/components/generators?add=true`);
	const panel = within(
		await screen.findByRole("form", { name: "Add generators" }),
	);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Cancel" }));

	// Assert
	expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull();
	await waitFor(() =>
		expect(router.state.location.search).not.toHaveProperty("add"),
	);
});

test("closing a panel with input asks first", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await setText(panel, "P nom", "50");

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Close" }));

	// Assert
	const ask = await screen.findByRole("dialog", {
		name: "Discard your input?",
	});
	await userEvent.click(within(ask).getByRole("button", { name: "Discard" }));
	expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull();
});

test("the main click repeats the way this browser last added, after a reload", async () => {
	// Arrange
	const first = await open();
	const panel = await openPanel();
	await pickBus(panel, "Z1");
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));
	await waitFor(() =>
		expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull(),
	);
	first.unmount();
	forgetLoadedDrafts();
	const remembered = localStorage.getItem("conductor:add-way") ?? "";
	act(() => useAddWay.setState(useAddWay.getInitialState(), true));
	localStorage.setItem("conductor:add-way", remembered);
	await act(() => useAddWay.persist.rehydrate());
	await open();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	expect(
		await screen.findByRole("form", { name: "Add generators" }),
	).toBeVisible();
	expect(await stored()).toMatchObject({
		entries: [create("New generator 1", { bus: "Z1" })],
	});
});

test("Add a row from the menu makes the main click add a row again", async () => {
	// Arrange
	await open();
	const panel = await openPanel();
	await userEvent.click(panel.getByRole("button", { name: "Cancel" }));
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add generators" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Add a row" }),
	);
	await screen.findByTestId(gridTestId.cell("New generator 1", "name"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	await screen.findByTestId(gridTestId.cell("New generator 2", "name"));
	expect(screen.queryByRole("form", { name: "Add generators" })).toBeNull();
});

test("Duplicate in the selection bar opens the panel on the ticked row and adds its copy", async () => {
	// Arrange
	await open();
	await userEvent.click(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("Z1 gas")),
	);

	// Act
	await userEvent.click(
		within(screen.getByRole("toolbar", { name: "Selected" })).getByRole(
			"button",
			{ name: "Duplicate" },
		),
	);
	const panel = within(
		await screen.findByRole("form", { name: "Duplicate Z1 gas" }),
	);
	expect(panel.getByText("Series are not copied: P max pu.")).toBeVisible();
	expect(panel.getByLabelText("Names", { exact: false })).toHaveValue(
		"Z1 gas 2",
	);
	expect(panel.getByRole("combobox", { name: /^Bus/ })).toHaveValue("Z1");
	await userEvent.click(panel.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [create("Z1 gas 2", { bus: "Z1", p_nom: 1600 })],
	});
});

test("Duplicate in the bar waits for exactly one ticked row", async () => {
	// Arrange
	await open();
	const box = (row: string) =>
		screen.getByTestId(gridTestId.selectionColumnCheckbox(row));

	// Act
	await userEvent.click(box("Z1 gas"));
	await userEvent.click(box("Z2 wind"));

	// Assert
	expect(
		within(screen.getByRole("toolbar", { name: "Selected" })).getByRole(
			"button",
			{ name: "Duplicate" },
		),
	).toBeDisabled();
});

test("Edit… in the range menu opens the panel on the row and applies its changes", async () => {
	// Arrange
	await open();
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: cell("Z1 gas", "p_nom"),
	});
	const menu = within(await screen.findByRole("menu"));
	expect(menu.getByRole("menuitem", { name: "Duplicate…" })).toBeVisible();

	// Act
	await userEvent.click(menu.getByRole("menuitem", { name: "Edit…" }));
	const panel = within(
		await screen.findByRole("form", { name: "Edit Z1 gas" }),
	);
	expect(
		panel.getByText("Series are not edited here: P max pu."),
	).toBeVisible();
	await setText(panel, "P nom", "2000");
	await userEvent.click(panel.getByRole("button", { name: "Apply to draft" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { p_nom: 2000 },
				before: { p_nom: 1600 },
			},
		],
	});
	expect(screen.queryByRole("form", { name: "Edit Z1 gas" })).toBeNull();
});

test("Ctrl/⌘D on one row duplicates nothing", async () => {
	// Arrange
	await open();
	await userEvent.click(cell("Z1 gas", "p_nom"));

	// Act
	await userEvent.keyboard("{Control>}d{/Control}");
	await userEvent.keyboard("{Meta>}d{/Meta}");

	// Assert
	expect(screen.queryByRole("form", { name: /^Duplicate/ })).toBeNull();
	expect(await stored()).toBeUndefined();
});

test("a CO2 limit left at == warns that it holds emissions at the constant", async () => {
	// Arrange
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/global_constraints?add=true`,
	});

	// Act
	const panel = within(
		await screen.findByRole(
			"form",
			{ name: "Add global constraints" },
			{ timeout: 5000 },
		),
	);

	// Assert
	expect(
		panel.getByText(
			"With == the total is held at the constant; a cap needs <=.",
		),
	).toBeVisible();
	await setText(panel, "Sense", "<=");
	expect(
		panel.queryByText(
			"With == the total is held at the constant; a cap needs <=.",
		),
	).toBeNull();
});
