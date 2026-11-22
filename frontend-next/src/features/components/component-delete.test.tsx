import { getGetComponentReferrersMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	ComponentReferrers,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const KEY = draftKey("gb", "zonal");

const BUS_FIELDS: FieldDescription[] = [
	field("v_nom", { unit: "kV", default: 1, rank: 1 }),
	field("carrier", { value_type: "string", rank: 2 }),
];

const bus = (name: string) =>
	({
		component_type: "Bus",
		name,
		v_nom: 400,
		carrier: "AC",
	}) as ComponentBody;

const BUSES = [bus("Z1_1"), bus("Z1_3"), bus("Z2_1")];

const generatorReference = {
	kind: "component",
	component_types: ["Bus"] as string[],
	type_from_field: null,
	component_type: null,
	strength: "required",
	also_catalogue: false,
} as const;

const GENERATOR_FIELDS: FieldDescription[] = [
	{
		...field("bus", { value_type: "string", required: true, rank: 1 }),
		references: generatorReference,
	},
	{
		...field("bus_hint", { value_type: "string", rank: 2 }),
		references: { ...generatorReference, strength: "advisory" },
	},
];

const Z1_3_REFERRERS: ComponentReferrers = {
	version_id: "v7",
	required: [
		{ type: "generators", name: "Z1_3 CCGT", attribute: "bus" },
		{ type: "generators", name: "Z1_3 solar", attribute: "bus" },
		{ type: "lines", name: "Z1_2-Z1_3", attribute: "bus1" },
		{ type: "lines", name: "Z1_3-Z1_2", attribute: "bus0" },
	],
	cascade: [
		{ type: "generators", name: "Z1_3 CCGT" },
		{ type: "generators", name: "Z1_3 solar" },
		{ type: "lines", name: "Z1_2-Z1_3" },
		{ type: "lines", name: "Z1_3-Z1_2" },
	],
	advisory: [],
};

const NONE: ComponentReferrers = {
	version_id: "v7",
	required: [],
	cascade: [],
	advisory: [],
};

let asked: string[] = [];

const downloads = captureDownloads();

function referrers(byName: Record<string, ComponentReferrers>) {
	server.use(
		getGetComponentReferrersMockHandler(({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			asked.push(name);
			return byName[name] ?? NONE;
		}),
	);
}

beforeEach(() => {
	localStorage.clear();
	asked = [];
	arrange({
		fields: { buses: BUS_FIELDS, generators: GENERATOR_FIELDS },
		rows: { buses: BUSES },
	});
	referrers({ Z1_3: Z1_3_REFERRERS });
});

async function open() {
	const rendered = await renderWithRouter({
		initialLocation: `${NETWORK}/components/buses`,
	});
	await screen.findByTestId(
		gridTestId.cell("Z1_1", "name"),
		{},
		{ timeout: 5000 },
	);
	return rendered;
}

const cell = (row: string, column: string) =>
	screen.getByTestId(gridTestId.cell(row, column));

const tick = async (row: string) =>
	userEvent.click(screen.getByTestId(gridTestId.selectionColumnCheckbox(row)));

const bar = () => within(screen.getByRole("toolbar", { name: "Selected" }));

async function deleteTicked(...rows: string[]) {
	for (const row of rows) await tick(row);
	await userEvent.click(bar().getByRole("button", { name: "Delete" }));
}

async function stored() {
	await act(() => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY);
}

const isDeleted = (row: string) =>
	within(cell(row, "name")).getByText(row).classList.contains("line-through");

async function rowMenu(row: string) {
	await userEvent.click(
		within(cell(row, "name")).getByRole("button", {
			name: `${row} row actions`,
		}),
	);
	return within(await screen.findByRole("menu"));
}

test("Delete lists what refers to the bus with the field that points at it, and the draft holds every delete", async () => {
	// Arrange
	await open();

	// Act
	await deleteTicked("Z1_3");

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete bus Z1_3?" }),
	);
	expect(
		dialog.getByText("4 components refer to Z1_3. They are deleted with it."),
	).toBeVisible();
	const listed = dialog
		.getByRole("list", { name: "Deleted with it" })
		.querySelectorAll("li");
	expect([...listed].map((each) => each.textContent)).toEqual([
		"Z1_3 CCGTGenerator · bus",
		"Z1_3 solarGenerator · bus",
		"Z1_2-Z1_3Line · bus1",
		"Z1_3-Z1_2Line · bus0",
	]);
	expect(
		dialog.getByText(
			"The deletes go to your draft. Undo or Discard brings them back.",
		),
	).toBeVisible();

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Delete 5 components" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "buses",
				name: "Z1_3",
				cascade: true,
				referrers: Z1_3_REFERRERS.cascade,
			},
		],
		series: {},
	});
	await waitFor(() => expect(isDeleted("Z1_3")).toBe(true));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("a bus nothing refers to asks the plain confirm, and its delete takes nothing with it", async () => {
	// Arrange
	await open();

	// Act
	await deleteTicked("Z1_1");

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete bus Z1_1?" }),
	);
	expect(dialog.queryByRole("list")).toBeNull();
	expect(
		dialog.getByText(
			"The delete goes to your draft. Undo or Discard brings it back.",
		),
	).toBeVisible();

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Delete 1 component" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "delete",
				type: "buses",
				name: "Z1_1",
				cascade: false,
				referrers: [],
			},
		],
	});
});

test("Cancel leaves the draft as it was", async () => {
	// Arrange
	await open();
	await deleteTicked("Z1_3");
	const dialog = within(await screen.findByRole("dialog"));

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(await stored()).toBeUndefined();
	expect(isDeleted("Z1_3")).toBe(false);
});

test("the range menu's Delete deletes the rows the range covers, in one dialog", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1_1", "v_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.pointer({ keys: "[MouseRight]", target: cell("Z1_3", "v_nom") });
	const menu = within(await screen.findByRole("menu"));
	await user.click(menu.getByRole("menuitem", { name: "Delete 2 buses" }));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete 2 buses?" }),
	);
	expect(
		dialog.getByText("4 components refer to them. They are deleted with them."),
	).toBeVisible();
	expect(asked.sort()).toEqual(["Z1_1", "Z1_3"]);

	// Act
	await user.click(dialog.getByRole("button", { name: "Delete 6 components" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{ op: "delete", name: "Z1_1", cascade: false, referrers: [] },
			{ op: "delete", name: "Z1_3", cascade: true },
		],
	});
});

test("Restore row in a deleted row's menu brings the row back", async () => {
	// Arrange
	await open();
	await deleteTicked("Z1_1");
	await userEvent.click(
		within(await screen.findByRole("dialog")).getByRole("button", {
			name: "Delete 1 component",
		}),
	);
	await waitFor(() => expect(isDeleted("Z1_1")).toBe(true));

	// Act
	const menu = await rowMenu("Z1_1");

	// Assert
	expect(menu.getAllByRole("menuitem").map((each) => each.textContent)).toEqual(
		["Restore row"],
	);

	// Act
	await userEvent.click(menu.getByRole("menuitem", { name: "Restore row" }));

	// Assert
	await waitFor(() => expect(isDeleted("Z1_1")).toBe(false));
	expect(await stored()).toBeUndefined();
});

test("a live row's menu deletes it", async () => {
	// Arrange
	await open();

	// Act
	const menu = await rowMenu("Z1_3");
	await userEvent.click(menu.getByRole("menuitem", { name: "Delete" }));

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Delete bus Z1_3?" }),
	).toBeVisible();
});

test("one Undo takes the delete and everything it took back", async () => {
	// Arrange
	await open();
	await deleteTicked("Z1_3");
	await userEvent.click(
		within(await screen.findByRole("dialog")).getByRole("button", {
			name: "Delete 5 components",
		}),
	);
	await waitFor(() => expect(isDeleted("Z1_3")).toBe(true));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	await waitFor(() => expect(isDeleted("Z1_3")).toBe(false));
	expect(await stored()).toBeUndefined();
});

test("a row the draft adds leaves the draft at once, asking nothing and reading no referrers", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [{ op: "create", type: "buses", name: "Z9", id: "z9", body: {} }],
		series: {},
	});
	await open();
	await screen.findByTestId(gridTestId.cell("Z9", "name"));

	// Act
	await tick("Z9");
	await userEvent.click(bar().getByRole("button", { name: "Delete" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("Z9", "name"))).toBeNull(),
	);
	expect(screen.queryByRole("dialog", { name: /^Delete/ })).toBeNull();
	expect(asked).toEqual([]);
	expect(await stored()).toBeUndefined();
});

test("a create that requires a deleted create goes with it, and one that only names it is listed as naming nothing", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{ op: "create", type: "buses", name: "Z9", id: "z9", body: {} },
			{
				op: "create",
				type: "generators",
				name: "G9",
				id: "g9",
				body: { bus: "Z9" },
			},
			{
				op: "update",
				type: "generators",
				name: "G1",
				patch: { bus_hint: "Z9" },
				before: { bus_hint: null },
			},
		],
		series: {},
	});
	await open();
	await screen.findByTestId(gridTestId.cell("Z9", "name"));

	// Act
	await deleteTicked("Z9");

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete bus Z9?" }),
	);
	const listed = dialog
		.getByRole("list", { name: "Deleted with it" })
		.querySelectorAll("li");
	expect([...listed].map((each) => each.textContent)).toEqual([
		"G9Generator · bus · Added in your draft",
	]);
	expect(
		dialog.getByText("Generator G1's bus_hint will name nothing."),
	).toBeVisible();
	expect(asked).toEqual([]);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Delete 2 components" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "update",
				type: "generators",
				name: "G1",
				patch: { bus_hint: "Z9" },
			},
		],
	});
});

test("a referrer the draft already points elsewhere is not taken with the bus", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1_3 solar",
				patch: { bus: "Z1_1" },
				before: { bus: "Z1_3" },
			},
		],
		series: {},
	});
	await open();

	// Act
	await deleteTicked("Z1_3");

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete bus Z1_3?" }),
	);
	const listed = dialog
		.getByRole("list", { name: "Deleted with it" })
		.querySelectorAll("li");
	expect([...listed].map((each) => each.textContent)).not.toContain(
		"Z1_3 solarGenerator · bus",
	);
	expect(
		dialog.getByText("3 components refer to Z1_3. They are deleted with it."),
	).toBeVisible();
});

test("a referrers read that fails says so and changes nothing", async () => {
	// Arrange
	server.use(
		http.get("*/projects/:project/networks/:name/components\\:referrers", () =>
			HttpResponse.json(
				{
					type: "about:blank",
					title: "Boom",
					status: 500,
					detail: "It broke.",
				},
				{ status: 500 },
			),
		),
	);
	await open();

	// Act
	await deleteTicked("Z1_3");

	// Assert
	expect(
		await screen.findByText("Couldn't read what refers to Z1_3."),
	).toBeVisible();
	expect(screen.getByText("It broke.")).toBeVisible();
	expect(screen.queryByRole("dialog", { name: /^Delete/ })).toBeNull();
	expect(await stored()).toBeUndefined();
});

test("a deleted row is struck through and edits nothing", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "buses",
				name: "Z1_3",
				cascade: false,
				referrers: [],
			},
		],
		series: {},
	});
	await open();
	await waitFor(() => expect(isDeleted("Z1_3")).toBe(true));

	// Act
	await userEvent.dblClick(cell("Z1_3", "carrier"));

	// Assert
	expect(within(cell("Z1_3", "carrier")).queryByRole("textbox")).toBeNull();
	expect(within(cell("Z1_3", "name")).getByText("Z1_3")).toHaveClass(
		"line-through",
	);
});

test("a deleted row is not counted or exported", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "buses",
				name: "Z1_3",
				cascade: false,
				referrers: [],
			},
		],
		series: {},
	});
	await open();
	await waitFor(() => expect(isDeleted("Z1_3")).toBe(true));

	// Act
	await userEvent.click(screen.getByRole("button", { name: /^Export/ }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /CSV \(shown columns\)/ }),
	);

	// Assert
	expect(await screen.findByText("Exported 2 rows as CSV")).toBeVisible();
	const csv = await downloads[0]?.text;
	expect(csv).toContain("Z1_1");
	expect(csv).not.toContain("Z1_3");
});

test("a renamed bus is deleted under its saved name, and what the draft points at it follows the name back", async () => {
	// Arrange
	arrange({
		fields: { buses: BUS_FIELDS, generators: GENERATOR_FIELDS },
		referencedBy: {
			buses: [
				{ component_type: "Generator", field: "bus_hint", pattern: null },
			],
		},
		rows: { buses: BUSES },
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "buses",
				name: "Z1_1",
				patch: { name: "Z7" },
				before: { name: "Z1_1" },
			},
			{
				op: "update",
				type: "generators",
				name: "G1",
				patch: { bus_hint: "Z7" },
				before: { bus_hint: null },
			},
		],
		series: {},
	});
	await open();

	// Act
	await deleteTicked("Z1_1");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete bus Z7?" }),
	);

	// Assert
	expect(
		dialog.getByText("Generator G1's bus_hint will name nothing."),
	).toBeVisible();

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Delete 1 component" }),
	);

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			entries: [
				{
					op: "update",
					type: "generators",
					name: "G1",
					patch: { bus_hint: "Z1_1" },
				},
				{ op: "delete", type: "buses", name: "Z1_1", cascade: false },
			],
		}),
	);
});
