import type {
	ComponentBody,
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

const BUSES = [
	{ component_type: "Bus", name: "Z1", v_nom: 400 },
	{ component_type: "Bus", name: "Z2", v_nom: 400 },
	{ component_type: "Bus", name: "Z3", v_nom: 275 },
] as ComponentBody[];

const BUS_FIELDS: FieldDescription[] = [
	field("v_nom", { unit: "kV", default: 1, rank: 1 }),
];

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { buses: BUS_FIELDS },
		rows: { buses: BUSES },
		referencedBy: {
			buses: [
				{ component_type: "Generator", field: "bus", pattern: null },
				{ component_type: "Link", field: "bus", pattern: "^bus\\d+$" },
			],
		},
	});
});

async function open() {
	const rendered = await renderWithRouter({
		initialLocation: `${NETWORK}/components/buses`,
	});
	await screen.findByTestId(
		gridTestId.cell("Z1", "name"),
		{},
		{ timeout: 5000 },
	);
	return rendered;
}

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

const marked = (row: string, column: string) =>
	cell(row, column).querySelector("[data-drafted]") !== null;

async function rename(row: string, to: string) {
	await userEvent.dblClick(cell(row, "name"));
	const input = await screen.findByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, `${to}{Enter}`);
}

async function stored() {
	await act(() => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY);
}

const renamed = (from: string, to: string) => ({
	op: "update",
	type: "buses",
	name: from,
	patch: { name: to },
	before: { name: from },
});

test("renaming a component shows the new name and marks it as changed", async () => {
	// Arrange
	await open();

	// Act
	await rename("Z3", "Z9");

	// Assert
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));
	expect(marked("Z3", "name")).toBe(true);
	expect(
		within(cell("Z3", "name")).getByTitle("Draft · saved value Z3"),
	).toBeVisible();
	expect(marked("Z1", "name")).toBe(false);
	expect(await stored()).toMatchObject({ entries: [renamed("Z3", "Z9")] });
});

test("a rename changes the references to it in the draft's other entries", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { bus: "Z3" },
				before: { bus: "Z1" },
			},
			{
				op: "create",
				type: "generators",
				name: "Z3 solar",
				body: { bus: "Z3", carrier: "Z3" },
			},
			{
				op: "create",
				type: "links",
				name: "Z2-Z3",
				body: { bus0: "Z2", bus1: "Z3" },
			},
		],
		series: {},
	});
	await open();

	// Act
	await rename("Z3", "Z9");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{ op: "update", name: "Z1 gas", patch: { bus: "Z9" } },
			{ op: "create", name: "Z3 solar", body: { bus: "Z9", carrier: "Z3" } },
			{ op: "create", name: "Z2-Z3", body: { bus0: "Z2", bus1: "Z9" } },
			renamed("Z3", "Z9"),
		],
	});
});

test("a reference back to its saved value leaves the draft", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { bus: "Z3" },
				before: { bus: "Z9" },
			},
		],
		series: {},
	});
	await open();

	// Act
	await rename("Z3", "Z9");

	// Assert
	expect(await stored()).toMatchObject({ entries: [renamed("Z3", "Z9")] });
});

test("a rename survives a reload", async () => {
	// Arrange
	const first = await open();
	await rename("Z3", "Z9");
	await stored();
	first.unmount();
	forgetLoadedDrafts();

	// Act
	await open();

	// Assert
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));
	expect(marked("Z3", "name")).toBe(true);
});

test("Undo takes a rename back", async () => {
	// Arrange
	await open();
	await rename("Z3", "Z9");
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z3"));
	expect(marked("Z3", "name")).toBe(false);
	expect(await stored()).toBeUndefined();
});

test("a renamed name's Revert puts the saved name back", async () => {
	// Arrange
	await open();
	await rename("Z3", "Z9");

	// Act
	await userEvent.click(
		within(cell("Z3", "name")).getByRole("button", { name: "Revert Name" }),
	);

	// Assert
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z3"));
	expect(await stored()).toBeUndefined();
});

test("a renamed name's Revert takes the references to it back too", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { bus: "Z3" },
				before: { bus: "Z1" },
			},
		],
		series: {},
	});
	await open();
	await rename("Z3", "Z9");
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z9"));

	// Act
	await userEvent.click(
		within(cell("Z3", "name")).getByRole("button", { name: "Revert Name" }),
	);

	// Assert
	await waitFor(() => expect(cell("Z3", "name")).toHaveTextContent("Z3"));
	expect(await stored()).toMatchObject({
		entries: [{ op: "update", name: "Z1 gas", patch: { bus: "Z3" } }],
	});
});

test("a name already in use is refused with its reason", async () => {
	// Arrange
	await open();

	// Act
	await rename("Z3", "Z2");

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"Z2 is already in use.",
	);
	expect(await stored()).toBeUndefined();
});

test("a name another rename gave up stays taken until the save", async () => {
	// Arrange
	await open();
	await rename("Z3", "Z9");

	// Act
	await rename("Z1", "Z3");

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"Z3 is already in use.",
	);
});

test("an empty name is refused with its reason", async () => {
	// Arrange
	await open();

	// Act
	await rename("Z3", " ");

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"A name is required.",
	);
	expect(await stored()).toBeUndefined();
});
