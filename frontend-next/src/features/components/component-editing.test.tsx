import type {
	ComponentBody,
	ComponentOutputs,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	forgetLoadedDrafts,
} from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";

const KEY = draftKey("gb", "zonal");

const FIELDS: FieldDescription[] = [
	{
		...field("bus", { value_type: "string", required: true, rank: 1 }),
		references: {
			kind: "component",
			component_types: ["Bus"],
			type_from_field: null,
			component_type: null,
			strength: null,
			also_catalogue: false,
		},
	},
	field("carrier", { value_type: "string", rank: 2 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
	field("p_nom_extendable", {
		group: "capacity",
		value_type: "bool",
		default: false,
		rank: 4,
	}),
	field("p_nom_opt", {
		group: "capacity",
		unit: "MW",
		default: 0,
		rank: 5,
		pairedInput: "p_nom",
	}),
	field("p_max_pu", { group: "operation", default: 1, series: "optional" }),
];

const GENERATORS = [
	{ component_type: "Generator", name: "Z1 gas", bus: "Z1", p_nom: 1600 },
	{ component_type: "Generator", name: "Z2 wind", bus: "Z2", p_nom: 900 },
] as ComponentBody[];

const BUSES = [
	{ component_type: "Bus", name: "Z1" },
	{ component_type: "Bus", name: "Z2" },
	{ component_type: "Bus", name: "Z3" },
] as ComponentBody[];

const SOLVED: ComponentOutputs = {
	status: "succeeded",
	values: { "Z1 gas": { p_nom_opt: 1700 }, "Z2 wind": { p_nom_opt: 950 } },
	series: {},
};

function setUp(outputs?: ComponentOutputs) {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS, buses: BUSES },
		series: { generators: { p_max_pu: { "Z2 wind": 24 } } },
		...(outputs && { outputs: { generators: outputs } }),
	});
}

beforeEach(() => {
	localStorage.clear();
	setUp();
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

// The design's corner mark on a cell the draft changes or a row it adds.
const marked = (row: string, column: string) =>
	cell(row, column).querySelector("[data-drafted]") !== null;

async function editCell(
	row: string,
	column: string,
	label: string,
	text: string,
) {
	await userEvent.dblClick(cell(row, column));
	const input = await screen.findByRole("textbox", { name: label });
	await userEvent.clear(input);
	await userEvent.type(input, `${text}{Enter}`);
}

async function stored() {
	await act(() => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY);
}

const update = (name: string, patch: object, before: object) => ({
	op: "update",
	type: "generators",
	name,
	patch,
	before,
});

test("an edit lands in the draft, survives a reload, and shows in the chip, the list and the cell", async () => {
	// Arrange
	const first = await open();
	await editCell("Z1 gas", "p_nom", "P nom", "2000");
	await stored();
	first.unmount();
	forgetLoadedDrafts();

	// Act
	await open();

	// Assert
	expect(await stored()).toMatchObject({
		baseVersion: "v7",
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
	});
	await waitFor(() =>
		expect(cell("Z1 gas", "p_nom")).toHaveTextContent("2,000"),
	);
	expect(
		within(cell("Z1 gas", "p_nom")).getByTitle("Draft · saved value 1,600"),
	).toBeVisible();
	expect(marked("Z1 gas", "p_nom")).toBe(true);
	expect(marked("Z2 wind", "p_nom")).toBe(false);
	expect(
		screen.getByRole("button", { name: /^Version 3, draft with 1 change/ }),
	).toBeVisible();
	const list = within(
		screen.getByRole("navigation", { name: "Component types" }),
	);
	expect(list.getByTitle("1 edited in your draft")).toHaveTextContent("1");
});

test("a value that does not parse stays in the editor with the reason", async () => {
	// Arrange
	await open();

	// Act
	await editCell("Z1 gas", "p_nom", "P nom", "lots");

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent("Enter a number.");
	expect(screen.getByRole("textbox", { name: "P nom" })).toHaveValue("lots");
	expect(await stored()).toBeUndefined();
});

test("Escape leaves the cell as it was", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z1 gas", "p_nom"));
	const input = await screen.findByRole("textbox", { name: "P nom" });
	await userEvent.clear(input);
	await userEvent.type(input, "5");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("textbox", { name: "P nom" })).toBeNull(),
	);
	expect(cell("Z1 gas", "p_nom")).toHaveTextContent("1,600");
	expect(await stored()).toBeUndefined();
});

test("editing a cell back to its saved value takes it out of the draft", async () => {
	// Arrange
	await open();
	await editCell("Z1 gas", "p_nom", "P nom", "2000");
	await stored();

	// Act
	await editCell("Z1 gas", "p_nom", "P nom", "1600");

	// Assert
	expect(await stored()).toBeUndefined();
	expect(marked("Z1 gas", "p_nom")).toBe(false);
});

test("an empty text cell resets the field to its default", async () => {
	// Arrange
	await open();

	// Act
	await editCell("Z1 gas", "p_nom", "P nom", " ");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: null }, { p_nom: 1600 })],
	});
	await waitFor(() => expect(cell("Z1 gas", "p_nom")).toHaveTextContent("0"));
});

test("a changed cell's Revert takes it out of the draft", async () => {
	// Arrange
	await open();
	await editCell("Z1 gas", "carrier", "Carrier", "coal");
	await stored();

	// Act
	await userEvent.click(
		within(cell("Z1 gas", "carrier")).getByRole("button", {
			name: "Revert Carrier",
		}),
	);

	// Assert
	expect(await stored()).toBeUndefined();
	await waitFor(() =>
		expect(cell("Z1 gas", "carrier")).not.toHaveTextContent("coal"),
	);
});

test("Undo takes back a cell edit", async () => {
	// Arrange
	await open();
	await editCell("Z1 gas", "p_nom", "P nom", "2000");
	await editCell("Z2 wind", "p_nom", "P nom", "1000");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
	});
	await waitFor(() =>
		expect(cell("Z2 wind", "p_nom")).toHaveTextContent("900"),
	);
});

test("a true/false cell flips with a click", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(
		within(cell("Z1 gas", "p_nom_extendable")).getByRole("switch", {
			name: "P nom extendable of Z1 gas",
		}),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom_extendable: true }, { p_nom_extendable: null }),
		],
	});
	expect(marked("Z1 gas", "p_nom_extendable")).toBe(true);
});

test("a reference cell picks from the names its target type holds", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z1 gas", "bus"));
	const picker = await screen.findByRole("combobox", { name: "Bus" });

	// Act
	await userEvent.clear(picker);
	await userEvent.type(picker, "Z3");
	await userEvent.click(await screen.findByRole("option", { name: "Z3" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { bus: "Z3" }, { bus: "Z1" })],
	});
	await waitFor(() => expect(cell("Z1 gas", "bus")).toHaveTextContent("Z3"));
});

test("a series cell reads its steps and opens no editor", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.dblClick(cell("Z2 wind", "p_max_pu"));

	// Assert
	expect(cell("Z2 wind", "p_max_pu")).toHaveTextContent("Series · 24 steps");
	expect(screen.queryByRole("textbox")).toBeNull();
});

test("an output cell opens no editor, and a drafted row's outputs are left out", async () => {
	// Arrange
	setUp(SOLVED);
	await open();
	await waitFor(() =>
		expect(cell("Z1 gas", "p_nom_opt")).toHaveTextContent("1,700"),
	);

	// Act
	await userEvent.dblClick(cell("Z2 wind", "p_nom_opt"));
	expect(screen.queryByRole("textbox")).toBeNull();
	await editCell("Z1 gas", "p_nom", "P nom", "2000");

	// Assert
	await waitFor(() =>
		expect(cell("Z1 gas", "p_nom_opt")).toHaveTextContent("—"),
	);
	expect(cell("Z2 wind", "p_nom_opt")).toHaveTextContent("950");
});

test("a component the draft adds shows as a marked row", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z3 solar",
				body: { bus: "Z3", p_nom: 300 },
			},
		],
		series: {},
	});

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(cell("Z3 solar", "p_nom")).toHaveTextContent("300"),
	);
	expect(marked("Z3 solar", "name")).toBe(true);
	expect(marked("Z1 gas", "name")).toBe(false);
});

test("an earlier version opens no editor", async () => {
	// Arrange
	setUp();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		versionRows: { generators: GENERATORS },
	});

	// Act
	await open(`${NETWORK}/versions/v3/components/generators`);
	await userEvent.dblClick(cell("Z1 gas", "p_nom"));

	// Assert
	expect(screen.queryByRole("textbox")).toBeNull();
	expect(
		within(cell("Z1 gas", "p_nom_extendable")).queryByRole("switch"),
	).toBeNull();
});
