import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetNetworkMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkComponentTypeMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse } from "msw";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { COLOUR_SEQUENCE } from "@/features/components/colour-sequence";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	updateDraft,
} from "@/features/drafts/store";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { arrange, field, GENERIC, NETWORK, PYPSA } from "@/test/components";
import { cellOf, checkboxOf, findCellOf, queryCellOf } from "@/test/grid-rows";
import {
	holdIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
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

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("carrier", { value_type: "string", rank: 2 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
];

const GENERATORS = [
	{ component_type: "Generator", name: "Z1 gas", bus: "Z1", p_nom: 1600 },
	{ component_type: "Generator", name: "New generator 1", bus: "Z2" },
] as ComponentBody[];

function setUp(generators = GENERATORS) {
	arrange({
		fields: { generators: FIELDS, stores: FIELDS },
		rows: { generators, stores: [] },
		versionRows: { generators },
	});
}

beforeEach(() => {
	overviewReads();
	localStorage.clear();
	setUp();
});

async function openSave() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);
	return within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
}

function storeCreate(body: object) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [{ op: "create", type: "generators", name: "G9", id: "g9", body }],
		series: {},
	});
}

async function open(path = `${NETWORK}/components/generators`) {
	const rendered = await renderWithRouter({ initialLocation: path });
	await findCellOf("Z1 gas", "name");
	return rendered;
}

const cell = cellOf;

async function stored() {
	await act(async () => draftsSettled());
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

test("an added row shows after the saved rows, in the order added, and takes focus", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));
	await waitFor(() => expect(cell("New generator 2", "name")).toHaveFocus());
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	await waitFor(() => expect(cell("New generator 3", "name")).toHaveFocus());
	const index = (name: string) =>
		Number(cell(name, "name").closest("[role=row]")?.getAttribute("row-index"));
	expect(index("New generator 2")).toBe(2);
	expect(index("New generator 3")).toBe(3);
	expect(index("Z1 gas")).toBe(0);
	expect(index("New generator 1")).toBe(1);
});

test("one Undo takes back an added row", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));
	await findCellOf("New generator 2", "name");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	await waitFor(() =>
		expect(queryCellOf("New generator 2", "name")).toBeNull(),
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
	const items = within(menu).getAllByRole("menuitem");

	// Act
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

test("Add a row lands and takes focus when the browser refuses to store the way", async () => {
	// Arrange
	const setItem = Storage.prototype.setItem;
	const spy = vi
		.spyOn(Storage.prototype, "setItem")
		.mockImplementation(function (this: Storage, key, value) {
			if (key === "conductor:add-way")
				throw new DOMException("The quota is exceeded.", "QuotaExceededError");
			return setItem.call(this, key, value);
		});
	onTestFinished(() => spy.mockRestore());
	await open();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	expect(await stored()).toMatchObject({ entries: [ADDED] });
	await waitFor(() => expect(cell("New generator 2", "name")).toHaveFocus());
});

test("renaming a row just added, then Tab, edits its next cell under the new name", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));
	await waitFor(() => expect(cell("New generator 2", "name")).toHaveFocus());
	await userEvent.keyboard("{Enter}");
	const input = await screen.findByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, "G9");

	// Act
	await userEvent.tab();

	// Assert
	const next = await screen.findByRole<HTMLInputElement>("textbox", {
		name: / of G9$/,
	});
	await waitFor(() => expect(next).toHaveFocus());
	await userEvent.keyboard("x");
	expect(next.value).toMatch(/x$/);
	expect(cell("G9", "name")).toBeInTheDocument();
});

test("renaming a row just added, then typing straight after Tab, types into its next cell", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));
	await waitFor(() => expect(cell("New generator 2", "name")).toHaveFocus());
	await userEvent.keyboard("{Enter}");
	const input = await screen.findByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, "G9");

	// Act
	await userEvent.keyboard("{Tab}55");

	// Assert
	const next = screen.getByRole<HTMLInputElement>("textbox", {
		name: / of G9$/,
	});
	expect(next).toHaveFocus();
	expect(next.value).toMatch(/55$/);
});

test("renaming a row just added, then Shift+Tab, edits the cell before it", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));
	await waitFor(() => expect(cell("New generator 2", "name")).toHaveFocus());
	await userEvent.keyboard("{Enter}");
	const input = await screen.findByRole("textbox", { name: "Name" });
	await userEvent.clear(input);
	await userEvent.type(input, "G9");

	// Act
	await userEvent.tab({ shift: true });

	// Assert
	const before = await screen.findByRole<HTMLInputElement>("textbox", {
		name: "P nom of New generator 1",
	});
	await waitFor(() => expect(before).toHaveFocus());
	await userEvent.keyboard("7");
	expect(before.value).toMatch(/7$/);
	expect(cell("G9", "name")).toBeInTheDocument();
});

test("Import CSV… is never remembered: the main click still adds a row", async () => {
	// Arrange
	await open();
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add generators" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Import CSV…" }),
	);
	await userEvent.click(
		within(
			await screen.findByRole("dialog", { name: "Import generators" }),
		).getByRole("button", { name: "Cancel" }),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	expect(await findCellOf("New generator 2", "name")).toBeVisible();
});

test("a required field an added row leaves empty shows on its cell and blocks Save", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));
	await findCellOf("New generator 2", "name");

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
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
	expect(within(empty).getByText("Bus is required.")).toBeVisible();
	expect(within(dialog).getByRole("button", { name: /^Save/ })).toBeDisabled();
});

function arrangeRequiredDefault() {
	arrange({
		fields: {
			generators: [
				field("bus", {
					value_type: "string",
					required: true,
					default: "Zq",
					rank: 1,
				}),
				...FIELDS.slice(1),
			],
			stores: FIELDS,
		},
		rows: { generators: GENERATORS, stores: [] },
		versionRows: { generators: GENERATORS },
	});
	storeCreate({});
}

test("a sort takes a required field an added row leaves empty as no value, not its default", async () => {
	// Arrange
	arrangeRequiredDefault();
	await open();
	await findCellOf("G9", "name");
	const header = await screen.findByRole("columnheader", { name: /^bus/ });

	// Act
	await userEvent.click(within(header).getByText("bus"));

	// Assert
	const at = (row: string) =>
		Number(
			cell(row, "name").closest("[role=row]")?.getAttribute("aria-rowindex"),
		);
	await waitFor(() => expect(at("G9")).toBeLessThan(at("Z1 gas")));
});

test("quick search skips the default of a required field an added row leaves empty", async () => {
	// Arrange
	arrangeRequiredDefault();
	await open();
	await findCellOf("G9", "name");

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"Zq",
	);

	// Assert
	await waitFor(() => expect(queryCellOf("Z1 gas", "name")).toBeNull());
	expect(queryCellOf("G9", "name")).toBeNull();
});

test("Space ticks a required true/false field an added row leaves empty, whatever its default", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("committable", {
					value_type: "bool",
					required: true,
					default: true,
					rank: 4,
				}),
			],
			stores: FIELDS,
		},
		rows: { generators: GENERATORS, stores: [] },
		versionRows: { generators: GENERATORS },
	});
	storeCreate({ bus: "Z1" });
	await open();
	await userEvent.click(await findCellOf("G9", "committable"));

	// Act
	await userEvent.keyboard(" ");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [{ op: "create", name: "G9", body: { committable: true } }],
	});
});

test("filling the required field lets Save through", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));
	await findCellOf("New generator 2", "name");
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
		await screen.findByRole("button", { name: "Save version" }),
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
	// Act
	await open(`${NETWORK}/versions/v3/components/generators`);

	// Assert
	expect(screen.queryByRole("button", { name: "Add generator" })).toBeNull();
	expect(
		screen.queryByRole("button", { name: "More ways to add generators" }),
	).toBeNull();
	expect(screen.queryByRole("button", { name: /^Add an? / })).toBeNull();
});

test("N is one past the highest taken", async () => {
	// Arrange
	setUp([
		...GENERATORS,
		{ component_type: "Generator", name: "New generator 3", bus: "Z1" },
	] as ComponentBody[]);
	await open();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [{ ...ADDED, name: "New generator 4" }],
	});
});

test("a number past 2^53 still names a free row, and an edited row keeps its edit", async () => {
	// Arrange
	const big = "New generator 9007199254740992";
	setUp([
		...GENERATORS,
		{ component_type: "Generator", name: big, bus: "Z1" },
	] as ComponentBody[]);
	const edit = {
		op: "update",
		type: "generators",
		name: big,
		patch: { p_nom: 5 },
		before: { p_nom: null },
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [edit],
		series: {},
	});
	await open();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [edit, { ...ADDED, name: "New generator 9007199254740993" }],
	});
});

test("Add a row clears ?only and focuses the new row", async () => {
	// Arrange
	const { router } = await open(
		`${NETWORK}/components/generators?only=Z1%20gas`,
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).not.toHaveProperty("only"),
	);
	await waitFor(() => expect(cell("New generator 2", "name")).toHaveFocus());
});

test("the new row takes focus at once, while its write is slow", async () => {
	// Arrange
	await open();
	const release = holdIndexedDbWrites();
	onTestFinished(release);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	await waitFor(() => expect(cell("New generator 2", "name")).toHaveFocus());
	await userEvent.click(cell("Z1 gas", "p_nom"));
	release();
	await act(async () => draftsSettled());
	expect(cell("Z1 gas", "p_nom")).toHaveFocus();
});

test("Add a row at the foot of the grid appends a row and focuses its name", async () => {
	// Arrange
	await open();
	const add = screen.getByRole("button", { name: /^Add an? / });

	// Act
	await userEvent.click(add);

	// Assert
	expect(
		screen
			.getByRole("grid", { name: "Generators" })
			.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
	expect(await stored()).toMatchObject({ entries: [ADDED] });
	await waitFor(() => expect(cell("New generator 2", "name")).toHaveFocus());
});

test("an empty type offers Add a row at the foot of its grid", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${NETWORK}/components/stores` });
	const add = await screen.findByRole("button", { name: /^Add an? / });

	// Act
	await userEvent.click(add);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [{ op: "create", type: "stores", name: "New store 1", body: {} }],
	});
	await waitFor(() => expect(cell("New store 1", "name")).toHaveFocus());
});

test("a refusal on a cell an added row leaves empty still shows", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));
	await findCellOf("New generator 2", "name");

	// Act
	act(() =>
		useSaveVersion.getState().refuse(KEY, [
			{
				entry: { type: "generators", name: "New generator 2" },
				field: "bus",
				message: "No bus named Z9.",
				part: undefined,
			},
		]),
	);

	// Assert
	await waitFor(() =>
		expect(
			within(cell("New generator 2", "bus")).getByText(
				"Refused: No bus named Z9.",
			),
		).toBeInTheDocument(),
	);
	expect(
		within(cell("New generator 2", "bus")).getByText("Bus is required."),
	).toBeInTheDocument();
});

test("Save waits for the fields of each type the draft adds to", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "G9",
				id: "g9",
				body: { bus: "Z1" },
			},
			{
				op: "create",
				type: "stores",
				name: "S9",
				id: "s9",
				body: { bus: "Z1" },
			},
		],
		series: {},
	});
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(release);
	const answered: string[] = [];
	let storesAsked = false;
	server.use(
		getGetFrameworkComponentTypeMockHandler(async ({ params }) => {
			if (params.type === "stores") {
				storesAsked = true;
				await held;
			}
			answered.push(String(params.type));
			const summary = PYPSA.find((each) => each.url_token === params.type);
			return {
				component_type: summary?.component_type ?? "Unknown",
				url_token: String(params.type),
				display: GENERIC,
				fields: FIELDS,
				port_families: [],
				referenced_by: [],
			};
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });

	// Act
	const dialog = await openSave();
	await waitFor(() => {
		expect(storesAsked).toBe(true);
		expect(answered).toContain("generators");
	});

	// Assert
	const save = dialog.getByRole("button", { name: /^Save/ });
	expect(save).toBeDisabled();

	// Act
	release();

	// Assert
	await waitFor(() => expect(save).toBeEnabled());
});

test("a failed read of a type's fields blocks Save with the error and Try again", async () => {
	// Arrange
	storeCreate({ bus: "Z1" });
	server.use(
		getGetFrameworkComponentTypeMockHandler(() => {
			throw HttpResponse.json(
				{ type: "about:blank", title: "Boom", status: 500 },
				{ status: 500 },
			);
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK });
	const dialog = await openSave();
	expect(
		await dialog.findByText(
			"The fields of the components the draft adds could not be read.",
		),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: /^Save/ })).toBeDisabled();
	setUp();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Try again" }));

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: /^Save/ })).toBeEnabled(),
	);
});

test("a row the draft names but the version lacks keeps its name from Add a row", async () => {
	// Arrange
	const edit = {
		op: "update",
		type: "generators",
		name: "New generator 2",
		patch: { p_nom: 5 },
		before: { p_nom: null },
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [edit],
		series: {},
	});
	await open();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [edit, { ...ADDED, name: "New generator 3" }],
	});
});

test("a refused cell an added row leaves empty shows the server's words on hover", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));
	await findCellOf("New generator 2", "name");

	// Act
	act(() =>
		useSaveVersion.getState().refuse(KEY, [
			{
				entry: { type: "generators", name: "New generator 2" },
				field: "bus",
				message: "No bus named Z9.",
				part: undefined,
			},
		]),
	);

	// Assert
	await waitFor(() =>
		expect(
			[...cell("New generator 2", "bus").querySelectorAll("[title]")].map(
				(each) => each.getAttribute("title"),
			),
		).toEqual(["No bus named Z9."]),
	);
});

test("a failed read of the network leaves Save enabled for a draft that adds nothing", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { p_nom: 2000 },
				before: { p_nom: 1600 },
			},
		],
		series: {},
	});
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });
	server.use(
		getGetNetworkMockHandler(() => {
			throw HttpResponse.json(
				{ type: "about:blank", title: "Boom", status: 500 },
				{ status: 500 },
			);
		}),
	);
	queryClient.removeQueries({
		queryKey: getGetNetworkQueryKey("gb", "zonal"),
		exact: true,
	});

	// Act
	const dialog = await openSave();

	// Assert
	await waitFor(() =>
		expect(
			queryClient.getQueryState(getGetNetworkQueryKey("gb", "zonal"))?.status,
		).toBe("error"),
	);
	expect(
		dialog.queryByText(
			"The fields of the components the draft adds could not be read.",
		),
	).toBeNull();
	expect(dialog.getByRole("button", { name: /^Save/ })).toBeEnabled();
});

test("a failed read of the network blocks Save with the error and Try again", async () => {
	// Arrange
	storeCreate({ bus: "Z1" });
	const { queryClient } = await renderWithRouter({ initialLocation: NETWORK });
	await screen.findByRole("button", { name: "Save version" });
	server.use(
		getGetNetworkMockHandler(() => {
			throw HttpResponse.json(
				{ type: "about:blank", title: "Boom", status: 500 },
				{ status: 500 },
			);
		}),
	);
	queryClient.removeQueries({
		queryKey: getGetNetworkQueryKey("gb", "zonal"),
		exact: true,
	});
	const dialog = await openSave();
	expect(
		await dialog.findByText(
			"The fields of the components the draft adds could not be read.",
		),
	).toBeVisible();
	expect(dialog.getByRole("button", { name: /^Save/ })).toBeDisabled();
	setUp();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Try again" }));

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("button", { name: /^Save/ })).toBeEnabled(),
	);
});

describe("an added row's colour", () => {
	const COLOURED = [
		...FIELDS,
		field("color", { value_type: "string", rank: 4 }),
	];

	beforeEach(() => {
		arrange({
			fields: { generators: COLOURED },
			rows: { generators: GENERATORS },
			versionRows: { generators: GENERATORS },
		});
	});

	async function rename(row: string, to: string) {
		await userEvent.dblClick(cell(row, "name"));
		const input = await screen.findByRole("textbox", { name: "Name" });
		await userEvent.clear(input);
		await userEvent.type(input, `${to}{Enter}`);
	}

	test("follows its name while it is the one picked for it", async () => {
		// Arrange
		await open();
		await userEvent.click(
			screen.getByRole("button", { name: "Add generator" }),
		);
		await waitFor(() =>
			expect(cell("New generator 2", "color")).toHaveTextContent("#ea6c5a"),
		);

		// Act
		await rename("New generator 2", "Solar");

		// Assert
		await waitFor(async () =>
			expect(await stored()).toMatchObject({
				entries: [{ op: "create", name: "Solar", body: { color: "#f5c518" } }],
			}),
		);
		await waitFor(() =>
			expect(cell("Solar", "color")).toHaveTextContent("#f5c518"),
		);
	});

	test("still follows its name after an earlier added row is deleted", async () => {
		// Arrange
		await open();
		const add = screen.getByRole("button", { name: "Add generator" });
		await userEvent.click(add);
		await waitFor(() => cell("New generator 2", "color"));
		await userEvent.click(add);
		await waitFor(() =>
			expect(cell("New generator 3", "color")).toHaveTextContent("#128967"),
		);
		await userEvent.click(checkboxOf("New generator 2"));
		await userEvent.click(
			within(screen.getByRole("toolbar", { name: "Selected" })).getByRole(
				"button",
				{ name: "Delete" },
			),
		);
		await waitFor(() =>
			expect(queryCellOf("New generator 2", "name")).toBeNull(),
		);

		// Act
		await rename("New generator 3", "Solar");

		// Assert
		await waitFor(() =>
			expect(cell("Solar", "color")).toHaveTextContent("#f5c518"),
		);
	});

	test("an Add that reuses a renamed row's name before the rename is stored keeps its own colour memory", async () => {
		// Arrange
		await open();
		const add = screen.getByRole("button", { name: "Add generator" });
		await userEvent.click(add);
		await waitFor(() => cell("New generator 2", "color"));
		const release = holdIndexedDbWrites();
		onTestFinished(release);
		await rename("New generator 2", "Solar");
		await waitFor(() => cell("Solar", "color"));
		await userEvent.click(add);
		await waitFor(() =>
			expect(cell("New generator 2", "color")).toHaveTextContent("#ea6c5a"),
		);

		// Act
		act(() => release());
		await act(async () => draftsSettled());
		await rename("New generator 2", "Wind");

		// Assert
		await waitFor(() =>
			expect(cell("Wind", "color")).toHaveTextContent("#2a9d8f"),
		);
	});

	test("follows its name when renamed in the form panel", async () => {
		// Arrange
		await open();
		await userEvent.click(
			screen.getByRole("button", { name: "Add generator" }),
		);
		await waitFor(() =>
			expect(cell("New generator 2", "color")).toHaveTextContent("#ea6c5a"),
		);
		await userEvent.pointer({
			keys: "[MouseRight]",
			target: cell("New generator 2", "p_nom"),
		});
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Edit…" }),
		);
		const panel = within(
			await screen.findByRole("form", { name: "New generator 2" }),
		);
		const input = panel.getByRole("textbox", { name: "Name" });
		await userEvent.clear(input);
		await userEvent.type(input, "Solar");
		await userEvent.type(panel.getByRole("textbox", { name: /^bus/ }), "Z1");

		// Act
		await userEvent.click(
			panel.getByRole("button", { name: "Apply to draft" }),
		);

		// Assert
		await waitFor(async () =>
			expect(await stored()).toMatchObject({
				entries: [{ op: "create", name: "Solar", body: { color: "#f5c518" } }],
			}),
		);
	});

	test("a row re-created under a deleted row's name keeps its colour when renamed", async () => {
		// Arrange
		await open();
		await userEvent.click(
			screen.getByRole("button", { name: "Add generator" }),
		);
		await waitFor(() =>
			expect(cell("New generator 2", "color")).toHaveTextContent("#ea6c5a"),
		);
		await userEvent.click(checkboxOf("New generator 2"));
		await userEvent.click(
			within(screen.getByRole("toolbar", { name: "Selected" })).getByRole(
				"button",
				{ name: "Delete" },
			),
		);
		await waitFor(() =>
			expect(queryCellOf("New generator 2", "name")).toBeNull(),
		);
		act(() => {
			updateDraft("gb", "zonal", "v7", (draft) => ({
				...draft,
				entries: [
					...draft.entries,
					{
						op: "create",
						type: "generators",
						name: "New generator 2",
						id: "again",
						body: { color: COLOUR_SEQUENCE[0] },
					},
				],
			}));
		});
		await findCellOf("New generator 2", "name");

		// Act
		await rename("New generator 2", "Solar");

		// Assert
		await waitFor(async () =>
			expect(await stored()).toMatchObject({
				entries: [
					{
						op: "create",
						name: "Solar",
						body: { color: COLOUR_SEQUENCE[0] },
					},
				],
			}),
		);
	});

	test("still follows its name after Undo takes back a rename", async () => {
		// Arrange
		await open();
		await userEvent.click(
			screen.getByRole("button", { name: "Add generator" }),
		);
		await waitFor(() => cell("New generator 2", "color"));
		await rename("New generator 2", "Solar");
		await waitFor(() =>
			expect(cell("Solar", "color")).toHaveTextContent("#f5c518"),
		);
		await act(async () => draftsSettled());
		await userEvent.click(
			screen.getByRole("button", { name: "Undo last edit" }),
		);
		await waitFor(() =>
			expect(cell("New generator 2", "color")).toHaveTextContent("#ea6c5a"),
		);

		// Act
		await rename("New generator 2", "Wind");

		// Assert
		await waitFor(() =>
			expect(cell("Wind", "color")).toHaveTextContent("#2a9d8f"),
		);
	});

	test("still follows its name after Undo takes back its delete", async () => {
		// Arrange
		await open();
		await userEvent.click(
			screen.getByRole("button", { name: "Add generator" }),
		);
		await waitFor(() =>
			expect(cell("New generator 2", "color")).toHaveTextContent("#ea6c5a"),
		);
		await userEvent.click(checkboxOf("New generator 2"));
		await userEvent.click(
			within(screen.getByRole("toolbar", { name: "Selected" })).getByRole(
				"button",
				{ name: "Delete" },
			),
		);
		await waitFor(() =>
			expect(queryCellOf("New generator 2", "name")).toBeNull(),
		);
		await act(async () => draftsSettled());
		await userEvent.click(
			screen.getByRole("button", { name: "Undo last edit" }),
		);
		await findCellOf("New generator 2", "name");

		// Act
		await rename("New generator 2", "Solar");

		// Assert
		await waitFor(() =>
			expect(cell("Solar", "color")).toHaveTextContent("#f5c518"),
		);
	});

	test("keeps a colour the user set when renamed", async () => {
		// Arrange
		storeCreate({ bus: "Z1", color: COLOUR_SEQUENCE[0] });
		await open();
		await waitFor(() => cell("G9", "name"));

		// Act
		await rename("G9", "Solar");

		// Assert
		await waitFor(async () =>
			expect(await stored()).toMatchObject({
				entries: [
					{ op: "create", name: "Solar", body: { color: COLOUR_SEQUENCE[0] } },
				],
			}),
		);
	});
});
