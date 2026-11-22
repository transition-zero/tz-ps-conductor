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
	within,
} from "@/test/render";

const KEY = draftKey("gb", "zonal");

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("carrier", { value_type: "string", rank: 2 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
];

const GENERATORS = [
	{ component_type: "Generator", name: "Z1 gas", bus: "Z1", p_nom: 1600 },
	{ component_type: "Generator", name: "New generator 1", bus: "Z2" },
] as ComponentBody[];

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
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

const ADDED = {
	op: "create",
	type: "generators",
	name: "New generator 2",
	body: {},
};

test("the Add split's main click appends an empty row to the draft, focused on its name", async () => {
	// Arrange
	await open();
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"Z1",
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	expect(await stored()).toMatchObject({
		baseVersion: "v7",
		entries: [{ ...ADDED, id: expect.any(String) }],
	});
	expect(screen.getByRole("searchbox", { name: "Filter rows" })).toHaveValue(
		"",
	);
	await waitFor(() => expect(cell("New generator 2", "name")).toHaveFocus());
	expect(cell("New generator 2", "p_nom")).toHaveTextContent("0");
	expect(
		within(cell("New generator 2", "name")).getByText("Added in your draft"),
	).toBeInTheDocument();
});

test("one Undo takes back an added row", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));
	await screen.findByTestId(gridTestId.cell("New generator 2", "name"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("New generator 2", "name")),
		).toBeNull(),
	);
	expect(await stored()).toBeUndefined();
});

test("the Add menu offers Add a row, Add in a panel… and Import CSV…, and Add a row adds a row", async () => {
	// Arrange
	await open();
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add generators" }),
	);
	const menu = await screen.findByRole("menu");

	// Act
	const items = within(menu).getAllByRole("menuitem");
	await userEvent.click(
		within(menu).getByRole("menuitem", { name: "Add a row" }),
	);

	// Assert
	expect(items.map((item) => item.textContent)).toEqual([
		"Add a row",
		"Add in a panel…",
		"Import CSV…",
	]);
	expect(await stored()).toMatchObject({ entries: [ADDED] });
	await waitFor(() => expect(cell("New generator 2", "name")).toHaveFocus());
});

test("Import CSV… waits for its own rung", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add generators" }),
	);

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "Import CSV…" }),
	).toHaveAttribute("aria-disabled", "true");
});

test("a required field an added row leaves empty shows on its cell and blocks Save", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));
	await screen.findByTestId(gridTestId.cell("New generator 2", "name"));

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to save" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /Save version…/ }),
	);

	// Assert
	expect(
		within(cell("New generator 2", "bus")).getByText("Bus is required."),
	).toHaveClass("sr-only");
	expect(
		within(cell("Z1 gas", "bus")).queryByText("Bus is required."),
	).toBeNull();
	const dialog = await screen.findByRole("dialog", {
		name: "Save a new version",
	});
	const empty = within(dialog).getByRole("list", {
		name: "Required fields left empty",
	});
	expect(within(empty).getByText("New generator 2")).toBeVisible();
	expect(within(empty).getByText("bus: Bus is required.")).toBeVisible();
	expect(within(dialog).getByRole("button", { name: /^Save/ })).toBeDisabled();
});

test("filling the required field lets Save through", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));
	await screen.findByTestId(gridTestId.cell("New generator 2", "name"));
	await userEvent.dblClick(cell("New generator 2", "bus"));
	const input = await screen.findByRole("textbox", {
		name: "Bus of New generator 2",
	});
	await userEvent.type(input, "Z1{Enter}");
	await waitFor(() =>
		expect(cell("New generator 2", "bus")).toHaveTextContent("Z1"),
	);

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to save" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /Save version…/ }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Save a new version",
	});
	expect(
		within(dialog).queryByRole("list", { name: "Required fields left empty" }),
	).toBeNull();
	expect(within(dialog).getByRole("button", { name: /^Save/ })).toBeEnabled();
});

test("an earlier version offers no Add", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
	});

	// Act
	await open(`${NETWORK}/versions/v3/components/generators`);

	// Assert
	expect(screen.queryByRole("button", { name: "Add generator" })).toBeNull();
	expect(
		screen.queryByRole("button", { name: "More ways to add generators" }),
	).toBeNull();
});
