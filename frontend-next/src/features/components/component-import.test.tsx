import type {
	ComponentBody,
	FieldDescription,
	FieldReference,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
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

const downloads = captureDownloads();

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

function dropOnWindow(files: File[]) {
	const dataTransfer = { files, types: ["Files"], dropEffect: "none" };
	const over = createEvent.dragOver(document.body, { dataTransfer });
	fireEvent(document.body, over);
	const drop = createEvent.drop(document.body, { dataTransfer });
	fireEvent(document.body, drop);
	return { over, drop };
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

test("Skip leaves the generators already in the table as they are", async () => {
	// Arrange
	await open();
	const dialog = await upload(CSV);
	await dialog.findByRole("status");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Skip" }));

	// Assert
	expect(dialog.getByRole("status")).toHaveTextContent("2 added");
	expect(
		dialog.getByText(
			"1 generator already in the table skipped · 1 generator already matches · 1 generator in the table isn't in the file and stays as it is",
		),
	).toBeVisible();

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 generators" }),
	);

	// Assert
	const draft = await stored();
	expect(draft?.entries.map((each) => [each.op, each.name])).toEqual([
		["create", "New A"],
		["create", "New C"],
	]);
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

test("an export's statistic columns are statistics and are ignored", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(
		"name,p_nom,measure:curtailment,statistic:wind_share\nZ1 gas,1800,12,0.5\n",
	);

	// Assert
	expect(
		await dialog.findByText(
			"2 columns are statistics and are ignored: measure:curtailment, statistic:wind_share.",
		),
	).toBeVisible();
	expect(dialog.queryByText(/match no field/)).toBeNull();
});

test("Download template writes the name column and a column for each input field", async () => {
	// Arrange
	await open();
	const dialog = await openImport();

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Download template" }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(downloads[0]?.fileName).toBe("generators-template.csv");
	expect((await downloads[0]?.text)?.trim()).toBe(
		"name,bus,carrier,p_nom,p_max_pu",
	);
});

test("dropping a .csv on the window opens the import with it, and the window does not follow the file", async () => {
	// Arrange
	await open();

	// Act
	const { over, drop } = dropOnWindow([csv(CSV)]);

	// Assert
	expect(over.defaultPrevented).toBe(true);
	expect(drop.defaultPrevented).toBe(true);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import generators" }),
	);
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"1 generator changed · 2 added",
	);
});

test("a file of another kind dropped on the window is refused with a toast", async () => {
	// Arrange
	await open();

	// Act
	const { drop } = dropOnWindow([new File(["x"], "network.nc")]);

	// Assert
	expect(drop.defaultPrevented).toBe(true);
	expect(await screen.findByText("Couldn't import network.nc.")).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Import generators" }),
	).toBeNull();
});

test("Enter imports when the focus is not on a control", async () => {
	// Arrange
	await open();
	const dialog = await upload(CSV);
	await dialog.findByRole("status");
	screen.getByRole("dialog", { name: "Import generators" }).focus();

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("New A", "name")),
	).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Import generators" }),
	).toBeNull();
});

test("a row naming a bus the network doesn't have is left out, and a carrier it doesn't have only warns", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(
		["name,bus,carrier,p_nom", "New B,Z9,gas,300", "New C,Z2,hydro,200"].join(
			"\n",
		),
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
	expect(reasons(dialog)).toEqual([
		"1 row names a bus this network doesn't haveLeft out",
		"1 row names a carrier this network doesn't haveSaving will warn",
	]);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 1 generator" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "create",
				name: "New C",
				body: { bus: "Z2", carrier: "hydro", p_nom: 200 },
			},
		],
	});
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

test("a .csv dropped on the window while the last import's toast shows opens the import again", async () => {
	// Arrange
	await open();
	const dialog = await upload(CSV);
	await userEvent.click(
		await dialog.findByRole("button", { name: "Import 3 generators" }),
	);
	await screen.findByText("3 generators in your draft");
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Import generators" }),
		).toBeNull(),
	);

	// Act
	dropOnWindow([csv("name,p_nom\nZ3 solar,350\n")]);

	// Assert
	const again = within(
		await screen.findByRole("dialog", { name: "Import generators" }),
	);
	expect(await again.findByRole("status")).toHaveTextContent(
		"1 generator changed",
	);
});
