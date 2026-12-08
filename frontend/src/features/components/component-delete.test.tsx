import {
	getGetComponentReferrersMockHandler,
	getListComponentsMockHandler,
} from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	ComponentReferrers,
	FieldDescription,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryKey } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse, http } from "msw";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { componentTypeQueryOptions } from "@/features/components/utils";
import {
	type DraftEntry,
	editField,
	renameComponent,
	toBatch,
} from "@/features/drafts/draft";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	updateDraft,
	writeDraft,
} from "@/features/drafts/store";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { arrange, CALLIOPE, field, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
import { overviewReads } from "@/test/overview-reads";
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

const busReference = {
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
		references: busReference,
	},
	{
		...field("bus_hint", { value_type: "string", rank: 2 }),
		references: { ...busReference, strength: "advisory" },
	},
];

const LINE_FIELDS: FieldDescription[] = ["bus0", "bus1"].map((name) => ({
	...field(name, { value_type: "string", required: true }),
	references: busReference,
}));

const SHAPE_FIELDS: FieldDescription[] = [
	field("component", { value_type: "string" }),
	{
		...field("idx", { value_type: "string" }),
		references: {
			...busReference,
			component_types: [],
			type_from_field: "component",
			strength: "advisory",
		},
	},
];

const generator = (name: string, at: string) =>
	({ component_type: "Generator", name, bus: at }) as ComponentBody;

const line = (name: string, bus0: string, bus1: string) =>
	({ component_type: "Line", name, bus0, bus1 }) as ComponentBody;

const GENERATORS = [
	generator("Z1_3 CCGT", "Z1_3"),
	generator("Z1_3 solar", "Z1_3"),
	generator("G1", "Z2_1"),
	generator("G2", "Z2_1"),
];

const LINES = [
	line("Z1_2-Z1_3", "Z1_2", "Z1_3"),
	line("Z1_3-Z1_2", "Z1_3", "Z1_2"),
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

const STORE_FIELDS: FieldDescription[] = [
	{
		...field("generator", { value_type: "string", required: true }),
		references: { ...busReference, component_types: ["Generator"] },
	},
];

function setUp({
	lines = LINES,
	shapes = [] as ComponentBody[],
	shapesNameGenerators = false,
	storesNameGenerators = false,
} = {}) {
	arrange({
		fields: {
			buses: BUS_FIELDS,
			generators: GENERATOR_FIELDS,
			lines: LINE_FIELDS,
			shapes: SHAPE_FIELDS,
			stores: STORE_FIELDS,
		},
		referencedBy: {
			buses: [
				{ component_type: "Generator", field: "bus", pattern: null },
				{ component_type: "Generator", field: "bus_hint", pattern: null },
				{ component_type: "Line", field: "bus0", pattern: null },
				{ component_type: "Line", field: "bus1", pattern: null },
				{ component_type: "Shape", field: "idx", pattern: null },
			],
			...(shapesNameGenerators && {
				generators: [{ component_type: "Shape", field: "idx", pattern: null }],
			}),
			...(storesNameGenerators && {
				generators: [
					{ component_type: "Store", field: "generator", pattern: null },
				],
			}),
		},
		rows: { buses: BUSES, generators: GENERATORS, lines, shapes },
	});
}

beforeEach(() => {
	overviewReads();
	localStorage.clear();
	asked = [];
	setUp();
	referrers({ Z1_3: Z1_3_REFERRERS });
});

async function open() {
	const rendered = await renderWithRouter({
		initialLocation: `${NETWORK}/components/buses`,
	});
	await screen.findByTestId(gridTestId.cell("Z1_1", "name"));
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
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| { entries: unknown[] }
		| undefined;
}

const isDeleted = (row: string) =>
	within(cell(row, "name")).getByText(row).classList.contains("line-through");

async function rowMenu(row: string) {
	await userEvent.pointer({ keys: "[MouseRight]", target: cell(row, "name") });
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

test("the Delete key with rows ticked opens their delete, and leaves the focused cell as it is", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await tick("Z1_3");
	await user.click(cell("Z1_1", "v_nom"));

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Delete bus Z1_3?" }),
	).toBeVisible();
	expect(cell("Z1_1", "v_nom")).toHaveTextContent("400");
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
	expect(asked).toEqual(["Z1_1"]);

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

test("Restore row in a deleted row's right-click menu brings the row back", async () => {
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
	expect(menu.getByRole("menuitem", { name: "Restore row" })).toBeVisible();
	expect(menu.queryByRole("menuitem", { name: "Edit…" })).toBeNull();
	expect(menu.queryByRole("menuitem", { name: "Duplicate…" })).toBeNull();

	// Act
	await userEvent.click(menu.getByRole("menuitem", { name: "Restore row" }));

	// Assert
	await waitFor(() => expect(isDeleted("Z1_1")).toBe(false));
	expect(await stored()).toBeUndefined();
});

test("Shift+F10 on a deleted row's name opens its menu, so Restore row is reached from the keyboard", async () => {
	// Arrange
	storeDraft([
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: false,
			referrers: [],
		},
	]);
	await open();
	await waitFor(() => expect(isDeleted("Z1_3")).toBe(true));
	act(() => cell("Z1_3", "name").focus());

	// Act
	await userEvent.keyboard("{Shift>}{F10}{/Shift}");
	const menu = await screen.findByRole("menu");
	await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
	const restore = await screen.findByRole("menuitem", { name: "Restore row" });
	act(() => restore.focus());
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() => expect(isDeleted("Z1_3")).toBe(false));
	expect(await stored()).toBeUndefined();
});

test("a menu opened with Shift+F10 hands focus back to the name, where Enter still edits it", async () => {
	// Arrange
	await open();
	await userEvent.click(cell("Z1_3", "name"));
	await userEvent.keyboard("{Shift>}{F10}{/Shift}");
	await screen.findByRole("menu");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(cell("Z1_3", "name")).toHaveFocus());

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue(
		"Z1_3",
	);
});

test("Duplicate… chosen from the keyboard leaves focus on the panel's name", async () => {
	// Arrange
	await open();
	await userEvent.click(cell("Z1_3", "name"));
	await userEvent.keyboard("{Shift>}{F10}{/Shift}");
	const duplicate = await screen.findByRole("menuitem", { name: "Duplicate…" });

	// Act
	act(() => duplicate.focus());
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("textbox", { name: /^Name/ })).toHaveFocus(),
	);
});

test("a live row's right-click menu deletes it", async () => {
	// Arrange
	await open();

	// Act
	const menu = await rowMenu("Z1_3");
	await userEvent.click(menu.getByRole("menuitem", { name: "Delete 1 bus" }));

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

test("deleting the draft's only create keeps Undo, which brings it back with its body and series", async () => {
	// Arrange
	const RECORD = {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "buses",
				name: "Z9",
				id: "z9",
				body: { v_nom: 220 },
			},
		],
		series: { buses: { v_mag_pu_set: { Z9: { "0": "1.02" } } } },
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, RECORD);
	await open();
	await screen.findByTestId(gridTestId.cell("Z9", "name"));
	await deleteTicked("Z9");
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("Z9", "name"))).toBeNull(),
	);
	expect(await stored()).toBeUndefined();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	await screen.findByTestId(gridTestId.cell("Z9", "name"));
	expect(await stored()).toMatchObject(RECORD);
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
	expect(
		dialog.getByText("The deletes go to your draft. Undo brings them back."),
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

function storeDraft(entries: object[]) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries,
		series: {},
	});
}

const listed = (dialog: ReturnType<typeof within>) =>
	[
		...dialog
			.getByRole("list", { name: /^Deleted with/ })
			.querySelectorAll("li"),
	].map((each) => each.textContent);

async function confirm(name: RegExp = /^Delete \d+ components?$/) {
	await userEvent.click(
		within(await screen.findByRole("dialog", { name: /^Delete/ })).getByRole(
			"button",
			{ name },
		),
	);
	await act(async () => draftsSettled());
}

test("a saved row the draft points at the bus is deleted with it, and its edit stays in the draft", async () => {
	// Arrange
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "G2",
			patch: { bus: "Z1_1" },
			before: { bus: "Z2_1" },
		},
	]);
	await open();

	// Act
	await deleteTicked("Z1_1");

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete bus Z1_1?" }),
	);
	expect(listed(dialog)).toEqual(["G2Generator · bus"]);

	// Act
	await confirm(/^Delete 2 components$/);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{ op: "update", type: "generators", name: "G2", patch: { bus: "Z1_1" } },
			{
				op: "delete",
				type: "buses",
				name: "Z1_1",
				cascade: true,
				referrers: [{ type: "generators", name: "G2" }],
			},
		],
	});
});

test("a create that requires the bus is struck with it, and Restore brings it back", async () => {
	// Arrange
	storeDraft([
		{
			op: "create",
			type: "generators",
			name: "G9",
			id: "g9",
			body: { bus: "Z1_1" },
		},
	]);
	const { router } = await open();

	// Act
	await deleteTicked("Z1_1");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete bus Z1_1?" }),
	);

	// Assert
	expect(listed(dialog)).toEqual(["G9Generator · bus · Added in your draft"]);

	// Act
	await confirm();

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{ op: "create", type: "generators", name: "G9" },
			{
				op: "delete",
				name: "Z1_1",
				cascade: true,
				referrers: [{ type: "generators", name: "G9" }],
			},
		],
	});

	// Act
	await act(async () =>
		router.navigate({ href: `${NETWORK}/components/generators` }),
	);
	await screen.findByTestId(gridTestId.cell("G9", "name"));

	// Assert
	await waitFor(() => expect(isDeleted("G9")).toBe(true));

	// Act
	await act(async () =>
		router.navigate({ href: `${NETWORK}/components/buses` }),
	);
	await screen.findByTestId(gridTestId.cell("Z1_1", "name"));
	await userEvent.click(
		(await rowMenu("Z1_1")).getByRole("menuitem", { name: "Restore row" }),
	);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([
			expect.objectContaining({ op: "create", name: "G9" }),
		]),
	);
});

test("a line between two deleted buses stays deleted while either delete holds it", async () => {
	// Arrange
	setUp({ lines: [line("Z1_1-Z1_3", "Z1_1", "Z1_3")] });
	await open();
	await deleteTicked("Z1_1");
	await confirm();
	await waitFor(() => expect(isDeleted("Z1_1")).toBe(true));

	// Act
	await deleteTicked("Z1_3");
	await confirm();

	// Assert
	const LINE = { type: "lines", name: "Z1_1-Z1_3" };
	expect(await stored()).toMatchObject({
		entries: [
			{ op: "delete", name: "Z1_1", referrers: [LINE] },
			{
				op: "delete",
				name: "Z1_3",
				cascade: true,
				referrers: expect.arrayContaining([LINE]),
			},
		],
	});

	// Act
	await userEvent.click(
		(await rowMenu("Z1_1")).getByRole("menuitem", { name: "Restore row" }),
	);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([
			expect.objectContaining({
				name: "Z1_3",
				referrers: expect.arrayContaining([LINE]),
			}),
		]),
	);
});

test("Restore of a line two deletes take brings back both buses", async () => {
	// Arrange
	setUp({ lines: [line("Z1_1-Z1_3", "Z1_1", "Z1_3")] });
	storeDraft(
		["Z1_1", "Z1_3"].map((name) => ({
			op: "delete",
			type: "buses",
			name,
			cascade: true,
			referrers: [{ type: "lines", name: "Z1_1-Z1_3" }],
		})),
	);
	const { router } = await open();
	await act(async () =>
		router.navigate({ href: `${NETWORK}/components/lines` }),
	);
	await screen.findByTestId(gridTestId.cell("Z1_1-Z1_3", "name"));

	// Act
	await userEvent.click(
		(await rowMenu("Z1_1-Z1_3")).getByRole("menuitem", { name: "Restore row" }),
	);

	// Assert
	await waitFor(async () => expect(await stored()).toBeUndefined());
});

test("a cascaded referrer's rename stays in the draft, so Restore leaves it as it was", async () => {
	// Arrange
	const RENAME = {
		op: "update",
		type: "generators",
		name: "Z1_3 CCGT",
		patch: { name: "CCGT 2" },
		before: { name: "Z1_3 CCGT" },
	};
	storeDraft([RENAME]);
	await open();

	// Act
	await deleteTicked("Z1_3");
	const dialog = within(await screen.findByRole("dialog"));

	// Assert
	expect(listed(dialog)[0]).toBe("CCGT 2Generator · bus");

	// Act
	await confirm();

	// Assert
	expect(await stored()).toMatchObject({
		entries: [RENAME, { op: "delete", name: "Z1_3" }],
	});

	// Act
	await userEvent.click(
		(await rowMenu("Z1_3")).getByRole("menuitem", { name: "Restore row" }),
	);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([RENAME]),
	);
});

test("a typed reference is read through the row's type, also for a component the cascade takes", async () => {
	// Arrange
	setUp({
		shapesNameGenerators: true,
		shapes: [
			{
				component_type: "Shape",
				name: "S-moved",
				component: "Bus",
				idx: "Z2_1",
			},
			{
				component_type: "Shape",
				name: "S-retyped",
				component: "Bus",
				idx: "Z1_3",
			},
			{
				component_type: "Shape",
				name: "S-gen",
				component: "Generator",
				idx: "Z1_3 CCGT",
			},
		] as ComponentBody[],
	});
	storeDraft([
		{
			op: "update",
			type: "shapes",
			name: "S-moved",
			patch: { idx: "Z1_3" },
			before: { idx: "Z2_1" },
		},
		{
			op: "update",
			type: "shapes",
			name: "S-retyped",
			patch: { component: "Line" },
			before: { component: "Bus" },
		},
	]);
	await open();

	// Act
	await deleteTicked("Z1_3");

	// Assert
	const dialog = within(await screen.findByRole("dialog"));
	expect(
		dialog.getByText("Shape S-moved's idx will name nothing."),
	).toBeVisible();
	expect(
		dialog.getByText("Shape S-gen's idx will name nothing."),
	).toBeVisible();
	expect(dialog.queryByText(/S-retyped/)).toBeNull();
});

test("a create Undo takes away while the referrers are read is left out of the delete", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetComponentReferrersMockHandler(async () => {
			await held;
			return NONE;
		}),
	);
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Add bus" }));
	await screen.findByTestId(gridTestId.cell("New bus 1", "name"));
	await tick("New bus 1");
	await tick("Z1_1");
	await userEvent.click(bar().getByRole("button", { name: "Delete" }));

	// Assert
	expect(bar().getByRole("button", { name: "Delete" })).toBeDisabled();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("New bus 1", "name")),
		).toBeNull(),
	);
	release();

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Delete bus Z1_1?" }),
	).toBeVisible();

	// Act
	await confirm(/^Delete 1 component$/);

	// Assert
	expect((await stored())?.entries).toEqual([
		{
			op: "delete",
			type: "buses",
			name: "Z1_1",
			cascade: false,
			referrers: [],
		},
	]);
});

test("a rename that cannot be read for the delete says so before any dialog, and changes nothing", async () => {
	// Arrange
	const DRAFT = [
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
	];
	storeDraft(DRAFT);
	const { queryClient } = await open();
	server.use(
		http.get("*/frameworks/:framework/component-types/generators", () =>
			HttpResponse.json(
				{ type: "about:blank", title: "Boom", status: 500 },
				{ status: 500 },
			),
		),
	);
	queryClient.removeQueries({
		queryKey: componentTypeQueryOptions("pypsa", "generators").queryKey,
	});

	// Act
	await deleteTicked("Z1_1");

	// Assert
	expect(
		await screen.findByText("Couldn't read what refers to Z7."),
	).toBeVisible();
	expect(screen.queryByRole("dialog", { name: /^Delete/ })).toBeNull();
	expect((await stored())?.entries).toEqual(DRAFT);
});

test("Delete waits for the type list, which says what can refer to a bus", async () => {
	// Arrange
	const { queryClient } = await open();
	server.use(
		getListFrameworkComponentTypesMockHandler(async () => {
			await delay("infinite");
			return { items: [], total: 0, limit: 200, offset: 0 };
		}),
	);
	await act(async () => {
		void queryClient.resetQueries({
			queryKey: getListFrameworkComponentTypesQueryKey("pypsa"),
		});
	});

	// Act
	await tick("Z1_3");

	// Assert
	expect(bar().getByRole("button", { name: "Delete" })).toBeDisabled();
});

test("a delete clears the ticks, and a ticked deleted row is neither counted nor exported", async () => {
	// Arrange
	await open();
	await deleteTicked("Z1_1");
	await confirm();

	// Assert
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.selectionColumnCheckbox("Z1_1")),
		).not.toBeChecked(),
	);
	expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
		/[^0-9]2$/,
	);

	// Act
	await tick("Z1_1");

	// Assert
	expect(screen.queryByRole("toolbar", { name: "Selected" })).toBeNull();

	// Act
	await tick("Z1_3");

	// Assert
	expect(bar().getByText("1 selected")).toBeVisible();
});

const LINE_ACROSS = line("Z1_1-Z1_3", "Z1_1", "Z1_3");
const RE_POINTED = [
	{ op: "create", type: "buses", name: "B9", id: "b9", body: {} },
	{
		op: "update",
		type: "lines",
		name: "Z1_1-Z1_3",
		patch: { bus1: "B9" },
		before: { bus1: "Z1_3" },
	},
];
const TAKEN_LINE = {
	op: "delete",
	type: "buses",
	name: "Z1_1",
	cascade: true,
	referrers: [{ type: "lines", name: "Z1_1-Z1_3" }],
};

test("deleting a create a struck line points at puts the line's end back, and deletes it once", async () => {
	// Arrange
	setUp({ lines: [LINE_ACROSS] });
	storeDraft([...RE_POINTED, TAKEN_LINE]);
	await open();
	await screen.findByTestId(gridTestId.cell("B9", "name"));

	// Act
	await deleteTicked("B9");

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([TAKEN_LINE]),
	);
});

test("deleting a bus and a create a line between them points at leaves the line whole after Restore", async () => {
	// Arrange
	setUp({ lines: [LINE_ACROSS] });
	storeDraft(RE_POINTED);
	await open();
	await screen.findByTestId(gridTestId.cell("B9", "name"));

	// Act
	await deleteTicked("Z1_1", "B9");
	await confirm();

	// Assert
	expect((await stored())?.entries).toEqual([TAKEN_LINE]);

	// Act
	await userEvent.click(
		(await rowMenu("Z1_1")).getByRole("menuitem", { name: "Restore row" }),
	);

	// Assert
	await waitFor(async () => expect(await stored()).toBeUndefined());
});

async function holdReferrers() {
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetComponentReferrersMockHandler(async () => {
			await held;
			return NONE;
		}),
	);
	return () => release();
}

test("a rename made while the referrers are read is taken back with its references", async () => {
	// Arrange
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "G1",
			patch: { bus_hint: "Z1_1" },
			before: { bus_hint: null },
		},
	]);
	const release = await holdReferrers();
	await open();
	await deleteTicked("Z1_1");
	await userEvent.click(cell("Z1_1", "name"));
	await userEvent.keyboard("{Enter}");
	const input = await screen.findByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, "Z7{Enter}");
	await waitFor(async () =>
		expect((await stored())?.entries).toContainEqual(
			expect.objectContaining({ patch: { bus_hint: "Z7" } }),
		),
	);

	// Act
	release();
	await confirm(/^Delete 1 component$/);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([
			expect.objectContaining({ name: "G1", patch: { bus_hint: "Z1_1" } }),
			{
				op: "delete",
				type: "buses",
				name: "Z1_1",
				cascade: false,
				referrers: [],
			},
		]),
	);
});

test("a referrer type whose results cannot be read does not stop the delete", async () => {
	// Arrange
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			({ request, params }) =>
				params.type !== "buses" &&
				new URL(request.url).searchParams.get("outputs") === "true"
					? HttpResponse.json(
							{ type: "about:blank", title: "Boom", status: 500 },
							{ status: 500 },
						)
					: undefined,
		),
	);
	await open();

	// Act
	await deleteTicked("Z1_3");

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Delete bus Z1_3?" }),
	).toBeVisible();
});

test("a renamed referrer the cascade takes is struck under its draft name, where a filter finds it", async () => {
	// Arrange
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "Z1_3 CCGT",
			patch: { name: "CCGT 2" },
			before: { name: "Z1_3 CCGT" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: true,
			referrers: [{ type: "generators", name: "Z1_3 CCGT" }],
		},
	]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("G1", "name"));

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"CCGT 2",
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("G1", "name"))).toBeNull(),
	);
	expect(within(cell("Z1_3 CCGT", "name")).getByText("CCGT 2")).toHaveClass(
		"line-through",
	);
});

test("a delete started from a row's right-click menu says it is reading", async () => {
	// Arrange
	const release = await holdReferrers();
	await open();

	// Act
	await userEvent.click(
		(await rowMenu("Z1_3")).getByRole("menuitem", { name: "Delete 1 bus" }),
	);

	// Assert
	expect(await screen.findByText("Reading what refers to Z1_3…")).toBeVisible();

	// Act
	release();

	// Assert
	expect(await screen.findByRole("dialog", { name: /^Delete/ })).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByText("Reading what refers to Z1_3…")).toBeNull(),
	);
});

test("the dialog starts on Cancel, and a confirm hands focus back to the grid", async () => {
	// Arrange
	await open();

	// Act
	await deleteTicked("Z1_3");
	const dialog = await screen.findByRole("dialog", { name: /^Delete/ });

	// Assert
	await waitFor(() =>
		expect(
			within(dialog).getByRole("button", { name: "Cancel" }),
		).toHaveFocus(),
	);

	// Act
	await confirm();

	// Assert
	await waitFor(() =>
		expect(
			screen
				.getByRole("grid", { name: "Buses" })
				.contains(document.activeElement),
		).toBe(true),
	);
});

test("a live row that points at a deleted component is marked, and Save waits for it", async () => {
	// Arrange
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "G1",
			patch: { bus: "Z1_3" },
			before: { bus: "Z2_1" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: false,
			referrers: [],
		},
	]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("G1", "name"));

	// Assert
	expect(
		within(cell("G1", "bus")).getByText("Z1_3 is deleted in your draft."),
	).toBeInTheDocument();
	expect(
		within(cell("G2", "bus")).queryByText(/is deleted in your draft/),
	).toBeNull();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Save a new version",
	});
	const listed = within(
		within(dialog).getByRole("list", {
			name: "References to deleted components",
		}),
	);
	expect(listed.getByText("G1")).toBeVisible();
	expect(listed.getByText("Z1_3 is deleted in your draft.")).toBeVisible();
	expect(within(dialog).getByRole("button", { name: /^Save/ })).toBeDisabled();
});

test("Save waits, with Try again, while the type list it checks references with cannot be read", async () => {
	// Arrange
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "G1",
			patch: { bus: "Z1_1" },
			before: { bus: "Z2_1" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_1",
			cascade: false,
			referrers: [],
		},
	]);
	server.use(
		http.get("*/frameworks/:framework/component-types", () =>
			HttpResponse.json(
				{ type: "about:blank", title: "Boom", status: 500 },
				{ status: 500 },
			),
		),
	);
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Save a new version",
	});
	expect(
		await within(dialog).findByText(
			"The components the draft changes could not be read.",
		),
	).toBeVisible();
	expect(within(dialog).getByRole("button", { name: /^Save/ })).toBeDisabled();
});

test("the right-click menu's Delete is read when the menu opens", async () => {
	// Arrange
	const release = await holdReferrers();
	await open();
	await deleteTicked("Z1_3");

	// Act
	const menu = await rowMenu("Z1_1");

	// Assert
	expect(menu.getByRole("menuitem", { name: "Delete 1 bus" })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
	release();
});

test("a rename the draft takes while the dialog is open is taken back with its references", async () => {
	// Arrange
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "G1",
			patch: { bus_hint: "Z1_1" },
			before: { bus_hint: null },
		},
	]);
	await open();
	await deleteTicked("Z1_1");
	await screen.findByRole("dialog", { name: "Delete bus Z1_1?" });
	act(() => {
		updateDraft("gb", "zonal", "v7", (current) =>
			renameComponent(
				current,
				{ type: "buses", name: "Z1_1" },
				"Z7",
				bus("Z1_1"),
				{
					incoming: [
						{
							type: "generators",
							field: "bus_hint",
							pattern: null,
							typeFromField: null,
						},
					],
					componentType: "Bus",
					savedOf: () => undefined,
				},
			),
		);
	});
	await screen.findByRole("dialog", { name: "Delete bus Z7?" });

	// Act
	await confirm(/^Delete 1 component$/);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([
			expect.objectContaining({ name: "G1", patch: { bus_hint: "Z1_1" } }),
			{
				op: "delete",
				type: "buses",
				name: "Z1_1",
				cascade: false,
				referrers: [],
			},
		]),
	);
});

test("a reference to a renamed bus the draft gains while the dialog is open follows the name back", async () => {
	// Arrange
	storeDraft([
		{
			op: "update",
			type: "buses",
			name: "Z1_1",
			patch: { name: "Z7" },
			before: { name: "Z1_1" },
		},
	]);
	await open();
	await deleteTicked("Z1_1");
	await screen.findByRole("dialog", { name: "Delete bus Z7?" });
	act(() => {
		updateDraft("gb", "zonal", "v7", (current) =>
			editField(
				current,
				{ type: "generators", name: "G2" },
				"bus_hint",
				"Z7",
				generator("G2", "Z2_1"),
			),
		);
	});

	// Act
	await confirm(/^Delete 1 component$/);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([
			expect.objectContaining({ name: "G2", patch: { bus_hint: "Z1_1" } }),
			{
				op: "delete",
				type: "buses",
				name: "Z1_1",
				cascade: false,
				referrers: [],
			},
		]),
	);
});

test("a line whose end goes back to a deleted bus joins that bus's delete, so Restore of the other leaves it deleted", async () => {
	// Arrange
	setUp({ lines: [LINE_ACROSS] });
	storeDraft([
		{ op: "create", type: "buses", name: "B9", id: "b9", body: {} },
		{
			op: "update",
			type: "lines",
			name: "Z1_1-Z1_3",
			patch: { bus0: "B9" },
			before: { bus0: "Z1_1" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_1",
			cascade: false,
			referrers: [],
		},
	]);
	await open();
	await screen.findByTestId(gridTestId.cell("B9", "name"));

	// Act
	await deleteTicked("Z1_3", "B9");
	await confirm();

	// Assert
	const LINE = { type: "lines", name: "Z1_1-Z1_3" };
	expect((await stored())?.entries).toEqual([
		{
			op: "delete",
			type: "buses",
			name: "Z1_1",
			cascade: true,
			referrers: [LINE],
		},
		expect.objectContaining({
			op: "delete",
			name: "Z1_3",
			referrers: expect.arrayContaining([LINE]),
		}),
	]);

	// Act
	await userEvent.click(
		(await rowMenu("Z1_3")).getByRole("menuitem", { name: "Restore row" }),
	);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([
			{
				op: "delete",
				type: "buses",
				name: "Z1_1",
				cascade: true,
				referrers: [LINE],
			},
		]),
	);
});

test("a port of a live link that points at a deleted bus is marked, and Save waits for it", async () => {
	// Arrange
	arrange({
		fields: { buses: BUS_FIELDS, links: LINE_FIELDS },
		families: {
			links: [
				{
					name: "bus",
					members: "bus2, bus3, …",
					pattern: "^bus(?:[2-9]|[1-9]\\d+)$",
					base: "bus1",
					input: true,
					references: busReference,
				},
			],
		},
		rows: {
			buses: BUSES,
			links: [
				{
					component_type: "Link",
					name: "K1",
					bus0: "Z2_1",
					bus1: "Z2_1",
					bus2: "Z2_1",
				},
			] as ComponentBody[],
		},
	});
	storeDraft([
		{
			op: "update",
			type: "links",
			name: "K1",
			patch: { bus2: "Z1_3" },
			before: { bus2: "Z2_1" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: false,
			referrers: [],
		},
	]);
	await renderWithRouter({ initialLocation: `${NETWORK}/components/links` });
	await screen.findByTestId(gridTestId.cell("K1", "name"));

	// Assert
	expect(
		within(cell("K1", "bus2")).getByText("Z1_3 is deleted in your draft."),
	).toBeInTheDocument();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Save a new version",
	});
	expect(
		within(
			within(dialog).getByRole("list", {
				name: "References to deleted components",
			}),
		).getByText("K1"),
	).toBeVisible();
	expect(within(dialog).getByRole("button", { name: /^Save/ })).toBeDisabled();
});

test("a Revert that points a live row back at a deleted bus is marked on its cell", async () => {
	// Arrange
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "G1",
			patch: { bus: "Z1_1" },
			before: { bus: "Z2_1" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z2_1",
			cascade: true,
			referrers: [{ type: "generators", name: "G2" }],
		},
	]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("G1", "name"));

	// Act
	await userEvent.click(
		within(cell("G1", "bus")).getByRole("button", {
			name: /^Revert .* of G1$/,
		}),
	);

	// Assert
	expect(
		await within(cell("G1", "bus")).findByText(
			"Z2_1 is deleted in your draft.",
		),
	).toBeInTheDocument();
});

test("a row the plan first reaches at confirm is listed, and the delete waits for another confirm", async () => {
	// Arrange
	arrange({
		fields: {
			buses: BUS_FIELDS,
			generators: GENERATOR_FIELDS,
			stores: [
				{
					...field("generator", { value_type: "string", required: true }),
					references: { ...busReference, component_types: ["Generator"] },
				},
			],
		},
		referencedBy: {
			buses: [{ component_type: "Generator", field: "bus", pattern: null }],
			generators: [
				{ component_type: "Store", field: "generator", pattern: null },
			],
		},
		rows: {
			buses: BUSES,
			generators: GENERATORS,
			stores: [
				{ component_type: "Store", name: "S1", generator: "G2" },
			] as ComponentBody[],
		},
	});
	await open();
	await deleteTicked("Z1_1");
	await screen.findByRole("dialog", { name: "Delete bus Z1_1?" });
	act(() => {
		updateDraft("gb", "zonal", "v7", (current) =>
			editField(
				current,
				{ type: "generators", name: "G2" },
				"bus",
				"Z1_1",
				generator("G2", "Z2_1"),
			),
		);
	});

	// Act
	await confirm();

	// Assert
	expect(
		listed(
			within(await screen.findByRole("dialog", { name: "Delete bus Z1_1?" })),
		),
	).toEqual([expect.stringMatching(/^G2/), expect.stringMatching(/^S1/)]);
	expect(
		((await stored())?.entries ?? []).filter(
			(entry) => (entry as DraftEntry).op === "delete",
		),
	).toEqual([]);

	// Act
	await confirm();

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toContainEqual({
			op: "delete",
			type: "buses",
			name: "Z1_1",
			cascade: true,
			referrers: [
				{ type: "generators", name: "G2" },
				{ type: "stores", name: "S1" },
			],
		}),
	);
});

test("a delete whose draft moved to another version while the dialog was open writes nothing", async () => {
	// Arrange
	await open();
	await deleteTicked("Z1_3");
	await screen.findByRole("dialog", { name: "Delete bus Z1_3?" });
	const MOVED = {
		op: "update",
		type: "buses",
		name: "Z2_1",
		patch: { carrier: "DC" },
		before: { carrier: "AC" },
	} as const;
	act(() => {
		writeDraft("gb", "zonal", { baseVersion: "v8", entries: [MOVED] });
	});

	// Act
	await confirm();

	// Assert
	expect(
		await screen.findByText(
			"The draft moved to another version while the delete was read. Delete again.",
		),
	).toBeVisible();
	expect(await stored()).toMatchObject({ baseVersion: "v8", entries: [MOVED] });
});

test("a delete confirmed while the rows shown are behind the network writes nothing", async () => {
	// Arrange
	const { queryClient } = await open();
	await deleteTicked("Z1_3");
	await screen.findByRole("dialog", { name: "Delete bus Z1_3?" });
	server.use(
		getListComponentsMockHandler(async () => {
			await delay("infinite");
			return { version_id: "v8", items: [], total: 0, limit: null, offset: 0 };
		}),
	);
	act(() => {
		queryClient.setQueryData<Network>(
			getGetNetworkQueryKey("gb", "zonal"),
			(was) => was && { ...was, version_id: "v8" },
		);
	});

	// Act
	await confirm();

	// Assert
	expect(
		await screen.findByText(
			"The network moved to another version while the delete was read. Delete again.",
		),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a renamed bus whose rename reads rows whose results cannot be read still asks", async () => {
	// Arrange
	setUp({
		shapes: [
			{ component_type: "Shape", name: "S1", component: "Bus", idx: "Z1_1" },
		] as ComponentBody[],
	});
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			({ request, params }) =>
				params.type === "shapes" &&
				new URL(request.url).searchParams.get("outputs") === "true"
					? HttpResponse.json(
							{ type: "about:blank", title: "Boom", status: 500 },
							{ status: 500 },
						)
					: undefined,
		),
	);
	storeDraft([
		{
			op: "update",
			type: "buses",
			name: "Z1_1",
			patch: { name: "Z7" },
			before: { name: "Z1_1" },
		},
		{
			op: "update",
			type: "shapes",
			name: "S1",
			patch: { idx: "Z7" },
			before: { idx: "Z1_1" },
		},
	]);
	await open();

	// Act
	await deleteTicked("Z1_1");

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Delete bus Z7?" }),
	).toBeVisible();
});

test("a delete keeps the grid's sort", async () => {
	// Arrange
	await open();
	const header = screen.getByRole("columnheader", { name: /^name/ });
	await userEvent.click(within(header).getByText("name"));
	await userEvent.click(within(header).getByText("name"));
	await waitFor(() =>
		expect(header.getAttribute("aria-sort")).toBe("descending"),
	);

	// Act
	await deleteTicked("Z1_1");
	await confirm();
	await waitFor(() => expect(isDeleted("Z1_1")).toBe(true));

	// Assert
	expect(header.getAttribute("aria-sort")).toBe("descending");
});

test("deleting the only row hands focus to Add", async () => {
	// Arrange
	arrange({
		fields: { buses: BUS_FIELDS },
		rows: { buses: [] },
	});
	storeDraft([{ op: "create", type: "buses", name: "Z9", id: "z9", body: {} }]);
	await renderWithRouter({ initialLocation: `${NETWORK}/components/buses` });
	await screen.findByTestId(gridTestId.cell("Z9", "name"));

	// Act
	await deleteTicked("Z9");

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Add bus" })).toHaveFocus(),
	);
});

test("a deleted row the filter then hides hands focus to Add", async () => {
	// Arrange
	storeDraft([
		{
			op: "update",
			type: "buses",
			name: "Z1_1",
			patch: { name: "Z7" },
			before: { name: "Z1_1" },
		},
	]);
	await open();
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"Z7",
	);
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("Z1_3", "name"))).toBeNull(),
	);

	// Act
	await deleteTicked("Z1_1");
	await confirm();

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Add bus" })).toHaveFocus(),
	);
});

test("the dialog closes once a draft change takes away every row it would delete", async () => {
	// Arrange
	storeDraft([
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
	]);
	await open();
	await screen.findByTestId(gridTestId.cell("Z9", "name"));
	await deleteTicked("Z9");
	await screen.findByRole("dialog", { name: "Delete bus Z9?" });

	// Act
	act(() => {
		updateDraft("gb", "zonal", "v7", (current) => ({
			...current,
			entries: current.entries.filter((entry) => entry.name !== "Z9"),
		}));
	});

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Delete/ })).toBeNull(),
	);
});

const Z1_3_TAKES = [
	{ type: "generators", name: "Z1_3 CCGT" },
	{ type: "generators", name: "Z1_3 solar" },
];

test("a row pointed back at a deleted bus is not swept into an unrelated delete", async () => {
	// Arrange
	setUp({ lines: [] });
	const HELD = {
		op: "delete",
		type: "buses",
		name: "Z1_3",
		cascade: true,
		referrers: Z1_3_TAKES,
	};
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "G1",
			patch: { bus: "Z1_3" },
			before: { bus: "Z2_1" },
		},
		HELD,
	]);
	await open();

	// Act
	await deleteTicked("Z1_1");

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete bus Z1_1?" }),
	);
	expect(dialog.queryByRole("list")).toBeNull();

	// Act
	await confirm(/^Delete 1 component$/);

	// Assert
	expect((await stored())?.entries).toEqual([
		expect.objectContaining({ name: "G1" }),
		HELD,
		{
			op: "delete",
			type: "buses",
			name: "Z1_1",
			cascade: false,
			referrers: [],
		},
	]);
});

const LINE_OFF = line("L", "Z1_3", "Z2_1");
const MOVED_OFF = [
	{ op: "create", type: "buses", name: "B9", id: "b9", body: {} },
	{
		op: "update",
		type: "lines",
		name: "L",
		patch: { bus0: "B9" },
		before: { bus0: "Z1_3" },
	},
	{
		op: "delete",
		type: "buses",
		name: "Z1_3",
		cascade: true,
		referrers: Z1_3_TAKES,
	},
];
const TAKES_LINE = {
	op: "delete",
	type: "buses",
	name: "Z1_3",
	cascade: true,
	referrers: [...Z1_3_TAKES, { type: "lines", name: "L" }],
};

test("deleting the create a line moved to folds the line into the delete its saved end has", async () => {
	// Arrange
	setUp({ lines: [LINE_OFF] });
	storeDraft(MOVED_OFF);
	await open();
	await screen.findByTestId(gridTestId.cell("B9", "name"));

	// Act
	await deleteTicked("B9");
	await confirm();

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([TAKES_LINE]),
	);
});

test("deleting a moved line folds it into the delete its saved end has", async () => {
	// Arrange
	setUp({ lines: [LINE_OFF] });
	storeDraft(MOVED_OFF);
	await renderWithRouter({ initialLocation: `${NETWORK}/components/lines` });
	await screen.findByTestId(gridTestId.cell("L", "name"));

	// Act
	await deleteTicked("L");
	await confirm();

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([MOVED_OFF[0], TAKES_LINE]),
	);
});

test("Cancel after a slow read hands focus back to where the delete started, or the grid", async () => {
	// Arrange
	const release = await holdReferrers();
	await open();
	await userEvent.click(
		(await rowMenu("Z1_3")).getByRole("menuitem", { name: "Delete 1 bus" }),
	);
	release();
	await screen.findByRole("dialog", { name: /^Delete/ });

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(
			screen
				.getByRole("grid", { name: "Buses" })
				.contains(document.activeElement),
		).toBe(true),
	);
});

test("Duplicate counts only the live ticked rows", async () => {
	// Arrange
	storeDraft([
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: false,
			referrers: [],
		},
	]);
	await open();

	// Act
	await tick("Z1_1");
	await tick("Z1_3");

	// Assert
	expect(bar().getByText("1 selected")).toBeVisible();
	expect(bar().getByRole("button", { name: "Duplicate" })).toBeEnabled();
});

test("Cancel after a slow read hands focus back to the bar's Delete, which the read had disabled", async () => {
	// Arrange
	const release = await holdReferrers();
	await open();
	await deleteTicked("Z1_3");
	act(() => (document.activeElement as HTMLElement | null)?.blur());
	release();
	await screen.findByRole("dialog", { name: /^Delete/ });

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(bar().getByRole("button", { name: "Delete" })).toHaveFocus(),
	);
});

test("Save reads a typed reference an update repoints through the row's saved type", async () => {
	// Arrange
	arrange({
		fields: {
			buses: BUS_FIELDS,
			shapes: [
				field("component", { value_type: "string" }),
				{
					...field("idx", { value_type: "string", required: true }),
					references: {
						...busReference,
						component_types: [],
						type_from_field: "component",
					},
				},
			],
		},
		rows: {
			buses: BUSES,
			shapes: [
				{ component_type: "Shape", name: "S1", component: "Bus", idx: "Z2_1" },
			] as ComponentBody[],
		},
	});
	storeDraft([
		{
			op: "update",
			type: "shapes",
			name: "S1",
			patch: { idx: "Z1_3" },
			before: { idx: "Z2_1" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: false,
			referrers: [],
		},
	]);
	await open();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Save a new version",
	});
	expect(
		within(
			await within(dialog).findByRole("list", {
				name: "References to deleted components",
			}),
		).getByText("S1"),
	).toBeVisible();
});

const HELD_Z1_3 = {
	op: "delete",
	type: "buses",
	name: "Z1_3",
	cascade: true,
	referrers: Z1_3_TAKES,
};

test("a chosen line a held delete already takes joins that delete, so the batch deletes it once", async () => {
	// Arrange
	setUp({ lines: [LINE_OFF] });
	storeDraft([HELD_Z1_3]);
	await renderWithRouter({ initialLocation: `${NETWORK}/components/lines` });
	await screen.findByTestId(gridTestId.cell("L", "name"));

	// Act
	await deleteTicked("L");
	await confirm();

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([
			{
				...HELD_Z1_3,
				referrers: [...Z1_3_TAKES, { type: "lines", name: "L" }],
			},
		]),
	);
});

test("a chosen generator a held delete already takes joins that delete", async () => {
	// Arrange
	const HELD = {
		op: "delete",
		type: "buses",
		name: "Z2_1",
		cascade: true,
		referrers: [{ type: "generators", name: "G2" }],
	};
	storeDraft([HELD]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("G1", "name"));

	// Act
	await deleteTicked("G1");
	await confirm();

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([
			{
				...HELD,
				referrers: [
					{ type: "generators", name: "G2" },
					{ type: "generators", name: "G1" },
				],
			},
		]),
	);
});

test("a folded row keeps focus on its name after a keyboard delete from the bar", async () => {
	// Arrange
	setUp({ lines: [line("A0", "Z2_1", "Z2_1"), LINE_OFF] });
	storeDraft([HELD_Z1_3]);
	await renderWithRouter({ initialLocation: `${NETWORK}/components/lines` });
	await screen.findByTestId(gridTestId.cell("L", "name"));
	await tick("L");
	await userEvent.click(cell("A0", "name"));
	bar().getByRole("button", { name: "Delete" }).focus();

	// Act
	await userEvent.keyboard("{Enter}");
	const dialog = within(await screen.findByRole("dialog", { name: /^Delete/ }));
	dialog.getByRole("button", { name: /^Delete \d+ components?$/ }).focus();
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() => expect(cell("L", "name")).toHaveFocus());
});

test("deleting a create removes the creates that require it without asking", async () => {
	// Arrange
	storeDraft([
		{ op: "create", type: "buses", name: "Z9", id: "z9", body: {} },
		{
			op: "create",
			type: "generators",
			name: "G9",
			id: "g9",
			body: { bus: "Z9" },
		},
	]);
	await open();
	await screen.findByTestId(gridTestId.cell("Z9", "name"));

	// Act
	await deleteTicked("Z9");

	// Assert
	await waitFor(async () => expect(await stored()).toBeUndefined());
	expect(screen.queryByRole("dialog", { name: /^Delete/ })).toBeNull();
});

test("a folded tech that the draft renamed takes the tech nodes that name it by its new name", async () => {
	// Arrange
	const nodeReference = {
		...busReference,
		component_types: ["Node"] as string[],
	};
	arrange({
		framework: "calliope",
		types: CALLIOPE,
		fields: {
			nodes: BUS_FIELDS,
			techs: [
				{
					...field("link_from", { value_type: "string", required: true }),
					references: nodeReference,
				},
			],
			tech_nodes: [
				{
					...field("tech", { value_type: "string", required: true }),
					references: { ...busReference, component_types: ["Tech"] },
				},
			],
		},
		referencedBy: {
			nodes: [{ component_type: "Tech", field: "link_from", pattern: null }],
			techs: [{ component_type: "TechNode", field: "tech", pattern: null }],
		},
		rows: {
			nodes: [
				{ component_type: "Node", name: "N" },
				{ component_type: "Node", name: "M" },
			] as ComponentBody[],
			techs: [
				{ component_type: "Tech", name: "T", link_from: "N" },
			] as ComponentBody[],
			tech_nodes: [
				{ component_type: "TechNode", name: "TN", tech: "T" },
			] as ComponentBody[],
		},
	});
	storeDraft([
		{
			op: "update",
			type: "techs",
			name: "T",
			patch: { link_from: "M", name: "T2" },
			before: { link_from: "N", name: "T" },
		},
		{
			op: "update",
			type: "tech_nodes",
			name: "TN",
			patch: { tech: "T2" },
			before: { tech: "T" },
		},
		{ op: "delete", type: "nodes", name: "N", cascade: false, referrers: [] },
	]);
	await renderWithRouter({ initialLocation: `${NETWORK}/components/techs` });
	await screen.findByTestId(gridTestId.cell("T", "name"));

	// Act
	await deleteTicked("T");
	const dialog = within(await screen.findByRole("dialog", { name: /^Delete/ }));

	// Assert
	expect(listed(dialog)).toEqual(["TNTech node · tech"]);

	// Act
	await confirm();

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([
			{
				op: "delete",
				type: "nodes",
				name: "N",
				cascade: true,
				referrers: [
					{ type: "techs", name: "T" },
					{ type: "tech_nodes", name: "TN" },
				],
			},
		]),
	);
});

test("Save checks a typed reference whose row the draft only retypes", async () => {
	// Arrange
	arrange({
		fields: {
			buses: BUS_FIELDS,
			shapes: [
				field("component", { value_type: "string" }),
				{
					...field("idx", { value_type: "string", required: true }),
					references: {
						...busReference,
						component_types: [],
						type_from_field: "component",
					},
				},
			],
		},
		rows: {
			buses: BUSES,
			shapes: [
				{ component_type: "Shape", name: "S1", component: "Line", idx: "Z1_3" },
			] as ComponentBody[],
		},
	});
	storeDraft([
		{
			op: "update",
			type: "shapes",
			name: "S1",
			patch: { component: "Bus" },
			before: { component: "Line" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: false,
			referrers: [],
		},
	]);
	await open();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Save a new version",
	});
	expect(
		within(
			await within(dialog).findByRole("list", {
				name: "References to deleted components",
			}),
		).getByText("S1"),
	).toBeVisible();
});

test("Save waits, with Try again, when the rows the draft changes cannot be read", async () => {
	// Arrange
	arrange({
		fields: {
			buses: BUS_FIELDS,
			shapes: [
				field("component", { value_type: "string" }),
				{
					...field("idx", { value_type: "string", required: true }),
					references: {
						...busReference,
						component_types: [],
						type_from_field: "component",
					},
				},
			],
		},
		rows: {
			buses: BUSES,
			shapes: [
				{ component_type: "Shape", name: "S1", component: "Bus", idx: "Z1_1" },
			] as ComponentBody[],
		},
	});
	storeDraft([
		{
			op: "update",
			type: "shapes",
			name: "S1",
			patch: { idx: "Z2_1" },
			before: { idx: "Z1_1" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: false,
			referrers: [],
		},
	]);
	await open();
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			({ params }) =>
				params.type === "shapes"
					? HttpResponse.json(
							{ type: "about:blank", title: "Boom", status: 500 },
							{ status: 500 },
						)
					: undefined,
		),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Save a new version",
	});
	expect(
		await within(dialog).findByText(
			"The components the draft changes could not be read.",
		),
	).toBeVisible();
	expect(within(dialog).getByRole("button", { name: /^Save/ })).toBeDisabled();
});

test("a create a cascade takes asks nothing of Save", async () => {
	// Arrange
	storeDraft([
		{
			op: "create",
			type: "generators",
			name: "G9",
			id: "g9",
			body: { bus_hint: "Z2_1" },
		},
		{
			op: "update",
			type: "buses",
			name: "Z2_1",
			patch: { carrier: "DC" },
			before: { carrier: "AC" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: true,
			referrers: [{ type: "generators", name: "G9" }],
		},
	]);
	await open();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Save a new version",
	});
	await waitFor(() =>
		expect(within(dialog).getByRole("button", { name: /^Save/ })).toBeEnabled(),
	);
	expect(
		within(dialog).queryByRole("list", { name: "Required fields left empty" }),
	).toBeNull();
});

test("an edit to a type with no typed reference does not wait on its rows", async () => {
	// Arrange
	arrange({
		fields: {
			buses: BUS_FIELDS,
			carriers: [field("color", { value_type: "string" })],
		},
		rows: {
			buses: BUSES,
			carriers: [
				{ component_type: "Carrier", name: "AC", color: "red" },
			] as ComponentBody[],
		},
	});
	storeDraft([
		{
			op: "update",
			type: "carriers",
			name: "AC",
			patch: { color: "blue" },
			before: { color: "red" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: false,
			referrers: [],
		},
	]);
	await open();
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			({ params }) =>
				params.type === "carriers"
					? HttpResponse.json(
							{ type: "about:blank", title: "Boom", status: 500 },
							{ status: 500 },
						)
					: undefined,
		),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Save a new version",
	});
	await waitFor(() =>
		expect(within(dialog).getByRole("button", { name: /^Save/ })).toBeEnabled(),
	);
	expect(
		within(dialog).queryByText(
			"The components the draft changes could not be read.",
		),
	).toBeNull();
});

test("deleting only creates reads no saved rows and says nothing of reading", async () => {
	// Arrange
	storeDraft([{ op: "create", type: "buses", name: "Z9", id: "z9", body: {} }]);
	const read: string[] = [];
	const saved: Record<string, ComponentBody[]> = {
		buses: BUSES,
		generators: GENERATORS,
		lines: LINES,
	};
	server.use(
		getListComponentsMockHandler(({ params }) => {
			const items = saved[String(params.type)] ?? [];
			read.push(String(params.type));
			return {
				version_id: "v7",
				items,
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
	);
	await open();
	await screen.findByTestId(gridTestId.cell("Z9", "name"));
	read.length = 0;

	// Act
	await deleteTicked("Z9");

	// Assert
	await waitFor(async () => expect(await stored()).toBeUndefined());
	expect(read).toEqual([]);
	expect(screen.queryByText(/^Reading what refers to/)).toBeNull();
});

test("after a bulk delete, focus goes to the first deleted row still shown", async () => {
	// Arrange
	storeDraft([
		{
			op: "update",
			type: "buses",
			name: "Z1_1",
			patch: { name: "Z1_3x" },
			before: { name: "Z1_1" },
		},
		{
			op: "update",
			type: "buses",
			name: "Z2_1",
			patch: { name: "Z1_3y" },
			before: { name: "Z2_1" },
		},
	]);
	await open();
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"Z1_3",
	);
	await tick("Z1_3");
	await tick("Z1_1");
	const header = screen.getByRole("columnheader", { name: /^name/ });
	await userEvent.click(within(header).getByText("name"));
	await userEvent.click(within(header).getByText("name"));
	await waitFor(() =>
		expect(header.getAttribute("aria-sort")).toBe("descending"),
	);

	// Act
	await userEvent.click(bar().getByRole("button", { name: "Delete" }));
	await confirm();

	// Assert
	await waitFor(() => expect(cell("Z1_3", "name")).toHaveFocus());
});

test("a create a cascade takes does not make Save wait on its type", async () => {
	// Arrange
	server.use(
		http.get("*/frameworks/:framework/component-types/stores", () =>
			HttpResponse.json(
				{ type: "about:blank", title: "Boom", status: 500 },
				{ status: 500 },
			),
		),
	);
	storeDraft([
		{ op: "create", type: "stores", name: "S9", id: "s9", body: {} },
		{
			op: "update",
			type: "buses",
			name: "Z2_1",
			patch: { carrier: "DC" },
			before: { carrier: "AC" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: true,
			referrers: [{ type: "stores", name: "S9" }],
		},
	]);
	await open();

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Save a new version",
	});
	await waitFor(() =>
		expect(within(dialog).getByRole("button", { name: /^Save/ })).toBeEnabled(),
	);
	expect(within(dialog).queryByRole("alert")).toBeNull();
});

test("folding into a delete that took nothing lists every row its cascade will now take", async () => {
	// Arrange
	setUp({
		lines: [line("L1", "Z1_1", "Z2_1"), line("L2", "Z1_1", "Z2_1")],
	});
	storeDraft([
		{
			op: "update",
			type: "lines",
			name: "L1",
			patch: { bus0: "Z2_1" },
			before: { bus0: "Z1_1" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_1",
			cascade: false,
			referrers: [],
		},
	]);
	await renderWithRouter({ initialLocation: `${NETWORK}/components/lines` });
	await screen.findByTestId(gridTestId.cell("L1", "name"));

	// Act
	await deleteTicked("L1");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete line L1?" }),
	);

	// Assert
	expect(listed(dialog)).toEqual(["L2Line · bus0 · refers to Z1_1"]);
	expect(
		dialog.getByText("1 more component is deleted with it."),
	).toBeVisible();

	// Act
	await confirm();

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([
			{
				op: "delete",
				type: "buses",
				name: "Z1_1",
				cascade: true,
				referrers: [
					{ type: "lines", name: "L1" },
					{ type: "lines", name: "L2" },
				],
			},
		]),
	);
});

test("deleting a create a saved Shape's idx alone points at warns that the Shape will name nothing", async () => {
	// Arrange
	setUp({
		shapes: [
			{ component_type: "Shape", name: "S1", component: "Bus", idx: "Z2_1" },
		] as ComponentBody[],
	});
	storeDraft([
		{ op: "create", type: "buses", name: "B9", id: "b9", body: {} },
		{
			op: "update",
			type: "shapes",
			name: "S1",
			patch: { idx: "B9" },
			before: { idx: "Z2_1" },
		},
	]);
	await open();
	await screen.findByTestId(gridTestId.cell("B9", "name"));

	// Act
	await deleteTicked("B9");

	// Assert
	expect(
		within(
			await screen.findByRole("dialog", { name: "Delete bus B9?" }),
		).getByText("Shape S1's idx will name nothing."),
	).toBeVisible();
});

test("a delete of creates that turns out to need saved rows says it is reading", async () => {
	// Arrange
	setUp({ lines: [LINE_OFF] });
	storeDraft(MOVED_OFF);
	await open();
	await screen.findByTestId(gridTestId.cell("B9", "name"));
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			async ({ params }) => {
				if (params.type === "lines") await held;
				return undefined;
			},
		),
	);

	// Act
	await deleteTicked("B9");

	// Assert
	expect(await screen.findByText("Reading what refers to B9…")).toBeVisible();
	release();
	await confirm();
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([TAKES_LINE]),
	);
});

test("a line moved to a create, deleted with its saved bus, is sent back on that bus", async () => {
	// Arrange
	setUp({ lines: [line("L", "Z1_1", "Z2_1")] });
	storeDraft([
		{ op: "create", type: "buses", name: "B9", id: "b9", body: {} },
		{
			op: "update",
			type: "lines",
			name: "L",
			patch: { bus0: "B9" },
			before: { bus0: "Z1_1" },
		},
	]);
	await open();
	await screen.findByTestId(gridTestId.cell("B9", "name"));

	// Act
	await deleteTicked("Z1_1", "B9");
	await confirm();

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([
			{
				op: "delete",
				type: "buses",
				name: "Z1_1",
				cascade: true,
				referrers: [{ type: "lines", name: "L" }],
			},
		]),
	);
});

test("an unrelated delete leaves a held delete that takes nothing as it is", async () => {
	// Arrange
	const HELD = {
		op: "delete",
		type: "buses",
		name: "Z1_3",
		cascade: false,
		referrers: [],
	};
	const POINTED = {
		op: "update",
		type: "generators",
		name: "G1",
		patch: { bus: "Z1_3" },
		before: { bus: "Z2_1" },
	};
	storeDraft([POINTED, HELD]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("G2", "name"));

	// Act
	await deleteTicked("G2");
	const dialog = within(await screen.findByRole("dialog", { name: /^Delete/ }));

	// Assert
	expect(dialog.queryByRole("list")).toBeNull();

	// Act
	await confirm(/^Delete 1 component$/);

	// Assert
	expect((await stored())?.entries).toEqual([
		POINTED,
		HELD,
		{
			op: "delete",
			type: "generators",
			name: "G2",
			cascade: false,
			referrers: [],
		},
	]);
});

test("a delete of creates beside a held delete that takes nothing asks nothing", async () => {
	// Arrange
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "G1",
			patch: { bus: "Z1_3" },
			before: { bus: "Z2_1" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: false,
			referrers: [],
		},
		{ op: "create", type: "buses", name: "B9", id: "b9", body: {} },
	]);
	await open();
	await screen.findByTestId(gridTestId.cell("B9", "name"));

	// Act
	await deleteTicked("B9");

	// Assert
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("B9", "name"))).toBeNull(),
	);
	expect(screen.queryByRole("dialog", { name: /^Delete/ })).toBeNull();
});

function arrangeCalliope(rows: Record<string, ComponentBody[]>) {
	const required = (types: string[]) => ({
		...busReference,
		component_types: types,
	});
	arrange({
		framework: "calliope",
		types: CALLIOPE,
		fields: {
			nodes: BUS_FIELDS,
			techs: [
				{
					...field("link_from", { value_type: "string", required: true }),
					references: required(["Node"]),
				},
				{
					...field("link_to", { value_type: "string" }),
					references: required(["Node"]),
				},
			],
			tech_nodes: [
				{
					...field("tech", { value_type: "string", required: true }),
					references: required(["Tech"]),
				},
				{
					...field("node", { value_type: "string", required: true }),
					references: required(["Node"]),
				},
			],
		},
		referencedBy: {
			nodes: [
				{ component_type: "Tech", field: "link_from", pattern: null },
				{ component_type: "Tech", field: "link_to", pattern: null },
				{ component_type: "TechNode", field: "node", pattern: null },
			],
			techs: [{ component_type: "TechNode", field: "tech", pattern: null }],
		},
		rows,
	});
}

const node = (name: string) =>
	({ component_type: "Node", name }) as ComponentBody;

const tech = (name: string, linkFrom: string) =>
	({ component_type: "Tech", name, link_from: linkFrom }) as ComponentBody;

const techNode = (name: string, of: string, at: string) =>
	({ component_type: "TechNode", name, tech: of, node: at }) as ComponentBody;

async function openType(type: string, row: string) {
	await renderWithRouter({ initialLocation: `${NETWORK}/components/${type}` });
	await screen.findByTestId(gridTestId.cell(row, "name"));
}

test("a saved row a cascade reaches only through a create it strikes is deleted on its own, so Save names no create it leaves out", async () => {
	// Arrange
	arrangeCalliope({
		nodes: [node("N"), node("M")],
		techs: [tech("T0", "M")],
		tech_nodes: [techNode("TN", "T0", "M")],
	});
	storeDraft([
		{
			op: "create",
			type: "techs",
			name: "T",
			id: "t",
			body: { link_from: "N" },
		},
		{
			op: "update",
			type: "tech_nodes",
			name: "TN",
			patch: { tech: "T" },
			before: { tech: "T0" },
		},
	]);
	await openType("nodes", "N");

	// Act
	await deleteTicked("N");
	const dialog = within(await screen.findByRole("dialog", { name: /^Delete/ }));

	// Assert
	expect(listed(dialog).map((row) => row?.split("Tech")[0])).toEqual([
		"T",
		"TN",
	]);

	// Act
	await confirm();

	// Assert
	const record = await stored();
	expect(
		toBatch(
			{ baseVersion: "v7", entries: (record?.entries ?? []) as DraftEntry[] },
			"Title",
			"",
		).batch.operations,
	).toEqual([
		{ op: "delete", type: "nodes", name: "N", cascade: true },
		{ op: "delete", type: "tech_nodes", name: "TN" },
	]);
});

test("Restore of a root brings back a row its delete took only through a create it strikes", async () => {
	// Arrange
	arrangeCalliope({
		nodes: [node("N"), node("M")],
		techs: [tech("T0", "M")],
		tech_nodes: [techNode("TN", "T0", "M")],
	});
	const CREATED_T = {
		op: "create",
		type: "techs",
		name: "T",
		id: "t",
		body: { link_from: "N" },
	};
	storeDraft([
		CREATED_T,
		{
			op: "update",
			type: "tech_nodes",
			name: "TN",
			patch: { tech: "T" },
			before: { tech: "T0" },
		},
	]);
	await openType("nodes", "N");
	await deleteTicked("N");
	await confirm();

	// Act
	await userEvent.click(
		(await rowMenu("N")).getByRole("menuitem", { name: "Restore row" }),
	);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([CREATED_T]),
	);
});

test("Restore of one root leaves a row the other took only through a create it strikes deleted, so Save names no create it leaves out", async () => {
	// Arrange
	arrangeCalliope({
		nodes: [node("N"), node("M")],
		techs: [tech("T0", "M")],
		tech_nodes: [techNode("TN", "T0", "M")],
	});
	storeDraft([
		{
			op: "create",
			type: "techs",
			name: "T",
			id: "t",
			body: { link_from: "N" },
		},
		{
			op: "update",
			type: "tech_nodes",
			name: "TN",
			patch: { tech: "T" },
			before: { tech: "T0" },
		},
	]);
	await openType("nodes", "N");
	await deleteTicked("N", "M");
	await confirm();

	// Act
	await userEvent.click(
		(await rowMenu("M")).getByRole("menuitem", { name: "Restore row" }),
	);

	// Assert
	await waitFor(() => expect(isDeleted("M")).toBe(false));
	const record = await stored();
	expect(
		toBatch(
			{ baseVersion: "v7", entries: (record?.entries ?? []) as DraftEntry[] },
			"Title",
			"",
		).batch.operations,
	).toEqual([
		{ op: "delete", type: "tech_nodes", name: "TN" },
		{ op: "delete", type: "nodes", name: "N", cascade: true },
	]);
});

test("Restore of a held delete that also takes a row another delete took only through a create it strikes leaves that row deleted", async () => {
	// Arrange
	arrangeCalliope({
		nodes: [node("N"), node("M"), node("K")],
		techs: [tech("T0", "K")],
		tech_nodes: [techNode("S", "T0", "M")],
	});
	storeDraft([
		{
			op: "create",
			type: "techs",
			name: "T",
			id: "t",
			body: { link_from: "N" },
		},
		{
			op: "update",
			type: "tech_nodes",
			name: "S",
			patch: { tech: "T", node: "K" },
			before: { tech: "T0", node: "M" },
		},
		{ op: "delete", type: "nodes", name: "M", cascade: false, referrers: [] },
	]);
	await openType("nodes", "N");
	await deleteTicked("N");
	await confirm();

	// Act
	await userEvent.click(
		(await rowMenu("M")).getByRole("menuitem", { name: "Restore row" }),
	);

	// Assert
	await waitFor(() => expect(isDeleted("M")).toBe(false));
	const record = await stored();
	expect(
		toBatch(
			{ baseVersion: "v7", entries: (record?.entries ?? []) as DraftEntry[] },
			"Title",
			"",
		).batch.operations,
	).toEqual([
		{ op: "delete", type: "tech_nodes", name: "S" },
		{ op: "delete", type: "nodes", name: "N", cascade: true },
	]);
});

test("a saved row a chosen root reaches only through a deleted create is deleted as a root of its own", async () => {
	// Arrange
	arrangeCalliope({
		nodes: [node("R"), node("M")],
		techs: [tech("T0", "M")],
		tech_nodes: [techNode("P", "T0", "M")],
	});
	storeDraft([
		{ op: "create", type: "nodes", name: "X", id: "x", body: {} },
		{
			op: "create",
			type: "techs",
			name: "C",
			id: "c",
			body: { link_from: "X", link_to: "R" },
		},
		{
			op: "update",
			type: "tech_nodes",
			name: "P",
			patch: { tech: "C" },
			before: { tech: "T0" },
		},
	]);
	await openType("nodes", "R");
	await screen.findByTestId(gridTestId.cell("X", "name"));

	// Act
	await deleteTicked("X", "R");
	const dialog = within(await screen.findByRole("dialog", { name: /^Delete/ }));

	// Assert
	expect(listed(dialog).map((row) => row?.split("Tech")[0])).toEqual([
		"C",
		"P",
	]);

	// Act
	await confirm();

	// Assert
	const record = await stored();
	expect(
		toBatch(
			{ baseVersion: "v7", entries: (record?.entries ?? []) as DraftEntry[] },
			"Title",
			"",
		).batch.operations,
	).toEqual([
		{ op: "delete", type: "nodes", name: "R" },
		{ op: "delete", type: "tech_nodes", name: "P" },
	]);
});

test("a held delete whose root a widened delete now takes joins it, so the batch deletes that row once", async () => {
	// Arrange
	arrangeCalliope({
		nodes: [node("A"), node("B"), node("C")],
		techs: [tech("X", "A"), tech("T", "C")],
		tech_nodes: [techNode("TB", "T", "B")],
	});
	const MOVED_T = {
		op: "update",
		type: "techs",
		name: "T",
		patch: { link_from: "A" },
		before: { link_from: "C" },
	};
	storeDraft([
		{
			op: "update",
			type: "techs",
			name: "X",
			patch: { link_from: "C" },
			before: { link_from: "A" },
		},
		{ op: "delete", type: "nodes", name: "A", cascade: false, referrers: [] },
		{
			op: "delete",
			type: "tech_nodes",
			name: "TB",
			cascade: false,
			referrers: [],
		},
		MOVED_T,
	]);
	await openType("techs", "X");

	// Act
	await deleteTicked("X");
	await confirm();

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([
			{
				op: "delete",
				type: "nodes",
				name: "A",
				cascade: true,
				referrers: [
					{ type: "techs", name: "X" },
					{ type: "techs", name: "T" },
					{ type: "tech_nodes", name: "TB" },
				],
			},
			MOVED_T,
		]),
	);
});

test("Restore of a row an earlier delete also takes brings back that delete too", async () => {
	// Arrange
	setUp({ lines: [line("L", "Z1_1", "Z2_1")] });
	const MOVED_L = {
		op: "update",
		type: "lines",
		name: "L",
		patch: { bus0: "Z1_3" },
		before: { bus0: "Z1_1" },
	};
	storeDraft([
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: true,
			referrers: Z1_3_TAKES,
		},
		MOVED_L,
	]);
	const { router } = await open();
	await deleteTicked("Z2_1");
	await confirm();
	await act(async () =>
		router.navigate({ href: `${NETWORK}/components/lines` }),
	);
	await screen.findByTestId(gridTestId.cell("L", "name"));

	// Act
	await userEvent.click(
		(await rowMenu("L")).getByRole("menuitem", { name: "Restore row" }),
	);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toEqual([MOVED_L]),
	);
});

test("Restore of a row the dialog lists takes back every held delete that would take it", async () => {
	// Arrange
	const LINK_FIELDS: FieldDescription[] = ["bus0", "bus1", "bus2"].map(
		(name) => ({
			...field(name, { value_type: "string", required: true }),
			references: busReference,
		}),
	);
	arrange({
		fields: {
			buses: BUS_FIELDS,
			generators: GENERATOR_FIELDS,
			links: LINK_FIELDS,
		},
		referencedBy: {
			buses: [
				{ component_type: "Generator", field: "bus", pattern: null },
				{ component_type: "Link", field: "bus0", pattern: null },
				{ component_type: "Link", field: "bus1", pattern: null },
				{ component_type: "Link", field: "bus2", pattern: null },
			],
		},
		rows: {
			buses: BUSES,
			generators: GENERATORS,
			links: [
				{
					component_type: "Link",
					name: "K",
					bus0: "Z1_3",
					bus1: "Z2_1",
					bus2: "Z1_1",
				},
			] as ComponentBody[],
		},
	});
	storeDraft([
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: true,
			referrers: Z1_3_TAKES,
		},
		{
			op: "delete",
			type: "buses",
			name: "Z2_1",
			cascade: true,
			referrers: [
				{ type: "generators", name: "G1" },
				{ type: "generators", name: "G2" },
			],
		},
	]);
	const { router } = await open();
	await deleteTicked("Z1_1");
	expect(
		listed(within(await screen.findByRole("dialog", { name: /^Delete/ }))),
	).toEqual(["KLink · bus2"]);
	await confirm();
	await act(async () =>
		router.navigate({ href: `${NETWORK}/components/links` }),
	);
	await screen.findByTestId(gridTestId.cell("K", "name"));

	// Act
	await userEvent.click(
		(await rowMenu("K")).getByRole("menuitem", { name: "Restore row" }),
	);

	// Assert
	await waitFor(async () => expect(await stored()).toBeUndefined());
	expect(isDeleted("K")).toBe(false);
});

test("a create an Undo strikes again while the referrers are read is left out of the delete, so Restore still brings it back", async () => {
	// Arrange
	const G9 = { type: "generators", name: "G9" };
	const CREATE = {
		op: "create",
		type: "generators",
		name: "G9",
		id: "g9",
		body: { bus: "Z1_1" },
	};
	const HELD = {
		op: "delete",
		type: "buses",
		name: "Z1_1",
		cascade: true,
		referrers: [G9],
	};
	storeDraft([CREATE, HELD]);
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetComponentReferrersMockHandler(async () => {
			await held;
			return NONE;
		}),
	);
	await openType("generators", "G9");
	await waitFor(() => expect(isDeleted("G9")).toBe(true));
	await userEvent.click(
		(await rowMenu("G9")).getByRole("menuitem", { name: "Restore row" }),
	);
	await waitFor(() => expect(isDeleted("G9")).toBe(false));
	await deleteTicked("G9", "G1");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	await waitFor(() => expect(isDeleted("G9")).toBe(true));
	release();
	await confirm(/^Delete 1 component$/);

	// Assert
	expect((await stored())?.entries).toEqual([
		CREATE,
		HELD,
		{
			op: "delete",
			type: "generators",
			name: "G1",
			cascade: false,
			referrers: [],
		},
	]);
});

test("a row two held deletes now take lists each field with the component it refers to", async () => {
	// Arrange
	setUp({
		lines: [line("L1", "Z1_1", "Z2_1"), line("L2", "Z1_1", "Z2_1")],
	});
	storeDraft([
		{
			op: "update",
			type: "lines",
			name: "L1",
			patch: { bus0: "Z1_3", bus1: "Z1_3" },
			before: { bus0: "Z1_1", bus1: "Z2_1" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_1",
			cascade: false,
			referrers: [],
		},
		{
			op: "delete",
			type: "buses",
			name: "Z2_1",
			cascade: false,
			referrers: [],
		},
	]);
	await openType("lines", "L1");

	// Act
	await deleteTicked("L1");

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete line L1?" }),
	);
	expect(listed(dialog)).toEqual([
		"L2Line · bus0 · refers to Z1_1 · bus1 · refers to Z2_1",
		"G1Generator · bus · refers to Z2_1",
		"G2Generator · bus · refers to Z2_1",
	]);
});

test("a row that refers to a target and that a held delete now takes lists both, each field with its component", async () => {
	// Arrange
	setUp({ lines: [line("L", "Z1_1", "Z2_1")] });
	storeDraft([
		{ op: "create", type: "buses", name: "Z9", id: "z9", body: {} },
		{
			op: "update",
			type: "lines",
			name: "L",
			patch: { bus0: "Z9" },
			before: { bus0: "Z1_1" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_1",
			cascade: true,
			referrers: [],
		},
	]);
	await openType("buses", "Z9");

	// Act
	await deleteTicked("Z2_1", "Z9");

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete 2 buses?" }),
	);
	expect(listed(dialog)).toEqual([
		"G1Generator · bus",
		"G2Generator · bus",
		"LLine · bus1 · bus0 · refers to Z1_1",
	]);
});

test("a delete that takes a row through another does not say that row refers to the target", async () => {
	// Arrange
	setUp({ storesNameGenerators: true });
	storeDraft([
		{
			op: "create",
			type: "stores",
			name: "S9",
			id: "s9",
			body: { generator: "G1" },
		},
	]);
	await open();

	// Act
	await deleteTicked("Z2_1");

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete bus Z2_1?" }),
	);
	expect(listed(dialog)).toEqual([
		"G1Generator · bus",
		"G2Generator · bus",
		"S9Store · Added in your draft",
	]);
	expect(
		dialog.getByText("3 more components are deleted with it."),
	).toBeVisible();
});

test("a bulk delete reads what refers to its type once, not once for each row", async () => {
	// Arrange
	await open();

	// Act
	await deleteTicked("Z1_1", "Z1_3", "Z2_1");

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete 3 buses?" }),
	);
	expect(
		dialog.getByRole("button", { name: "Delete 9 components" }),
	).toBeVisible();
	expect(asked).toHaveLength(1);
});

// Holds each read of `held`'s description until `release`.
function holdDescription(held: string) {
	let release = () => {};
	const until = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.get(
			"*/frameworks/:framework/component-types/:type",
			async ({ params }) => {
				if (params.type === held) await until;
				return undefined;
			},
		),
	);
	return () => release();
}

test("a field an edit points at the bus while the confirm reads run is listed, and the delete waits for another confirm", async () => {
	// Arrange
	const release = holdDescription("stores");
	await open();
	await deleteTicked("Z1_1");
	await screen.findByRole("dialog", { name: "Delete bus Z1_1?" });
	act(() => {
		updateDraft("gb", "zonal", "v7", (current) => ({
			...current,
			entries: [
				...current.entries,
				{
					op: "delete",
					type: "stores",
					name: "S1",
					cascade: false,
					referrers: [],
				},
			],
		}));
	});
	await confirm(/^Delete 1 component$/);
	act(() => {
		updateDraft("gb", "zonal", "v7", (current) =>
			editField(
				current,
				{ type: "generators", name: "G1" },
				"bus_hint",
				"Z1_1",
				generator("G1", "Z2_1"),
			),
		);
	});

	// Act
	release();

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete bus Z1_1?" }),
	);
	expect(
		dialog.getByText("Generator G1's bus_hint will name nothing."),
	).toBeVisible();
	expect(
		((await stored())?.entries ?? []).filter(
			(entry) => (entry as DraftEntry).type === "buses",
		),
	).toEqual([]);

	// Act
	await confirm(/^Delete 1 component$/);

	// Assert
	await waitFor(async () =>
		expect((await stored())?.entries).toContainEqual({
			op: "delete",
			type: "buses",
			name: "Z1_1",
			cascade: false,
			referrers: [],
		}),
	);
});

test("a delete an Undo leaves with nothing to remove while it is read adds no Undo step", async () => {
	// Arrange
	const { queryClient } = await open();
	const undo = () =>
		userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));
	await userEvent.click(screen.getByRole("button", { name: "Add bus" }));
	await screen.findByTestId(gridTestId.cell("New bus 1", "name"));
	await userEvent.click(screen.getByRole("button", { name: "Add bus" }));
	await screen.findByTestId(gridTestId.cell("New bus 2", "name"));
	const release = holdDescription("lines");
	queryClient.removeQueries({
		queryKey: componentTypeQueryOptions("pypsa", "lines").queryKey,
	});
	await deleteTicked("New bus 2");
	await undo();
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("New bus 2", "name")),
		).toBeNull(),
	);
	release();
	await waitFor(() =>
		expect(
			queryClient.getQueryData(
				componentTypeQueryOptions("pypsa", "lines").queryKey,
			),
		).toBeDefined(),
	);
	await act(async () => draftsSettled());

	// Act
	await undo();

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("New bus 1", "name")),
		).toBeNull(),
	);
});

test("a delete of creates whose page is left during its first read opens no reading toast", async () => {
	// Arrange
	setUp({ lines: [LINE_OFF], storesNameGenerators: true });
	storeDraft([
		...MOVED_OFF,
		{
			op: "create",
			type: "generators",
			name: "G9",
			id: "g9",
			body: { bus: "B9" },
		},
	]);
	const { router, queryClient } = await open();
	await screen.findByTestId(gridTestId.cell("B9", "name"));
	const release = holdDescription("stores");
	let releaseLines = () => {};
	const linesHeld = new Promise<void>((resolve) => {
		releaseLines = resolve;
	});
	let linesRead = false;
	server.use(
		http.get(
			"*/projects/:project/networks/:name/components/:type",
			async ({ params }) => {
				if (params.type !== "lines") return undefined;
				linesRead = true;
				await linesHeld;
				return undefined;
			},
		),
	);
	await deleteTicked("B9");
	await act(async () => router.navigate({ href: NETWORK }));

	// Act
	release();

	// Assert
	await waitFor(() => expect(linesRead).toBe(true));
	expect(screen.queryByText("Reading what refers to B9…")).toBeNull();

	// Act
	releaseLines();

	// Assert
	await waitFor(() => expect(queryClient.isFetching()).toBe(0));
	await act(async () => draftsSettled());
	expect(screen.queryByText("Reading what refers to B9…")).toBeNull();
	expect(screen.queryByRole("dialog")).toBeNull();
});

test("a Save refusal of a deleted row shows on its struck name", async () => {
	// Arrange
	storeDraft([
		{
			op: "delete",
			type: "buses",
			name: "Z1_1",
			cascade: false,
			referrers: [],
		},
	]);
	await open();
	await waitFor(() => expect(isDeleted("Z1_1")).toBe(true));

	// Act
	act(() =>
		useSaveVersion.getState().refuse(KEY, [
			{
				entry: { type: "buses", name: "Z1_1" },
				field: undefined,
				message: "Z1_1 is still referred to.",
				part: "components",
				sentOp: "delete",
			},
		]),
	);

	// Assert
	await waitFor(() =>
		expect(
			within(cell("Z1_1", "name")).getByText(
				"Refused: Z1_1 is still referred to.",
			),
		).toBeInTheDocument(),
	);
	expect(isDeleted("Z1_1")).toBe(true);
});

test("a row's right-click menu offers no row actions while the rows shown are behind the network", async () => {
	// Arrange
	const { queryClient } = await open();
	const duplicateOffered = async () => {
		await userEvent.pointer({
			keys: "[MouseRight]",
			target: cell("Z1_1", "name"),
		});
		const offered = screen.queryByRole("menuitem", { name: "Duplicate…" });
		await userEvent.keyboard("{Escape}");
		return offered !== null;
	};
	expect(await duplicateOffered()).toBe(true);
	server.use(
		getListComponentsMockHandler(async () => {
			await delay("infinite");
			return { version_id: "v8", items: [], total: 0, limit: null, offset: 0 };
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
	await waitFor(async () => expect(await duplicateOffered()).toBe(false));
});

test("leaving the page while a delete is read closes its reading toast", async () => {
	// Arrange
	const release = await holdReferrers();
	onTestFinished(release);
	const { router } = await open();
	await deleteTicked("Z1_3");
	expect(await screen.findByText("Reading what refers to Z1_3…")).toBeVisible();

	// Act
	await act(async () => router.navigate({ href: NETWORK }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByText("Reading what refers to Z1_3…")).toBeNull(),
	);
});

test("a saved row's typed reference another tab points at the create while the dialog is open is listed, and the delete waits for another confirm", async () => {
	// Arrange
	const SHAPE = {
		component_type: "Shape",
		name: "S1",
		component: "Bus",
		idx: "Z2_1",
	} as ComponentBody;
	setUp({ shapes: [SHAPE] });
	storeDraft([
		{ op: "create", type: "buses", name: "B9", id: "b9", body: {} },
		{
			op: "create",
			type: "generators",
			name: "G9",
			id: "g9",
			body: { bus: "Z2_1", bus_hint: "B9" },
		},
	]);
	await open();
	await screen.findByTestId(gridTestId.cell("B9", "name"));
	await deleteTicked("B9");
	await screen.findByRole("dialog", { name: "Delete bus B9?" });
	act(() => {
		updateDraft("gb", "zonal", "v7", (current) =>
			editField(current, { type: "shapes", name: "S1" }, "idx", "B9", SHAPE),
		);
	});

	// Act
	await confirm(/^Delete/);

	// Assert
	expect(
		await within(
			await screen.findByRole("dialog", { name: "Delete bus B9?" }),
		).findByText("Shape S1's idx will name nothing."),
	).toBeVisible();
	expect((await stored())?.entries).toContainEqual(
		expect.objectContaining({ op: "create", name: "B9" }),
	);
});

test("a delete of creates whose draft moved to another version while it was read writes nothing", async () => {
	// Arrange
	setUp({ storesNameGenerators: true });
	const B9 = {
		op: "create",
		type: "buses",
		name: "B9",
		id: "b9",
		body: {},
	} as const;
	storeDraft([
		B9,
		{
			op: "create",
			type: "generators",
			name: "G9",
			id: "g9",
			body: { bus: "B9" },
		},
	]);
	await open();
	await screen.findByTestId(gridTestId.cell("B9", "name"));
	const release = holdDescription("stores");
	onTestFinished(release);
	await deleteTicked("B9");
	act(() => {
		writeDraft("gb", "zonal", { baseVersion: "v8", entries: [B9] });
	});

	// Act
	release();

	// Assert
	expect(
		await screen.findByText(
			"The draft moved to another version while the delete was read. Delete again.",
		),
	).toBeVisible();
	expect(await stored()).toMatchObject({ baseVersion: "v8", entries: [B9] });
});

test("Save says the components the draft changes could not be read when only an updated row's type fails", async () => {
	// Arrange
	setUp({
		shapes: [
			{ component_type: "Shape", name: "S1", component: "Bus", idx: "Z2_1" },
		] as ComponentBody[],
	});
	storeDraft([
		{
			op: "update",
			type: "shapes",
			name: "S1",
			patch: { idx: "Z1_1" },
			before: { idx: "Z2_1" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: false,
			referrers: [],
		},
	]);
	server.use(
		http.get("*/frameworks/:framework/component-types/:type", ({ params }) =>
			params.type === "shapes"
				? HttpResponse.json(
						{ type: "about:blank", title: "Boom", status: 500 },
						{ status: 500 },
					)
				: undefined,
		),
	);
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "Save a new version",
	});
	expect(
		await within(dialog).findByText(
			"The components the draft changes could not be read.",
		),
	).toBeVisible();
	expect(
		within(dialog).queryByText(
			"The fields of the components the draft adds could not be read.",
		),
	).toBeNull();
});

test("a struck referrer shows the name a rename in the draft gives what it points at", async () => {
	// Arrange
	setUp({ lines: [LINE_OFF] });
	storeDraft([
		{
			op: "update",
			type: "buses",
			name: "Z2_1",
			patch: { name: "Z8" },
			before: { name: "Z2_1" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: true,
			referrers: [{ type: "lines", name: "L" }],
		},
	]);

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/components/lines` });
	await screen.findByTestId(gridTestId.cell("L", "name"));

	// Assert
	await waitFor(() => expect(cell("L", "bus1")).toHaveTextContent("Z8"));
	expect(isDeleted("L")).toBe(true);
});

test("a create a cascade strikes is still marked as added in the draft", async () => {
	// Arrange
	storeDraft([
		{
			op: "create",
			type: "generators",
			name: "G9",
			id: "g9",
			body: { bus: "Z1_1" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_1",
			cascade: true,
			referrers: [{ type: "generators", name: "G9" }],
		},
	]);

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("G9", "name"));

	// Assert
	expect(isDeleted("G9")).toBe(true);
	expect(
		within(cell("G9", "name")).getByText("Added in your draft"),
	).toBeInTheDocument();
});

test("a delete in a draft of only series changes reads what refers to the bus at the draft's version", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v6",
		entries: [],
		series: { buses: { v_mag_pu_set: { Z1_1: { "0": "1.02" } } } },
	});
	const versions: (string | null)[] = [];
	server.use(
		getGetComponentReferrersMockHandler(({ request }) => {
			versions.push(new URL(request.url).searchParams.get("version"));
			return { ...NONE, version_id: "v6" };
		}),
	);
	await open();

	// Act
	await deleteTicked("Z1_3");

	// Assert
	await waitFor(() => expect(versions).not.toEqual([]));
	expect(versions).toEqual(["v6"]);
});

test("a listed line an edit points at the bus through another field while the confirm reads run is listed again, and the delete waits for another confirm", async () => {
	// Arrange
	const release = holdDescription("stores");
	await open();
	await deleteTicked("Z1_3");
	await screen.findByRole("dialog", { name: "Delete bus Z1_3?" });
	act(() => {
		updateDraft("gb", "zonal", "v7", (current) => ({
			...current,
			entries: [
				...current.entries,
				{
					op: "delete",
					type: "stores",
					name: "S1",
					cascade: false,
					referrers: [],
				},
			],
		}));
	});
	await confirm();
	const swapped = line("Z1_3-Z1_2", "Z1_3", "Z1_2");
	act(() => {
		updateDraft("gb", "zonal", "v7", (current) =>
			editField(
				editField(
					current,
					{ type: "lines", name: "Z1_3-Z1_2" },
					"bus0",
					"Z1_2",
					swapped,
				),
				{ type: "lines", name: "Z1_3-Z1_2" },
				"bus1",
				"Z1_3",
				swapped,
			),
		);
	});

	// Act
	release();

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete bus Z1_3?" }),
	);
	const listed = dialog
		.getByRole("list", { name: "Deleted with it" })
		.querySelectorAll("li");
	expect([...listed].map((each) => each.textContent)).toContain(
		"Z1_3-Z1_2Line · bus1",
	);
	expect(
		((await stored())?.entries ?? []).filter(
			(entry) => (entry as DraftEntry).type === "buses",
		),
	).toEqual([]);
});

test("a Save refusal of a field that points at a deleted component is the cell's hover text", async () => {
	// Arrange
	storeDraft([
		{
			op: "update",
			type: "generators",
			name: "G1",
			patch: { bus: "Z1_3" },
			before: { bus: "Z2_1" },
		},
		{
			op: "delete",
			type: "buses",
			name: "Z1_3",
			cascade: false,
			referrers: [],
		},
	]);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await waitFor(() =>
		expect(
			within(cell("G1", "bus")).getByText("Z1_3 is deleted in your draft."),
		).toBeInTheDocument(),
	);

	// Act
	act(() =>
		useSaveVersion.getState().refuse(KEY, [
			{
				entry: { type: "generators", name: "G1" },
				field: "bus",
				message: "Bus Z1_3 does not exist.",
				part: "components",
				sentOp: "update",
			},
		]),
	);

	// Assert
	await waitFor(() =>
		expect(
			within(cell("G1", "bus")).getByText("Z1_3").closest("[title]"),
		).toHaveAttribute("title", "Bus Z1_3 does not exist."),
	);
	expect(
		within(cell("G1", "bus")).getByText("Z1_3 is deleted in your draft."),
	).toBeInTheDocument();
});

test("a slow quiet delete leaves focus on the filter the user moved to while it was read", async () => {
	// Arrange
	storeDraft([
		{ op: "create", type: "buses", name: "Z9", id: "z9", body: {} },
		{ op: "create", type: "buses", name: "Z8", id: "z8", body: {} },
	]);
	const release = holdDescription("generators");
	await open();
	await screen.findByTestId(gridTestId.cell("Z9", "name"));
	await deleteTicked("Z9");
	const filter = screen.getByRole("searchbox", { name: "Filter rows" });
	await userEvent.click(filter);

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("Z9", "name"))).toBeNull(),
	);
	await act(async () => draftsSettled());
	expect(filter).toHaveFocus();
});

test("a slow quiet delete in Full view leaves focus on the filter the user moved to while it was read", async () => {
	// Arrange
	storeDraft([
		{ op: "create", type: "buses", name: "Z9", id: "z9", body: {} },
		{ op: "create", type: "buses", name: "Z8", id: "z8", body: {} },
	]);
	const release = holdDescription("generators");
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	await screen.findByTestId(gridTestId.cell("Z9", "name"));
	await deleteTicked("Z9");
	const filter = screen.getByRole("searchbox", { name: "Filter rows" });
	await userEvent.click(filter);

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("Z9", "name"))).toBeNull(),
	);
	await act(async () => draftsSettled());
	expect(filter).toHaveFocus();
});

test("a listed generator an edit renames while the confirm reads run is listed again under its new name, and the delete waits for another confirm", async () => {
	// Arrange
	const release = holdDescription("stores");
	await open();
	await deleteTicked("Z1_3");
	await screen.findByRole("dialog", { name: "Delete bus Z1_3?" });
	act(() => {
		updateDraft("gb", "zonal", "v7", (current) => ({
			...current,
			entries: [
				...current.entries,
				{
					op: "delete",
					type: "stores",
					name: "S1",
					cascade: false,
					referrers: [],
				},
			],
		}));
	});
	await confirm();
	act(() => {
		updateDraft("gb", "zonal", "v7", (current) =>
			editField(
				current,
				{ type: "generators", name: "Z1_3 solar" },
				"name",
				"Z1_3 pv",
				GENERATORS.find((each) => each.name === "Z1_3 solar"),
			),
		);
	});

	// Act
	release();

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete bus Z1_3?" }),
	);
	const listed = dialog
		.getByRole("list", { name: "Deleted with it" })
		.querySelectorAll("li");
	expect([...listed].map((each) => each.textContent)).toContain(
		"Z1_3 pvGenerator · bus",
	);
	expect(
		((await stored())?.entries ?? []).filter(
			(entry) => (entry as DraftEntry).type === "buses",
		),
	).toEqual([]);
});
