import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, expect, test, vi } from "vitest";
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
	within,
} from "@/test/render";

const KEY = draftKey("gb", "zonal");

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("carrier", { value_type: "string", rank: 2 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
	field("p_nom_extendable", {
		group: "capacity",
		value_type: "bool",
		default: false,
		rank: 4,
	}),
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
		p_nom_extendable: true,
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
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| { entries: unknown[] }
		| undefined;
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

async function rightClick(row: string, column: string) {
	const user = userEvent.setup();
	await user.pointer({ keys: "[MouseRight]", target: cell(row, column) });
	return within(await screen.findByRole("menu"));
}

test("a paste writes down from the focused cell, and one past the last row adds no rows", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "p_nom"));

	// Act
	await user.paste("1\n2\n3");

	// Assert
	const draft = await stored();
	expect(draft).toMatchObject({
		entries: [
			update("Z2 wind", { p_nom: 1 }, { p_nom: 900 }),
			update("Z3 solar", { p_nom: 2 }, { p_nom: 300 }),
		],
	});
	expect(draft?.entries).toHaveLength(2);
	expect(await screen.findByText("Pasted into 2 cells")).toBeVisible();
	expect(
		screen.getByText("1 pasted cell past the last row left out."),
	).toBeVisible();
	expect(screen.getAllByRole("row")).toHaveLength(2 + GENERATORS.length);
});

test("one value pasted on a range fills it, and one Undo takes the paste back", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
	await user.paste("5");
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom: 5 }, { p_nom: 1600 }),
			update("Z2 wind", { p_nom: 5 }, { p_nom: 900 }),
			update("Z3 solar", { p_nom: 5 }, { p_nom: 300 }),
		],
	});

	// Act
	await user.keyboard("{Control>}z{/Control}");

	// Assert
	expect(await stored()).toBeUndefined();
});

test("the range's menu offers its actions in order", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");
	await user.paste("5");

	// Act
	const menu = await rightClick("Z2 wind", "p_nom");

	// Assert
	expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(
		[
			"CopyCtrl+C",
			"PasteCtrl+V",
			"ClearDelete",
			"Fill downCtrl+D",
			"Set selected cells…",
			"TickSpace",
			"Untick",
			"Revert 2 cells",
		],
	);
});

test("Revert takes the range's changes out of the draft", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await user.paste("5");
	await stored();
	const menu = await rightClick("Z1 gas", "p_nom");

	// Act
	await user.click(menu.getByRole("menuitem", { name: "Revert 2 cells" }));

	// Assert
	expect(await stored()).toBeUndefined();
	await waitFor(() =>
		expect(cell("Z2 wind", "p_nom")).toHaveTextContent("900"),
	);
});

test("the menu's Paste reads the clipboard", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await navigator.clipboard.writeText("8");
	const menu = await rightClick("Z1 gas", "p_nom");

	// Act
	await user.click(menu.getByRole("menuitem", { name: /^Paste/ }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 8 }, { p_nom: 1600 })],
	});
});

test("the menu's Paste says so when the browser will not read the clipboard", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	vi.spyOn(navigator.clipboard, "readText").mockRejectedValue(
		new DOMException("Denied", "NotAllowedError"),
	);
	const menu = await rightClick("Z1 gas", "p_nom");

	// Act
	await user.click(menu.getByRole("menuitem", { name: /^Paste/ }));

	// Assert
	expect(
		await screen.findByText(
			"Couldn't read the clipboard. Use Ctrl/⌘V to paste.",
		),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("Set selected cells… writes one value into every cell of the range", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
	const menu = await rightClick("Z2 wind", "p_nom");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);

	// Act
	await user.type(dialog.getByRole("textbox", { name: "Value" }), "12");
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom: 12 }, { p_nom: 1600 }),
			update("Z2 wind", { p_nom: 12 }, { p_nom: 900 }),
			update("Z3 solar", { p_nom: 12 }, { p_nom: 300 }),
		],
	});
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Set selected cells" }),
		).toBeNull(),
	);
});

test("Space on a true/false range ticks every cell, and Untick clears them", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom_extendable"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{ArrowLeft}{/Shift}");

	// Act
	await user.keyboard(" ");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom_extendable: true }, { p_nom_extendable: null }),
			update(
				"Z3 solar",
				{ p_nom_extendable: true },
				{ p_nom_extendable: null },
			),
		],
	});

	// Act
	const menu = await rightClick("Z2 wind", "p_nom_extendable");
	await user.click(menu.getByRole("menuitem", { name: "Untick" }));

	// Assert
	const draft = await stored();
	expect(draft?.entries).toContainEqual(
		update("Z2 wind", { p_nom_extendable: false }, { p_nom_extendable: true }),
	);
	expect(draft?.entries).toHaveLength(3);
	expect(cell("Z1 gas", "p_nom")).toHaveTextContent("1,600");
});

test("Tick waits for a true/false column in the range", async () => {
	// Arrange
	await open();

	// Act
	const menu = await rightClick("Z1 gas", "p_nom");

	// Assert
	expect(menu.getByRole("menuitem", { name: /^Tick/ })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
	expect(menu.queryByRole("menuitem", { name: /^Revert/ })).toBeNull();
});

test("an earlier version's menu only copies", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		versionRows: { generators: GENERATORS },
	});
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3/components/generators`,
	});
	await screen.findByTestId(
		gridTestId.cell("Z1 gas", "name"),
		{},
		{ timeout: 5000 },
	);

	// Act
	const menu = await rightClick("Z1 gas", "p_nom");

	// Assert
	expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(
		["CopyCtrl+C"],
	);
});
