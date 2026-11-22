import type {
	ComponentBody,
	FieldDescription,
	FieldReference,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
import {
	act,
	createEvent,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";

const KEY = draftKey("gb", "zonal");

const reference = (
	componentType: string,
	strength: "required" | "advisory",
): FieldReference => ({
	kind: "component",
	component_types: [componentType],
	type_from_field: null,
	component_type: null,
	strength,
	also_catalogue: false,
});

const FIELDS: FieldDescription[] = [
	{
		...field("bus", { value_type: "string", required: true, rank: 1 }),
		references: reference("Bus", "required"),
	},
	{
		...field("carrier", { value_type: "string", rank: 2 }),
		references: reference("Carrier", "advisory"),
	},
	field("p_nom", { unit: "MW", default: 0, rank: 3 }),
	field("p_max_pu", { default: 1, series: "optional" }),
];

const generator = (name: string, body: Record<string, unknown>) =>
	({ component_type: "Generator", name, ...body }) as ComponentBody;

const GENERATORS = [
	generator("Z1 gas", { bus: "Z1", p_nom: 1600 }),
	generator("Z2 wind", { bus: "Z2", carrier: "wind", p_nom: 900 }),
	generator("Z3 solar", { bus: "Z3", p_nom: 300 }),
];

const named = (componentType: string, names: string[]) =>
	names.map(
		(name) => ({ component_type: componentType, name }) as ComponentBody,
	);

const CSV = [
	"name,bus,carrier,p_nom,p_max_pu,colour",
	"Z1 gas,Z1,gas,1800,,red",
	"Z2 wind,Z2,wind,900,0.5,blue",
	"New A,Z1,gas,500,,",
	"New C,Z2,wind,200,,",
].join("\n");

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: GENERATORS,
			buses: named("Bus", ["Z1", "Z2", "Z3"]),
			carriers: named("Carrier", ["gas", "wind"]),
		},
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

const csv = (text: string, name = "gen.csv") =>
	new File([text], name, { type: "text/csv" });

async function openImport() {
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add generators" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Import CSV…" }),
	);
	return within(
		await screen.findByRole("dialog", { name: "Import generators" }),
	);
}

async function upload(text: string, name?: string) {
	const dialog = await openImport();
	const input = document.querySelector<HTMLInputElement>('input[type="file"]');
	if (input === null) throw new Error("No file input");
	await userEvent.upload(input, csv(text, name));
	return dialog;
}

async function stored() {
	await act(() => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| { entries: { op: string; name: string }[] }
		| undefined;
}

const reasons = (dialog: ReturnType<typeof within>) =>
	[
		...dialog.getByRole("list", { name: "Problems" }).querySelectorAll("li"),
	].map((each) => each.textContent);

const previewRows = (dialog: ReturnType<typeof within>) =>
	dialog
		.getByRole("table", { name: "Rows to import" })
		.querySelectorAll("tbody tr");

test("Import plans what the file adds and changes, and skips a series cell", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(CSV);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"1 generator changed · 2 added",
	);
	expect(dialog.getByText("gen.csv")).toBeVisible();
	expect(dialog.getByText("4 rows · 6 columns")).toBeVisible();
	expect(
		dialog.getByText(
			"1 generator already matches · 1 generator in the table isn't in the file and stays as it is",
		),
	).toBeVisible();
	expect(
		dialog.getByText("colour matches no field and is ignored."),
	).toBeVisible();
	expect(
		dialog.getByText("p_max_pu: 1 series cell is left as it is."),
	).toBeVisible();
	expect(dialog.queryByRole("list", { name: "Problems" })).toBeNull();
	const rows = [...previewRows(dialog)].map((row) =>
		[...row.querySelectorAll("td")].map((each) => each.textContent),
	);
	expect(rows).toEqual([
		["Z1 gas", "Z1", "—gas", "1,6001,800"],
		["New ANew", "Z1", "gas", "500"],
		["New CNew", "Z2", "wind", "200"],
	]);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 3 generators" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { carrier: "gas", p_nom: 1800 },
				before: { carrier: null, p_nom: 1600 },
			},
			{
				op: "create",
				type: "generators",
				name: "New A",
				body: { bus: "Z1", carrier: "gas", p_nom: 500 },
			},
			{
				op: "create",
				type: "generators",
				name: "New C",
				body: { bus: "Z2", carrier: "wind", p_nom: 200 },
			},
		],
	});
	const toast = within(await screen.findByText("3 generators in your draft"))
		.getByText("3 generators in your draft")
		.closest('[data-slot="toast"]');
	expect(toast).toHaveTextContent("1 changed · 2 added");
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Import generators" }),
		).toBeNull(),
	);
	expect(
		await screen.findByTestId(gridTestId.cell("New A", "name")),
	).toBeVisible();
});

test("Undo import takes the whole import back", async () => {
	// Arrange
	await open();
	const dialog = await upload(CSV);
	await userEvent.click(
		await dialog.findByRole("button", { name: "Import 3 generators" }),
	);
	await screen.findByTestId(gridTestId.cell("New A", "name"));

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Undo import" }),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("New A", "name"))).toBeNull(),
	);
	expect((await stored())?.entries ?? []).toEqual([]);
});

test("a row naming a generator the draft deletes, or a cell that is not a number, is left out", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "generators",
				name: "Z3 solar",
				cascade: false,
				referrers: [],
			},
		],
		series: {},
	});
	await open();

	// Act
	const dialog = await upload(
		["name,p_nom", "Z3 solar,10", "Z1 gas,lots", "Z2 wind,950"].join("\n"),
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"1 generator changed",
	);
	expect(reasons(dialog)).toEqual([
		"1 row is deleted in your draftLeft out",
		"1 row has a p_nom that isn't a numberLeft out",
	]);
});

test("a file with no name column is refused, and Change takes another", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload("bus,p_nom\nZ1,5", "plain.csv");

	// Assert
	expect(await dialog.findByText("The file has no name column.")).toBeVisible();
	expect(dialog.getByRole("button", { name: "Import" })).toBeDisabled();

	// Act
	const input = document.querySelector<HTMLInputElement>('input[type="file"]');
	if (input === null) throw new Error("No file input");
	await userEvent.upload(input, csv("name,p_nom\nNew A,5\n"));

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"Nothing to import",
	);
	expect(reasons(dialog)).toEqual(["1 row has no busLeft out"]);
});

test("a file dropped on the dialog is read as one chosen, and two at once are refused", async () => {
	// Arrange
	await open();
	const dialog = await openImport();
	const target = screen.getByRole("dialog", { name: "Import generators" });

	// Act
	fireEvent.drop(target, {
		dataTransfer: { files: [csv(CSV), csv(CSV, "b.csv")], types: ["Files"] },
	});

	// Assert
	expect(await dialog.findByText("Drop one file at a time.")).toBeVisible();

	// Act
	const drop = createEvent.drop(target, {
		dataTransfer: { files: [csv(CSV)], types: ["Files"] },
	});
	fireEvent(target, drop);

	// Assert
	expect(drop.defaultPrevented).toBe(true);
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"1 generator changed · 2 added",
	);
});
