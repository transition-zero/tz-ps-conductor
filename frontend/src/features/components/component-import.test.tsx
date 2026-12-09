import type { QueryClient } from "@tanstack/react-query";
import { getGetCapabilitiesQueryKey } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
	FieldReference,
	Network,
	PortFamily,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetFrameworkResponseMock,
	getListFrameworkStandardTypesMockHandler,
	getListFrameworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse, http } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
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
import { server } from "@/test/server";
import { toast } from "@/ui/toast";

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

// What the table lists for each type `arrange` sets up.
const listing = (type: string, version = "v7") => {
	const items =
		type === "generators"
			? GENERATORS
			: type === "buses"
				? named("Bus", ["Z1", "Z2", "Z3"])
				: named("Carrier", ["gas", "wind"]);
	return {
		version_id: version,
		items,
		total: items.length,
		limit: null,
		offset: 0,
	};
};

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
	const rendered = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	return rendered;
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
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| { entries: { op: string; name: string }[] }
		| undefined;
}

const reasons = (dialog: ReturnType<typeof within>) =>
	[
		...dialog
			.getByRole("list", { name: "Problems" })
			.querySelectorAll("li > details > summary"),
	].map((each) => each.textContent);

// Opens the reason's rows, which are drawn only while open.
async function rowsOf(dialog: ReturnType<typeof within>, text: string) {
	const summary = dialog.getByText(text).closest("summary");
	const details = summary?.closest("details");
	if (
		summary === null ||
		summary === undefined ||
		details === null ||
		details === undefined
	)
		throw new Error("No details");
	if (!details.open) await userEvent.click(summary);
	return [...details.querySelectorAll("ul li")].map((each) => each.textContent);
}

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

test("a header in a field's legacy display name still names it, beside a header naming a key", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(
		["name,bus,P Nom [MW]", "New A,Z1,500"].join("\n"),
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 1 generator" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "create",
				type: "generators",
				name: "New A",
				body: { bus: "Z1", p_nom: 500 },
			},
		],
	});
});

test("a Component Type column of the file's own is ignored, not read as the row's type", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(
		["name,bus,Component Type", "New A,Z1,thermal"].join("\n"),
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
	expect(
		dialog.getByText("Component Type matches no field and is ignored."),
	).toBeVisible();

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 1 generator" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "create",
				type: "generators",
				name: "New A",
				body: { bus: "Z1" },
			},
		],
	});
});

const portFamily = (name: string, base: string): PortFamily => ({
	name,
	members: `${name}2, ${name}3, …`,
	pattern: `^${name}(?:[2-9]|[1-9]\\d+)(?![\\s\\S])`,
	base,
	input: true,
	references: null,
});

const describedAs = (
	name: string,
	display: string,
	value_type: "string" | "float" | "bool",
) => ({
	...field(name, { value_type }),
	display_name: display,
});

test.each([
	{
		kind: "legacy",
		type: "links",
		plural: "links",
		componentType: "Link",
		fields: [
			describedAs("bus0", "From bus", "string"),
			describedAs("bus1", "To bus", "string"),
			describedAs("cyclic_delay", "Cyclic delay", "bool"),
		],
		families: [
			portFamily("bus", "bus1"),
			portFamily("cyclic_delay", "cyclic_delay"),
		],
		csv: "name,bus0,Bus1,Bus2,Cyclic Delay 2\nNew chp,Z1,Z2,Z3,false",
		body: { bus0: "Z1", bus1: "Z2", bus2: "Z3", cyclic_delay2: false },
	},
	{
		kind: "legacy",
		type: "processes",
		plural: "processes",
		componentType: "Process",
		fields: [
			describedAs("bus0", "Bus 0", "string"),
			describedAs("bus1", "Bus 1", "string"),
			describedAs("rate1", "Transfer rate at bus 1", "float"),
		],
		families: [portFamily("bus", "bus1"), portFamily("rate", "rate1")],
		csv: "name,bus0,Bus2,Rate2\nNew electrolyser,Z1,Z3,0.7",
		body: { bus0: "Z1", bus2: "Z3", rate2: 0.7 },
	},
	{
		kind: "old dimensioned",
		type: "processes",
		plural: "processes",
		componentType: "Process",
		fields: [describedAs("carrier_in", "Input carrier", "string")],
		families: [
			{
				...portFamily("carrier_in", "carrier_in"),
				pattern: "^carrier_in\\[[^\\]]+\\](?![\\s\\S])",
			},
		],
		csv: "name,carrier_in [carriers=electricity]\nNew electrolyser,power",
		body: { "carrier_in[carriers=electricity]": "power" },
	},
	{
		kind: "current",
		type: "processes",
		plural: "processes",
		componentType: "Process",
		fields: [
			describedAs("bus0", "Bus 0", "string"),
			describedAs("bus1", "Bus 1", "string"),
			describedAs("rate1", "Transfer rate at bus 1", "float"),
		],
		families: [portFamily("bus", "bus1"), portFamily("rate", "rate1")],
		csv: "name,bus0,Bus 2,Transfer rate at bus 2\nNew electrolyser,Z1,Z3,0.7",
		body: { bus0: "Z1", bus2: "Z3", rate2: 0.7 },
	},
])(
	"a header in a port's $kind display name names it on $type",
	async ({
		type,
		plural,
		componentType,
		fields,
		families,
		csv: text,
		body,
	}) => {
		// Arrange
		arrange({
			counts: { [type]: 1 },
			fields: { [type]: fields },
			families: { [type]: families },
			rows: {
				[type]: [
					{ component_type: componentType, name: "Old" } as ComponentBody,
				],
			},
		});
		await renderWithRouter({
			initialLocation: `${NETWORK}/components/${type}`,
		});
		await screen.findByTestId(gridTestId.cell("Old", "name"));
		await userEvent.click(
			screen.getByRole("button", { name: `More ways to add ${plural}` }),
		);
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Import CSV…" }),
		);
		const dialog = within(
			await screen.findByRole("dialog", { name: `Import ${plural}` }),
		);
		const input =
			document.querySelector<HTMLInputElement>('input[type="file"]');
		if (input === null) throw new Error("No file input");

		// Act
		await userEvent.upload(input, csv(text));
		await userEvent.click(
			await dialog.findByRole("button", { name: /^Import 1 / }),
		);

		// Assert
		expect(await stored()).toMatchObject({
			entries: [{ op: "create", type, body }],
		});
	},
);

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
	expect(
		dialog.getByText("p_max_pu: 1 series cell is left as it is."),
	).toBeVisible();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Skip" }));

	// Assert
	expect(dialog.getByRole("status")).toHaveTextContent("2 added");
	expect(dialog.queryByText(/series cell/)).toBeNull();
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

const RENAME_CSV = [
	"name,bus,carrier,p_nom",
	"Z1 gas,Z2,gas,1800",
	"New A,Z1,gas,500",
].join("\n");

async function chooseRename(dialog: ReturnType<typeof within>) {
	await userEvent.click(await dialog.findByRole("button", { name: "Rename" }));
}

test("Rename adds a generator already in the table under the next free name, not as an update", async () => {
	// Arrange
	await open();
	const dialog = await upload(RENAME_CSV);
	await dialog.findByRole("status");

	// Act
	await chooseRename(dialog);

	// Assert
	expect(dialog.getByRole("status")).toHaveTextContent("2 added");
	expect(
		dialog.getByText("Renamed from Z1 gas", { exact: false }),
	).toBeVisible();

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 generators" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z1 gas 2",
				body: { bus: "Z2", carrier: "gas", p_nom: 1800 },
			},
			{ op: "create", type: "generators", name: "New A" },
		],
	});
	const toast = within(await screen.findByText("2 generators in your draft"))
		.getByText("2 generators in your draft")
		.closest('[data-slot="toast"]');
	expect(toast).toHaveTextContent("2 added");
	expect(toast).not.toHaveTextContent("changed");
	expect(
		await screen.findByTestId(gridTestId.cell("Z1 gas 2", "name")),
	).toBeVisible();
	expect(
		screen.getByTestId(gridTestId.cell("Z1 gas", "p_nom")),
	).toHaveTextContent("1,600");
});

test("Undo import takes the renamed generators back out", async () => {
	// Arrange
	await open();
	const dialog = await upload(RENAME_CSV);
	await chooseRename(dialog);
	await userEvent.click(
		await dialog.findByRole("button", { name: "Import 2 generators" }),
	);
	await screen.findByTestId(gridTestId.cell("Z1 gas 2", "name"));

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Undo import" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("Z1 gas 2", "name")),
		).toBeNull(),
	);
	expect(screen.queryByTestId(gridTestId.cell("New A", "name"))).toBeNull();
	expect((await stored())?.entries ?? []).toEqual([]);
});

test("Rename is offered for a file that matches the table, and adds a copy", async () => {
	// Arrange
	await open();
	const dialog = await upload("name,bus,p_nom\nZ3 solar,Z3,300\n");
	expect(
		await dialog.findByText("Nothing to import. The file matches the table."),
	).toBeVisible();

	// Act
	await chooseRename(dialog);

	// Assert
	expect(dialog.getByRole("status")).toHaveTextContent("1 added");
	expect(
		within(dialog.getByRole("table", { name: "Rows to import" })).getByText(
			"Z3 solar 2",
		),
	).toBeVisible();
});

test("Rename gives each generator that needs a name a distinct one, past the names the file holds", async () => {
	// Arrange
	await open();
	const dialog = await upload(
		"name,bus,p_nom\nZ1 gas,Z1,1\nZ2 wind,Z2,2\nZ1 gas 2,Z3,3\n",
	);
	await dialog.findByRole("status");

	// Act
	await chooseRename(dialog);
	await userEvent.click(
		await dialog.findByRole("button", { name: "Import 3 generators" }),
	);

	// Assert
	const draft = await stored();
	expect(draft?.entries.map((each) => [each.op, each.name])).toEqual([
		["create", "Z1 gas 3"],
		["create", "Z2 wind 2"],
		["create", "Z1 gas 2"],
	]);
});

test("Rename keeps a reference to a name in the table on the generator already there, and a reference to the new name on the renamed row", async () => {
	// Arrange
	arrange({
		fields: { generators: PARENT_FIELDS },
		rows: {
			generators: GENERATORS,
			buses: named("Bus", ["Z1", "Z2", "Z3"]),
			carriers: named("Carrier", ["gas", "wind"]),
		},
	});
	await open();
	const dialog = await upload(
		"name,bus,parent\nZ1 gas,Z1,\nNew A,Z1,Z1 gas\nNew B,Z1,Z1 gas 2\n",
	);
	await dialog.findByRole("status");

	// Act
	await chooseRename(dialog);

	// Assert
	expect(dialog.getByRole("status")).toHaveTextContent("3 added");
	expect(dialog.queryByRole("list", { name: "Problems" })).toBeNull();

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 3 generators" }),
	);

	// Assert
	const draft = await stored();
	expect(
		draft?.entries.map((each) => [
			each.name,
			(each as { body?: { parent?: string } }).body?.parent,
		]),
	).toEqual([
		["Z1 gas 2", undefined],
		["New A", "Z1 gas"],
		["New B", "Z1 gas 2"],
	]);
});

test("Rename leaves out a row that names the new name of a renamed row that is itself left out", async () => {
	// Arrange
	arrange({
		fields: { generators: PARENT_FIELDS },
		rows: {
			generators: GENERATORS,
			buses: named("Bus", ["Z1", "Z2", "Z3"]),
			carriers: named("Carrier", ["gas", "wind"]),
		},
	});
	await open();
	const dialog = await upload("name,bus,parent\nZ1 gas,,\nNew B,Z1,Z1 gas 2\n");
	await dialog.findByRole("status");
	expect(reasons(dialog)).toEqual([
		"parent: 1 row names a generator this network doesn't haveLeft out",
	]);

	// Act
	await chooseRename(dialog);

	// Assert
	expect(await dialog.findByText("Nothing to import")).toBeVisible();
	expect(reasons(dialog)).toEqual([
		"1 row has no busLeft out",
		"parent: 1 row names a generator this network doesn't haveLeft out",
	]);
	expect(await rowsOf(dialog, "1 row has no bus")).toEqual(["Row 2 · Z1 gas"]);
	expect(
		await rowsOf(
			dialog,
			"parent: 1 row names a generator this network doesn't have",
		),
	).toEqual(["Row 3 · New B · Z1 gas 2"]);
});

test("Rename is offered for a name the draft renames away, and adds a copy under a free name", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z3 solar",
				patch: { name: "Z3 solar X" },
				before: { name: "Z3 solar" },
			},
		],
		series: {},
	});
	await open();
	const dialog = await upload("name,bus,p_nom\nZ3 solar,Z3,300\n");
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"Nothing to import",
	);

	// Act
	await chooseRename(dialog);
	await userEvent.click(
		await dialog.findByRole("button", { name: "Import 1 generator" }),
	);

	// Assert
	const draft = await stored();
	expect(
		draft?.entries
			.filter((each) => each.op === "create")
			.map((each) => each.name),
	).toEqual(["Z3 solar 2"]);
});

test("Rename leaves out a row whose name the draft holds for a deleted generator", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "generators",
				name: "Ghost",
				cascade: false,
				referrers: [],
			},
		],
		series: {},
	});
	await open();
	const dialog = await upload("name,bus\nGhost,Z1\nZ1 gas,Z1\n");
	await dialog.findByRole("status");

	// Act
	await chooseRename(dialog);

	// Assert
	expect(dialog.getByRole("status")).toHaveTextContent("1 added");
	expect(reasons(dialog)).toEqual([
		"1 row names a component your draft already holdsLeft out",
	]);
	expect(
		await rowsOf(dialog, "1 row names a component your draft already holds"),
	).toEqual(["Row 2 · Ghost"]);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 1 generator" }),
	);

	// Assert
	const draft = await stored();
	expect(
		draft?.entries
			.filter((each) => each.op === "create")
			.map((each) => each.name),
	).toEqual(["Z1 gas 2"]);
});

test("choosing Rename from the keyboard keeps focus on the choice, so Enter does not import", async () => {
	// Arrange
	await open();
	const dialog = await upload("name,bus,p_nom\nZ3 solar,Z3,300\n");
	await dialog.findByText("Nothing to import. The file matches the table.");
	const rename = dialog.getByRole("button", { name: "Rename" });
	act(() => dialog.getByRole("button", { name: "Update" }).focus());

	// Act
	await userEvent.keyboard("{ArrowRight}{ArrowRight} ");

	// Assert
	expect(
		await dialog.findByRole("button", { name: "Import 1 generator" }),
	).toBeEnabled();
	expect(rename).toHaveFocus();
	expect(rename).toHaveAttribute("aria-pressed", "true");

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(
		screen.getByRole("dialog", { name: "Import generators" }),
	).toBeVisible();
	expect((await stored())?.entries ?? []).toEqual([]);
});

test("the Existing choice is offered when the only name taken is one the file gives twice, and both rows are refused", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload("name,bus,p_nom\nZ1 gas,Z1,1\nZ1 gas,Z2,2\n");
	await dialog.findByRole("status");

	// Assert
	expect(dialog.getByRole("button", { name: "Rename" })).toBeVisible();
	expect(reasons(dialog)).toEqual([
		"2 rows share a name with another rowLeft out",
	]);

	// Act
	await chooseRename(dialog);

	// Assert
	expect(await dialog.findByText("Nothing to import")).toBeVisible();
	expect(reasons(dialog)).toEqual([
		"2 rows share a name with another rowLeft out",
	]);
});

test("the Existing choice is not offered for a file whose names are all new", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload("name,bus,p_nom\nNew A,Z1,1\nNew B,Z2,2\n");

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("2 added");
	expect(dialog.queryByRole("button", { name: "Update" })).toBeNull();
	expect(dialog.queryByRole("button", { name: "Rename" })).toBeNull();
});

test("the Existing choice is offered for a file whose only row names a component the draft holds under another entry", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "generators",
				name: "Ghost",
				cascade: false,
				referrers: [],
			},
		],
		series: {},
	});
	await open();

	// Act
	const dialog = await upload("name,bus\nGhost,Z1\n");

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"Nothing to import",
	);
	expect(dialog.getByRole("button", { name: "Rename" })).toBeVisible();
});

test("Rename counts no series cell on a copy, which gets no series", async () => {
	// Arrange
	await open();
	const dialog = await upload("name,bus,p_max_pu\nZ1 gas,Z1,series · 24\n");
	await dialog.findByRole("status");
	expect(
		dialog.getByText("p_max_pu: 1 series cell is left as it is."),
	).toBeVisible();

	// Act
	await chooseRename(dialog);

	// Assert
	expect(dialog.getByRole("status")).toHaveTextContent("1 added");
	expect(dialog.queryByText(/series cell/)).toBeNull();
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

test("a row naming a generator held under a reserved name is left out, not written over it", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [...GENERATORS, generator(".", { bus: "Z1", p_nom: 5 })],
			buses: named("Bus", ["Z1", "Z2", "Z3"]),
			carriers: named("Carrier", ["gas", "wind"]),
		},
	});
	await open();

	// Act
	const dialog = await upload(["name,p_nom", ".,10"].join("\n"));

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"Nothing to import",
	);
	expect(reasons(dialog)).toEqual([
		"1 row has a name a component can't takeLeft out",
	]);
});

test("a generator stored with a byte order mark is not matched by the name without it", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [...GENERATORS, generator("\uFEFFSolar", { bus: "Z1" })],
			buses: named("Bus", ["Z1", "Z2", "Z3"]),
			carriers: named("Carrier", ["gas", "wind"]),
		},
	});
	await open();

	// Act
	const dialog = await upload(["name,bus,p_nom", "Solar,Z1,5"].join("\n"));

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
});

test("a name the file guards against a spreadsheet matches the generator holding it exactly", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [
				...GENERATORS,
				generator("\tSolar", { bus: "Z1", p_nom: 2 }),
				generator("Solar", { bus: "Z1", p_nom: 1 }),
			],
			buses: named("Bus", ["Z1", "Z2", "Z3"]),
			carriers: named("Carrier", ["gas", "wind"]),
		},
	});
	await open();

	// Act
	const dialog = await upload(`name,bus,p_nom\n"'\tSolar",Z1,9\n`);
	await userEvent.click(
		await dialog.findByRole("button", { name: "Import 1 generator" }),
	);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([
			expect.objectContaining({ op: "update", name: "\tSolar" }),
		]),
	);
});

test("a text cell holding only a guarded tab writes the tab, as any other text", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(`name,carrier\nZ1 gas,"'\t"\n`);
	await userEvent.click(
		await dialog.findByRole("button", { name: "Import 1 generator" }),
	);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([
			expect.objectContaining({
				op: "update",
				name: "Z1 gas",
				patch: { carrier: "\t" },
			}),
		]),
	);
});

// A create the draft renamed keeps the name it was created under as its key.
const RENAMED_CREATE = {
	baseVersion: "v7",
	entries: [
		{
			op: "create",
			type: "generators",
			name: "New A",
			body: { name: "Other", bus: "Z1" },
		},
	],
	series: {},
};

test("a row naming a generator the draft created and renamed is told the draft renames it", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, RENAMED_CREATE);
	await open();

	// Act
	const dialog = await upload("name,bus,p_nom\nNew A,Z1,5\n");

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"Nothing to import",
	);
	expect(reasons(dialog)).toEqual([
		"1 row names a component your draft renamesLeft out",
	]);
});

test("Rename adds a copy of a name the draft created and renamed away under a free name", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, RENAMED_CREATE);
	await open();
	const dialog = await upload("name,bus,p_nom\nNew A,Z1,5\n");
	await dialog.findByRole("status");

	// Act
	await chooseRename(dialog);
	await userEvent.click(
		await dialog.findByRole("button", { name: "Import 1 generator" }),
	);

	// Assert
	await waitFor(async () =>
		expect(
			(await stored())?.entries
				.filter((each) => each.op === "create")
				.map((each) => each.name),
		).toEqual(["New A", "New A 2"]),
	);
});

test("a reserved name given twice is refused as reserved, not as a shared name", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(
		["name,bus,p_nom", "..,Z1,1", "..,Z1,2", "New A,Z1,3"].join("\n"),
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
	expect(reasons(dialog)).toEqual([
		"2 rows have a name a component can't takeLeft out",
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

	// Act
	await userEvent.upload(input, csv("name,p_nom\nZ1 gas,1700\n"));
	await dialog.findByText("1 generator changed");
	const picker = vi.spyOn(input, "click");
	await userEvent.click(dialog.getByRole("button", { name: "Change" }));

	// Assert
	expect(picker).toHaveBeenCalledOnce();

	// Act
	await userEvent.upload(input, csv("name,p_nom\nZ3 solar,350\n", "next.csv"));

	// Assert
	expect(await dialog.findByText("next.csv")).toBeVisible();
	expect(dialog.getByRole("status")).toHaveTextContent("1 generator changed");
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
	const { drop } = dropOnWindow([new File(["x"], "notes.txt")]);

	// Assert
	expect(drop.defaultPrevented).toBe(true);
	expect(await screen.findByText("Couldn't import notes.txt.")).toBeVisible();
	expect(screen.getByText("It isn't a .csv or .nc file.")).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Import generators" }),
	).toBeNull();
});

test("a folder dropped on the window is refused, even one named as a .csv, and opens no import", async () => {
	// Arrange
	await open();

	// Act
	const folder = new File([""], "generators.csv");
	fireEvent.drop(document.body, {
		dataTransfer: {
			files: [folder],
			types: ["Files"],
			items: [
				{
					webkitGetAsEntry: () => ({
						isDirectory: true,
						name: "generators.csv",
					}),
				},
			],
		},
	});

	// Assert
	expect(
		await screen.findByText("Couldn't import generators.csv."),
	).toBeVisible();
	expect(
		screen.getByText(
			"Folders can't be imported. Open it and drop the .nc files inside.",
		),
	).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Import generators" }),
	).toBeNull();
});

test("dragging files over the table says a .csv adds rows to it and a .nc becomes a new network", async () => {
	// Arrange
	await open();

	// Act
	fireEvent.dragEnter(document.body, {
		dataTransfer: { types: ["Files"], files: [] },
	});

	// Assert
	expect(screen.getByText("Drop to import").parentElement).toHaveTextContent(
		".csvadds rows to this Generators table.ncbecomes a new network in gb",
	);
});

test("where the server cannot read network files, the overlay over the table names only the .csv", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler({
			run_history: { is_available: true, reason: "configured", detail: "" },
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: { is_available: true, reason: "configured", detail: "" },
			workflow_runs: { is_available: true, reason: "configured", detail: "" },
			mcp_server: { is_available: false, reason: "configured", detail: "" },
			network_files: {
				is_available: false,
				reason: "configured",
				detail: "No network files here.",
				formats: [],
			},
		}),
	);
	const { queryClient } = await open();
	await waitFor(() =>
		expect(
			queryClient.getQueryData(getGetCapabilitiesQueryKey()),
		).toBeDefined(),
	);

	// Act
	fireEvent.dragEnter(document.body, {
		dataTransfer: { types: ["Files"], files: [] },
	});

	// Assert
	expect(screen.getByText("Drop to import").parentElement).toHaveTextContent(
		/^Drop to import\.csvadds rows to this Generators table$/,
	);

	// Act
	dropOnWindow([new File(["x"], "notes.txt")]);
	dropOnWindow([new File(["x"], "network.nc")]);

	// Assert
	expect(await screen.findByText("It isn't a .csv file.")).toBeVisible();
	expect(screen.getByText("No network files here.")).toBeVisible();
});

test("two .nc files dropped on the window open New network with both, and no component import", async () => {
	// Arrange
	server.use(
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
		}),
	);
	await open();

	// Act
	dropOnWindow([new File(["x"], "a.nc"), new File(["x"], "b.nc")]);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(dialog.getByText("a.nc")).toBeVisible();
	expect(dialog.getByText("b.nc")).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Import generators" }),
	).toBeNull();
});

test("a .nc dropped on the window opens New network on Import file in the network's project", async () => {
	// Arrange
	server.use(
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
		}),
	);
	await open();

	// Act
	dropOnWindow([new File(["x"], "network.nc")]);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(dialog.getByText("network.nc")).toBeVisible();
	expect(
		screen.queryByRole("dialog", { name: "Import generators" }),
	).toBeNull();
});

test("once the file is planned the focus is on Import, so Enter imports", async () => {
	// Arrange
	await open();
	const dialog = await upload(CSV);
	await dialog.findByRole("status");
	await waitFor(() =>
		expect(
			dialog.getByRole("button", { name: "Import 3 generators" }),
		).toHaveFocus(),
	);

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

test("Enter pressed on the dialog outside a control imports the planned rows", async () => {
	// Arrange
	await open();
	const dialog = await upload(CSV);
	await dialog.findByRole("status");

	// Act
	fireEvent.keyDown(
		dialog.getByRole("heading", { name: "Import generators" }),
		{ key: "Enter" },
	);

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
		"bus: 1 row names a bus this network doesn't haveLeft out",
		"carrier: 1 row names a carrier this network doesn't haveSaving will warn",
	]);
	expect(
		await rowsOf(dialog, "bus: 1 row names a bus this network doesn't have"),
	).toEqual(["Row 2 · New B · Z9"]);
	expect(
		await rowsOf(
			dialog,
			"carrier: 1 row names a carrier this network doesn't have",
		),
	).toEqual(["Row 3 · New C · hydro"]);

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

test("a file wider than an import takes is refused before it is planned", async () => {
	// Arrange
	await open();
	const headers = Array.from({ length: 50_000 }, (_, index) => `c${index}`);

	// Act
	const dialog = await upload(
		[
			["name", ...headers].join(","),
			["X", ...headers.map(() => "1")].join(","),
		].join("\n"),
	);

	// Assert
	expect(
		await dialog.findByText(
			"The file has 50,001 columns. An import takes at most 1,000.",
		),
	).toBeVisible();
});

test("Import writes once, however often it is pressed", async () => {
	// Arrange
	await open();
	const dialog = await upload(CSV);
	const button = await dialog.findByRole("button", {
		name: "Import 3 generators",
	});

	// Act
	act(() => {
		button.click();
		button.click();
	});

	// Assert
	await screen.findByText("3 generators in your draft");
	expect(screen.getAllByText("3 generators in your draft")).toHaveLength(1);
});

test("an import that leaves the draft empty can still be undone", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { p_nom: 1700 },
				before: { p_nom: 1600 },
			},
		],
		series: {},
	});
	await open();
	const dialog = await upload("name,p_nom\nZ1 gas,1600\n");
	await userEvent.click(
		await dialog.findByRole("button", { name: "Import 1 generator" }),
	);
	await waitFor(async () => expect(await stored()).toBeUndefined());

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Undo import" }),
	);

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			entries: [{ op: "update", name: "Z1 gas", patch: { p_nom: 1700 } }],
		}),
	);
});

test("each reason lists the rows it leaves out by file row and name", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(
		["name,p_nom", "Z1 gas,lots", ",5", "New A,3,"].join("\n"),
	);

	// Assert
	await dialog.findByRole("status");
	expect(await rowsOf(dialog, "1 row has a p_nom that isn't a number")).toEqual(
		["Row 2 · Z1 gas"],
	);
	expect(await rowsOf(dialog, "1 row has no name")).toEqual(["Row 3"]);
	expect(await rowsOf(dialog, "1 row has no bus")).toEqual(["Row 4 · New A"]);
});

test("the preview shows a series a changed row keeps, and a series cell of a refused row is not counted", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(
		[
			"name,bus,p_nom,p_max_pu",
			"Z2 wind,Z2,950,0.5",
			"New A,Z1,500,0.8",
			"Z1 gas,Z1,lots,",
		].join("\n"),
	);

	// Assert
	await dialog.findByRole("status");
	const rows = [...previewRows(dialog)].map((row) =>
		[...row.querySelectorAll("td")].map((each) => each.textContent),
	);
	expect(rows).toEqual([
		["Z2 wind", "Z2", "900950", "Series · 24 steps"],
		["New ANew", "Z1", "500", "0.8"],
	]);
	expect(
		dialog.getByText("p_max_pu: 1 series cell is left as it is."),
	).toBeVisible();

	// Act
	await userEvent.upload(
		document.querySelector<HTMLInputElement>(
			'input[type="file"]',
		) as HTMLInputElement,
		csv("name,p_nom,p_max_pu\nZ2 wind,lots,0.5\n"),
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"Nothing to import",
	);
	expect(dialog.queryByText(/series cell/)).toBeNull();
});

test("a text cell keeps its spaces, and a header's unit may be spaced", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload(
		["name,bus,carrier,p_nom [ MW ]", "New A,Z1, wind farm ,500"].join("\n"),
	);
	await userEvent.click(
		await dialog.findByRole("button", { name: "Import 1 generator" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "create",
				name: "New A",
				body: { bus: "Z1", carrier: " wind farm ", p_nom: 500 },
			},
		],
	});
});

test("a name the draft still holds under an entry is left out, not dropped", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "generators",
				name: "Ghost",
				cascade: false,
				referrers: [],
			},
		],
		series: {},
	});
	await open();

	// Act
	const dialog = await upload("name,bus\nGhost,Z1\n");

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"Nothing to import",
	);
	expect(reasons(dialog)).toEqual([
		"1 row names a component your draft already holdsLeft out",
	]);
});

test("an import over another tab's write it has not heard of adds no row and keeps that write", async () => {
	// Arrange
	await open();
	const dialog = await upload(CSV);
	await dialog.findByRole("button", { name: "Import 3 generators" });
	const theirs = {
		op: "update",
		type: "generators",
		name: "Z3 solar",
		patch: { name: "New A" },
		before: { name: "Z3 solar" },
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [theirs],
		series: {},
		stamp: "another-tab",
	});

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 3 generators" }),
	);

	// Assert
	await act(async () => draftsSettled());
	expect((await stored())?.entries).toEqual([theirs]);
});

test("the dialog keeps its file while the network moves past the rows, and Import waits for them", async () => {
	// Arrange
	const { queryClient } = (await open()) as { queryClient: QueryClient };
	const dialog = await upload(CSV);
	await dialog.findByRole("button", { name: "Import 3 generators" });
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListComponentsMockHandler(async ({ params }) => {
			if (params.type === "generators") await held;
			return listing(params.type, "v8");
		}),
	);

	// Act
	act(() => {
		queryClient.setQueryData<Network>(
			getGetNetworkQueryKey("gb", "zonal"),
			(was) => was && { ...was, version_id: "v8" },
		);
	});

	// Assert
	const importButton = () =>
		within(screen.getByRole("dialog", { name: "Import generators" })).getByRole(
			"button",
			{ name: "Import 3 generators" },
		);
	await waitFor(() => expect(importButton()).toBeDisabled());
	release();
	await waitFor(() => expect(importButton()).toBeEnabled());
});

test("the preview shows 200 rows, then 200 more at each click", async () => {
	// Arrange
	await open();
	const lines = Array.from({ length: 201 }, (_, index) => `New ${index},Z1`);

	// Act
	const dialog = await upload(["name,bus", ...lines].join("\n"));

	// Assert
	await dialog.findByRole("status");
	expect(previewRows(dialog)).toHaveLength(200);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Show 1 more" }));

	// Assert
	expect(previewRows(dialog)).toHaveLength(201);
	expect(dialog.queryByRole("button", { name: /^Show/ })).toBeNull();
});

test("a reason's rows are drawn only once it opens, 200 at a time, however many it leaves out", async () => {
	// Arrange
	await open();
	const lines = Array.from({ length: 5000 }, (_, index) => `New ${index},5`);

	// Act
	const dialog = await upload(["name,p_nom", ...lines].join("\n"));

	// Assert
	await dialog.findByRole("status");
	const summary = dialog.getByText("5,000 rows have no bus").closest("summary");
	const details = summary?.closest("details");
	if (
		summary === null ||
		summary === undefined ||
		details === null ||
		details === undefined
	)
		throw new Error("No details");
	expect(details.querySelectorAll("ul li")).toHaveLength(0);

	// Act
	await userEvent.click(summary);

	// Assert
	expect(details.querySelectorAll("ul li")).toHaveLength(200);

	// Act
	await userEvent.click(
		within(details).getByRole("button", { name: "Show 200 more" }),
	);

	// Assert
	expect(details.querySelectorAll("ul li")).toHaveLength(400);
});

test("text that reads like an export's series label is kept where the field holds no series", async () => {
	// Arrange
	await open();
	const dialog = await upload("name,bus,carrier\nNew A,Z1,Series · 7\n");

	// Act
	await userEvent.click(
		await dialog.findByRole("button", { name: "Import 1 generator" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [{ op: "create", name: "New A", body: { carrier: "Series · 7" } }],
	});
});

test("a column whose only cell is a kept series still shows in the preview", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload("name,p_nom,p_max_pu\nZ2 wind,950,0.5\n");

	// Assert
	await dialog.findByRole("status");
	const rows = [...previewRows(dialog)].map((row) =>
		[...row.querySelectorAll("td")].map((each) => each.textContent),
	);
	expect(rows).toEqual([["Z2 wind", "900950", "Series · 24 steps"]]);
});

test("blank lines before the header are skipped", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload("\n\nname,p_nom\nZ1 gas,1700\n");

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"1 generator changed",
	);
});

test("Download template stays in the footer while a file is reviewed", async () => {
	// Arrange
	await open();
	const dialog = await upload(CSV);
	await dialog.findByRole("status");

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Download template" }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
});

test("a .csv dropped while the table loads is not opened by the window, and says to wait", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler(async ({ params }) => {
			if (params.type === "generators") await delay("infinite");
			return listing(params.type);
		}),
	);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByRole("heading", { name: /Generators/ });

	// Act
	const { over, drop } = dropOnWindow([csv(CSV)]);

	// Assert
	expect(over.defaultPrevented).toBe(true);
	expect(drop.defaultPrevented).toBe(true);
	expect(
		await screen.findByText(
			"Wait for the table to load, then drop the file again.",
		),
	).toBeVisible();
});

test("a drop on the window is ignored while a modal dialog is open, though the window still does not follow it", async () => {
	// Arrange
	await open();
	const dialog = await openImport();

	// Act
	const file = csv(CSV);
	const read = vi.spyOn(file, "text");
	const { drop } = dropOnWindow([file]);

	// Assert
	expect(drop.defaultPrevented).toBe(true);
	expect(read).not.toHaveBeenCalled();
	expect(dialog.getByText("Drop a .csv file here")).toBeVisible();
	expect(dialog.queryByRole("status")).toBeNull();
});

test("a .csv dropped while a cell's editor is open still opens the import", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("Z1 gas", "bus")),
	);
	await screen.findByRole("dialog");

	// Act
	dropOnWindow([csv(CSV)]);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import generators" }),
	).toBeVisible();
});

test("references are checked against the components of the version the table shows", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: GENERATORS,
			buses: named("Bus", ["Z1", "Z2", "Z3"]),
			carriers: named("Carrier", ["gas", "wind"]),
		},
		versionRows: {
			generators: GENERATORS,
			buses: named("Bus", ["Z1"]),
			carriers: named("Carrier", ["gas", "wind"]),
		},
	});
	await open();

	// Act
	const dialog = await upload("name,bus\nNew D,Z2\n");

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"Nothing to import",
	);
	expect(reasons(dialog)).toEqual([
		"bus: 1 row names a bus this network doesn't haveLeft out",
	]);
});

test("a reference whose type another field names is checked against that type", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("target_type", { value_type: "string" }),
				{
					...field("target", { value_type: "string" }),
					references: {
						...reference("Bus", "advisory"),
						component_types: [],
						type_from_field: "target_type",
					},
				},
			],
		},
		rows: {
			generators: GENERATORS,
			buses: named("Bus", ["Z1", "Z2", "Z3"]),
			carriers: named("Carrier", ["gas", "wind"]),
		},
	});
	await open();

	// Act
	const dialog = await upload(
		"name,bus,target_type,target\nNew A,Z1,Bus,Z9\nNew B,Z1,Bus,Z2\n",
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("2 added");
	expect(reasons(dialog)).toEqual([
		"target: 1 row names a bus this network doesn't haveSaving will warn",
	]);
	expect(
		await rowsOf(dialog, "target: 1 row names a bus this network doesn't have"),
	).toEqual(["Row 2 · New A · Z9"]);
});

const PARENT_FIELDS: FieldDescription[] = [
	...FIELDS,
	{
		...field("parent", { value_type: "string" }),
		references: reference("Generator", "required"),
	},
];

test("a reference may name a generator the same file adds, and leaving that one out leaves out the row that names it", async () => {
	// Arrange
	arrange({
		fields: { generators: PARENT_FIELDS },
		rows: {
			generators: GENERATORS,
			buses: named("Bus", ["Z1", "Z2", "Z3"]),
			carriers: named("Carrier", ["gas", "wind"]),
		},
	});
	await open();

	// Act
	const dialog = await upload("name,bus,parent\nNew A,Z1,New B\nNew B,Z1,\n");

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("2 added");
	expect(dialog.queryByRole("list", { name: "Problems" })).toBeNull();

	// Act
	const input = document.querySelector<HTMLInputElement>('input[type="file"]');
	if (input === null) throw new Error("No file input");
	await userEvent.upload(
		input,
		csv("name,bus,parent\nNew A,Z1,New B\nNew B,Z9,\n"),
	);

	// Assert
	expect(await dialog.findByText("Nothing to import")).toBeVisible();
	expect(reasons(dialog)).toEqual([
		"parent: 1 row names a generator this network doesn't haveLeft out",
		"bus: 1 row names a bus this network doesn't haveLeft out",
	]);
});

test("a reference read that fails says so in place of the review", async () => {
	// Arrange
	server.use(
		http.get("*/components/buses", () =>
			HttpResponse.json({ title: "Broken" }, { status: 500 }),
		),
	);
	await open();

	// Act
	const dialog = await upload(CSV);

	// Assert
	expect(
		await dialog.findByText(
			"Couldn't read the components this type refers to. Close and try again.",
		),
	).toBeVisible();
});

test("a reference read that fails again after it answered keeps the review", async () => {
	// Arrange
	const { queryClient } = await open();
	const dialog = await upload(CSV);
	await dialog.findByRole("status");
	server.use(
		http.get("*/components/buses", () =>
			HttpResponse.json({ title: "Broken" }, { status: 500 }),
		),
	);

	// Act
	await act(async () =>
		queryClient.refetchQueries({
			predicate: ({ queryKey: [key] }) =>
				typeof key === "string" && key.endsWith("/components/buses"),
		}),
	);

	// Assert
	expect(dialog.getByRole("status")).toHaveTextContent(
		"1 generator changed · 2 added",
	);
	expect(dialog.queryByRole("alert")).toBeNull();
});

test("Enter on a reason's summary opens it rather than importing", async () => {
	// Arrange
	await open();
	const dialog = await upload("name,bus,p_nom\nNew A,Z1,500\nNew B,,5\n");
	const summary = (await dialog.findByText("1 row has no bus")).closest(
		"summary",
	);
	if (summary === null) throw new Error("No summary");
	summary.focus();

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(
		screen.getByRole("dialog", { name: "Import generators" }),
	).toBeVisible();
	expect(screen.queryByText("1 generator in your draft")).toBeNull();
});

test("reference listings are read only while the import is open, and only for the types its columns name", async () => {
	// Arrange
	const asked: string[] = [];
	server.use(
		http.get("*/components/:type", ({ params, request }) => {
			const type = String(params.type);
			if (type === "generators") return undefined;
			asked.push(`${type}?${new URL(request.url).searchParams}`);
			return HttpResponse.json({ title: "Broken" }, { status: 500 });
		}),
	);
	await open();

	// Act
	const dialog = await upload("name,p_nom\nZ1 gas,1700\n");

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"1 generator changed",
	);
	expect(asked).toEqual([]);

	// Act
	const input = document.querySelector<HTMLInputElement>('input[type="file"]');
	if (input === null) throw new Error("No file input");
	await userEvent.upload(input, csv("name,bus,p_nom\nNew A,Z1,5\n"));

	// Assert
	expect(
		await dialog.findByText(
			"Couldn't read the components this type refers to. Close and try again.",
		),
	).toBeVisible();
	expect(asked).toEqual(["buses?version=v7"]);
});

const TYPED_FIELDS: FieldDescription[] = [
	...FIELDS,
	field("target_type", { value_type: "string" }),
	{
		...field("target", { value_type: "string" }),
		references: {
			...reference("Bus", "advisory"),
			component_types: [],
			type_from_field: "target_type",
		},
	},
];

function arrangeTyped(generators = GENERATORS, fields = TYPED_FIELDS) {
	arrange({
		fields: { generators: fields },
		rows: {
			generators,
			buses: named("Bus", ["Z1", "Z2", "Z3"]),
			carriers: named("Carrier", ["gas", "wind"]),
		},
	});
}

test("retyping a row checks the reference it keeps against the new type", async () => {
	// Arrange
	arrangeTyped(
		GENERATORS.map((each) =>
			each.name === "Z1 gas"
				? ({ ...each, target_type: "Bus", target: "Z1" } as ComponentBody)
				: each,
		),
	);
	await open();

	// Act
	const dialog = await upload("name,target_type\nZ1 gas,Carrier\n");

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"1 generator changed",
	);
	expect(reasons(dialog)).toEqual([
		"target: 1 row names a carrier this network doesn't haveSaving will warn",
	]);
	expect(
		await rowsOf(
			dialog,
			"target: 1 row names a carrier this network doesn't have",
		),
	).toEqual(["Row 2 · Z1 gas · Z1"]);
});

test("a typed reference reads its type as the server does, and may name a component the file adds", async () => {
	// Arrange
	arrangeTyped();
	await open();

	// Act
	const dialog = await upload(
		"name,bus,target_type,target\nNew A,Z1,bus ,Z9\nNew B,Z1,Generator,New C\nNew C,Z1,,\n",
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("3 added");
	expect(reasons(dialog)).toEqual([
		"target: 1 row names a bus this network doesn't haveSaving will warn",
	]);
});

test("a typed reference is checked against the type its sibling names, not the types it also lists", async () => {
	// Arrange
	arrangeTyped(GENERATORS, [
		...FIELDS,
		field("target_type", { value_type: "string" }),
		{
			...field("target", { value_type: "string" }),
			references: {
				...reference("Carrier", "required"),
				type_from_field: "target_type",
			},
		},
	]);
	await open();

	// Act
	const dialog = await upload("name,bus,target_type,target\nNew A,Z1,Bus,Z2\n");

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
	expect(dialog.queryByRole("list", { name: "Problems" })).toBeNull();
});

test("a .csv dropped where the table could not be read is not opened, and no toast says to wait", async () => {
	// Arrange
	server.use(
		http.get("*/components/generators", () =>
			HttpResponse.json({ title: "Broken" }, { status: 500 }),
		),
	);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByText("Generators could not be read");

	// Act
	const added = vi.spyOn(toast, "add");
	const { drop } = dropOnWindow([csv(CSV)]);

	// Assert
	expect(drop.defaultPrevented).toBe(true);
	expect(added).not.toHaveBeenCalled();
	expect(screen.queryByRole("dialog")).toBeNull();
	added.mockRestore();
});

test("a curve's export label is read as text in a field that holds only series", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload("name,bus,p_max_pu\nNew A,Z1,curve · 3 points\n");

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"Nothing to import",
	);
	expect(reasons(dialog)).toEqual([
		"1 row has a p_max_pu that isn't a numberLeft out",
	]);
});

test("rows that would land on the wrong component are left out, and the others still import", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z3 solar",
				patch: { name: "Z3 solar 2" },
				before: { name: "Z3 solar" },
			},
		],
		series: {},
	});
	await open();

	// Act
	const dialog = await upload(
		[
			"name,component_type,p_nom",
			"Z1 gas,Generator,1",
			"Z1 gas,Generator,2",
			".,Generator,3",
			"..,Generator,3",
			"Z3 solar,Generator,4",
			"New A,Bus,5",
			"Z2 wind,,950",
		].join("\n"),
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"1 generator changed",
	);
	expect(reasons(dialog)).toEqual([
		"2 rows share a name with another rowLeft out",
		"2 rows have a name a component can't takeLeft out",
		"1 row names a component your draft renamesLeft out",
		"1 row names another component typeLeft out",
	]);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 1 generator" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{ op: "update", name: "Z3 solar" },
			{ op: "update", name: "Z2 wind", patch: { p_nom: 950 } },
		],
	});
});

test("trailing blank cells do not count toward the column limit", async () => {
	// Arrange
	await open();
	const blanks = ",".repeat(1100);

	// Act
	const dialog = await upload(
		[`name,p_nom${blanks}`, `Z1 gas,1700${blanks}`].join("\n"),
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"1 generator changed",
	);
	expect(dialog.getByText("1 row · 2 columns")).toBeVisible();
});

test("an export's series label on an added row is not counted, as the row gets no series", async () => {
	// Arrange
	await open();

	// Act
	const dialog = await upload("name,bus,p_max_pu\nNew A,Z1,series · 24\n");

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
	expect(dialog.queryByText(/series cell/)).toBeNull();
});

const failListing = (type: "buses" | "carriers") => {
	const asked: string[] = [];
	server.use(
		http.get(`*/components/${type}`, ({ request }) => {
			asked.push(new URL(request.url).search);
			return HttpResponse.json({ title: "Broken" }, { status: 500 });
		}),
	);
	return asked;
};

test("a typed reference reads only the types its rows name, so another type's failed listing does not block the review", async () => {
	// Arrange
	arrangeTyped();
	const asked = failListing("buses");
	await open();

	// Act
	const dialog = await upload(
		"name,target_type,target\nZ1 gas,Carrier,gas\nZ2 wind,Carrier,coal\n",
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"2 generators changed",
	);
	expect(reasons(dialog)).toEqual([
		"target: 1 row names a carrier this network doesn't haveSaving will warn",
	]);
	expect(asked).toEqual([]);
});

test("a typed reference with no type column in the file reads the type its rows hold", async () => {
	// Arrange
	arrangeTyped(
		GENERATORS.map((each) =>
			each.name === "Z1 gas"
				? ({ ...each, target_type: "Bus", target: "Z1" } as ComponentBody)
				: each,
		),
	);
	const asked = failListing("carriers");
	await open();

	// Act
	const dialog = await upload("name,target\nZ1 gas,Z2\n");

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"1 generator changed",
	);
	expect(dialog.queryByRole("list", { name: "Problems" })).toBeNull();
	expect(asked).toEqual([]);
});

test("a typed reference to a type the framework lacks is warned about", async () => {
	// Arrange
	arrangeTyped();
	await open();

	// Act
	const dialog = await upload("name,bus,target_type,target\nNew A,Z1,Bsu,Z1\n");

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
	expect(reasons(dialog)).toEqual([
		"target: 1 row names a bsu this network doesn't haveSaving will warn",
	]);
});

test("a typed reference of no strength is not checked", async () => {
	// Arrange
	arrangeTyped(
		GENERATORS,
		TYPED_FIELDS.map((each) =>
			each.name === "target" && each.references !== null
				? { ...each, references: { ...each.references, strength: null } }
				: each,
		),
	);
	await open();

	// Act
	const dialog = await upload("name,bus,target_type,target\nNew A,Z1,Bus,Z9\n");

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
	expect(dialog.queryByRole("list", { name: "Problems" })).toBeNull();
});

test("a typed reference that also takes the catalogue accepts a catalogue name for its type", async () => {
	// Arrange
	arrangeTyped(
		GENERATORS,
		TYPED_FIELDS.map((each) =>
			each.name === "target" && each.references !== null
				? {
						...each,
						references: {
							...each.references,
							strength: "required" as const,
							also_catalogue: true,
						},
					}
				: each,
		),
	);
	server.use(
		getListFrameworkStandardTypesMockHandler(({ params }) => ({
			items:
				params.type === "buses" ? [{ name: "Z9 shipped", values: {} }] : [],
		})),
	);
	await open();

	// Act
	const dialog = await upload(
		"name,bus,target_type,target\nNew A,Z1,Bus,Z9 shipped\nNew B,Z1,Bus,Z8\n",
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
	expect(reasons(dialog)).toEqual([
		"target: 1 row names a bus this network doesn't haveLeft out",
	]);
	expect(
		await rowsOf(dialog, "target: 1 row names a bus this network doesn't have"),
	).toEqual(["Row 3 · New B · Z8"]);
});

test("a closed import keeps its plan and asks for no reference listing", async () => {
	// Arrange
	let asked = 0;
	server.use(
		getListComponentsMockHandler(({ params }) => {
			if (params.type === "buses") asked += 1;
			return listing(params.type);
		}),
	);
	const { queryClient } = await open();
	const dialog = await upload("name,bus,p_nom\nNew A,Z1,5\n");
	expect(await dialog.findByRole("status")).toHaveTextContent("1 added");
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
	const before = asked;

	// Act
	await act(async () => queryClient.invalidateQueries());

	// Assert
	expect(asked).toBe(before);
});

test("an unbounded number's ∞ in a file is not a number", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("p_nom_max", { default: "Infinity", rank: 5 }),
			],
		},
		rows: {
			generators: GENERATORS,
			buses: named("Bus", ["Z1", "Z2", "Z3"]),
			carriers: named("Carrier", ["gas", "wind"]),
		},
	});
	await open();

	// Act
	const dialog = await upload(
		["name,p_nom_max", "Z1 gas,∞", "Z2 wind,-∞", "Z3 solar,5"].join("\n"),
	);

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"1 generator changed",
	);
	expect(reasons(dialog)).toEqual([
		"2 rows have a p_nom_max that isn't a numberLeft out",
	]);
});
