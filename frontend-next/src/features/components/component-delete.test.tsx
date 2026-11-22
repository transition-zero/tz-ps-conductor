import { getGetComponentReferrersMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	ComponentReferrers,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkComponentTypesQueryKey } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { componentTypeQueryOptions } from "@/features/components/utils";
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

function setUp({
	lines = LINES,
	shapes = [] as ComponentBody[],
	shapesNameGenerators = false,
} = {}) {
	arrange({
		fields: {
			buses: BUS_FIELDS,
			generators: GENERATOR_FIELDS,
			lines: LINE_FIELDS,
			shapes: SHAPE_FIELDS,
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
		},
		rows: { buses: BUSES, generators: GENERATORS, lines, shapes },
	});
}

beforeEach(() => {
	localStorage.clear();
	asked = [];
	setUp();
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
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| { entries: unknown[] }
		| undefined;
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
	await act(() => draftsSettled());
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
	await act(() =>
		router.navigate({ href: `${NETWORK}/components/generators` }),
	);
	await screen.findByTestId(gridTestId.cell("G9", "name"));

	// Assert
	await waitFor(() => expect(isDeleted("G9")).toBe(true));

	// Act
	await act(() => router.navigate({ href: `${NETWORK}/components/buses` }));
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
	await act(() => router.navigate({ href: `${NETWORK}/components/lines` }));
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
