import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { storedInIndexedDb } from "@/test/indexed-db";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
} from "@/test/render";

const KEY = draftKey("gb", "zonal");

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("carrier", { value_type: "string", rank: 2 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
	field("p_max_pu", { group: "operation", default: 1, series: "optional" }),
];

const GENERATORS = [
	{ component_type: "Generator", name: "Z1 gas", bus: "Z1", p_nom: 1600 },
	{
		component_type: "Generator",
		name: "Z2 wind",
		bus: "Z2",
		carrier: "wind",
		p_nom: 900,
	},
	{ component_type: "Generator", name: "Z3 solar", bus: "Z3", p_nom: 300 },
] as ComponentBody[];

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": 24 } } },
	});
});

async function open() {
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(
		gridTestId.cell("Z1 gas", "name"),
		{},
		{ timeout: 5000 },
	);
}

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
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

test("Delete clears a range into the draft, and one Undo takes the whole clear back", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{ArrowRight}{/Shift}");

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom: null }, { p_nom: 1600 }),
			update(
				"Z2 wind",
				{ carrier: null, p_nom: null },
				{
					carrier: "wind",
					p_nom: 900,
				},
			),
			update("Z3 solar", { p_nom: null }, { p_nom: 300 }),
		],
	});
	await waitFor(() => expect(cell("Z2 wind", "p_nom")).toHaveTextContent("0"));

	// Act
	await user.keyboard("{Control>}z{/Control}");

	// Assert
	expect(await stored()).toBeUndefined();
	await waitFor(() =>
		expect(cell("Z2 wind", "p_nom")).toHaveTextContent("900"),
	);
	expect(cell("Z2 wind", "carrier")).toHaveTextContent("wind");
});

test("Fill down writes the range's top row into the rows below it", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z2 wind", { p_nom: 1600 }, { p_nom: 900 }),
			update("Z3 solar", { p_nom: 1600 }, { p_nom: 300 }),
		],
	});
	await waitFor(() =>
		expect(cell("Z3 solar", "p_nom")).toHaveTextContent("1,600"),
	);
	expect(await screen.findByText("Filled 2 cells")).toBeVisible();
});

test("a range write skips a series cell, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_max_pu"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await screen.findByText("1 cell not written")).toBeVisible();
	expect(screen.getByText("P max pu is a series")).toBeVisible();
	expect(await stored()).toBeUndefined();
	expect(cell("Z2 wind", "p_max_pu")).toHaveTextContent("Series · 24 steps");
});

test("Delete leaves a required cell as it was", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(await screen.findByText("1 cell not written")).toBeVisible();
	expect(screen.getByText("Bus is required")).toBeVisible();
	expect(await stored()).toBeUndefined();
	expect(cell("Z1 gas", "bus")).toHaveTextContent("Z1");
});

test("Copy puts the range on the clipboard as tab-separated text", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");

	// Act
	await user.keyboard("{Control>}c{/Control}");

	// Assert
	await waitFor(async () =>
		expect(await navigator.clipboard.readText()).toBe("\t1600\nwind\t900"),
	);
	expect(await screen.findByText("Copied 4 cells")).toBeVisible();
});

test("Copy with headers puts the column names above the cells", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "carrier"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");

	// Act
	await user.keyboard("{Control>}{Shift>}c{/Shift}{/Control}");

	// Assert
	await waitFor(async () =>
		expect(await navigator.clipboard.readText()).toBe(
			"carrier\tp_nom\nwind\t900",
		),
	);
});

test("Escape ends the range, and Delete then clears only the focused cell", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await user.keyboard("{Escape}");

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: null }, { p_nom: 1600 })],
	});
});

test("an earlier version clears nothing", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		versionRows: { generators: GENERATORS },
	});
	const user = userEvent.setup();
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3/components/generators`,
	});
	await screen.findByTestId(
		gridTestId.cell("Z1 gas", "name"),
		{},
		{ timeout: 5000 },
	);
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Delete}");
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await stored()).toBeUndefined();
	expect(cell("Z2 wind", "p_nom")).toHaveTextContent("900");
});
