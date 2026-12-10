import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	ComponentOutputs,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkStandardTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	forgetLoadedDrafts,
} from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import {
	cellOf,
	findBoolEditor,
	findCellOf,
	queryBoolEditor,
	queryCellOf,
} from "@/test/grid-rows";
import {
	abortIndexedDbCommits,
	holdIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { anotherTab, holdElsewhere } from "@/test/web-locks";

const KEY = draftKey("gb", "zonal");
const LOCK = "conductor.draft/gb/zonal";

const EXTENDABLE = "P nom extendable of Z1 gas";

const FIELDS: FieldDescription[] = [
	{
		...field("bus", { value_type: "string", required: true, rank: 1 }),
		references: {
			kind: "component",
			component_types: ["Bus"],
			type_from_field: null,
			component_type: null,
			strength: null,
			also_catalogue: false,
		},
	},
	field("carrier", { value_type: "string", required: true, rank: 2 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
	field("p_nom_extendable", {
		group: "capacity",
		value_type: "bool",
		default: false,
		rank: 4,
	}),
	field("p_nom_opt", {
		group: "capacity",
		unit: "MW",
		default: 0,
		rank: 5,
		pairedInput: "p_nom",
	}),
	field("p_max_pu", { group: "operation", default: 1, series: "optional" }),
	field("min_up_time", {
		group: "operation",
		value_type: "int",
		default: 0,
		rank: 6,
	}),
	field("p_nom_max", {
		group: "capacity",
		unit: "MW",
		default: "Infinity",
		rank: 7,
	}),
];

const LINE_FIELDS: FieldDescription[] = [
	{
		...field("type", { value_type: "string", rank: 1 }),
		references: {
			kind: "component",
			component_types: ["LineType"],
			type_from_field: null,
			component_type: null,
			strength: null,
			also_catalogue: true,
		},
	},
];

const STANDARD = "Al/St 240/40 4-bundle 380.0";

const LINES = [
	{ component_type: "Line", name: "L1" },
	{ component_type: "Line", name: "L2", type: STANDARD },
] as ComponentBody[];

const SHAPE_FIELDS: FieldDescription[] = [
	{
		...field("idx", { value_type: "string", rank: 1 }),
		references: {
			kind: "component",
			component_types: [],
			type_from_field: "component",
			component_type: null,
			strength: null,
			also_catalogue: false,
		},
	},
];

const SHAPES = [
	{ component_type: "Shape", name: "S1", component: "Bus", idx: "Z1" },
] as ComponentBody[];

const LINE_TYPES = [
	{ component_type: "LineType", name: "Own type" },
] as ComponentBody[];

const GENERATORS = [
	{ component_type: "Generator", name: "Z1 gas", bus: "Z1", p_nom: 1600 },
	{
		component_type: "Generator",
		name: "Z2 wind",
		bus: "Z2",
		p_nom: 900,
		p_nom_extendable: true,
	},
] as ComponentBody[];

const BUSES = [
	{ component_type: "Bus", name: "Z1" },
	{ component_type: "Bus", name: "Z2" },
	{ component_type: "Bus", name: "Z3" },
] as ComponentBody[];

const SOLVED: ComponentOutputs = {
	status: "succeeded",
	values: { "Z1 gas": { p_nom_opt: 1700 }, "Z2 wind": { p_nom_opt: 950 } },
	series: {},
};

function setUp(
	outputs?: ComponentOutputs,
	{
		generators = FIELDS,
		lines = LINE_FIELDS,
		rows = GENERATORS,
	}: {
		generators?: FieldDescription[];
		lines?: FieldDescription[];
		rows?: ComponentBody[];
	} = {},
) {
	arrange({
		fields: { generators, lines, shapes: SHAPE_FIELDS },
		rows: {
			generators: rows,
			buses: BUSES,
			lines: LINES,
			line_types: LINE_TYPES,
			shapes: SHAPES,
		},
		series: { generators: { p_max_pu: { "Z2 wind": 24 } } },
		...(outputs && { outputs: { generators: outputs } }),
	});
	server.use(
		getListFrameworkStandardTypesMockHandler(({ params }) => ({
			items:
				params.type === "line_types"
					? [{ name: STANDARD, values: { r_per_length: 0.03 } }]
					: [],
		})),
	);
}

beforeEach(() => {
	localStorage.clear();
	setUp();
});

async function open(
	path = `${NETWORK}/components/generators`,
	first = "Z1 gas",
) {
	const rendered = await renderWithRouter({ initialLocation: path });
	await findCellOf(first, "name");
	return rendered;
}

function cell(row: string, column: string) {
	return cellOf(row, column);
}

const box = (row: string) =>
	within(cell(row, "p_nom_extendable")).getByRole("checkbox");

// What a cell shows, without the text only a screen reader gets.
function shown(row: string, column: string) {
	const copy = cell(row, column).cloneNode(true) as HTMLElement;
	for (const hidden of copy.querySelectorAll(".sr-only")) hidden.remove();
	return copy.textContent;
}

// The design's corner mark on a cell the draft changes or a row it adds.
const marked = (row: string, column: string) =>
	cell(row, column).querySelector("[data-drafted]") !== null;

async function editCell(
	row: string,
	column: string,
	label: string,
	text: string,
) {
	await userEvent.dblClick(cell(row, column));
	const input = await screen.findByRole("textbox", {
		name: `${label} of ${row}`,
	});
	await userEvent.clear(input);
	await userEvent.type(input, `${text}{Enter}`);
}

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY);
}

const update = (name: string, patch: object, before: object) => ({
	op: "update",
	type: "generators",
	name,
	patch,
	before,
});

test("an edit lands in the draft, survives a reload, and shows in the chip, the list and the cell", async () => {
	// Arrange
	const first = await open();
	await editCell("Z1 gas", "p_nom", "P nom", "2000");
	await stored();
	first.unmount();
	forgetLoadedDrafts();

	// Act
	await open();

	// Assert
	expect(await stored()).toMatchObject({
		baseVersion: "v7",
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
	});
	await waitFor(() =>
		expect(cell("Z1 gas", "p_nom")).toHaveTextContent("2,000"),
	);
	expect(
		within(cell("Z1 gas", "p_nom")).getByTitle("Draft · saved value 1,600"),
	).toBeVisible();
	expect(marked("Z1 gas", "p_nom")).toBe(true);
	expect(
		within(cell("Z1 gas", "p_nom")).getByText("Edited in your draft"),
	).toHaveClass("sr-only");
	expect(marked("Z2 wind", "p_nom")).toBe(false);
	expect(
		screen.getByRole("button", { name: /^V3 · Draft · 1 change/ }),
	).toBeVisible();
	const list = within(
		screen.getByRole("navigation", { name: "Component types" }),
	);
	expect(
		list.getByRole("link", { name: /1 edited in your draft/ }),
	).toBeVisible();
	await userEvent.hover(list.getByText("1 edited in your draft"));
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent("1 edited in your draft"),
	);
});

test("Changed shows only the rows the draft changes, and pressed again shows every row", async () => {
	// Arrange
	await open();
	expect(screen.queryByRole("button", { name: /^Changed/ })).toBeNull();
	await editCell("Z1 gas", "p_nom", "P nom", "2000");
	const changed = await screen.findByRole("button", { name: "Changed · 1" });

	// Act
	await userEvent.click(changed);

	// Assert
	await waitFor(() => expect(queryCellOf("Z2 wind", "name")).toBeNull());
	expect(cell("Z1 gas", "name")).toBeVisible();
	expect(changed).toHaveAttribute("aria-pressed", "true");

	// Act
	await userEvent.click(changed);

	// Assert
	expect(await findCellOf("Z2 wind", "name")).toBeVisible();
	expect(changed).toHaveAttribute("aria-pressed", "false");
});

test("Changed shows a row whose reference the draft's rename rewrites", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "buses",
				name: "Z1",
				patch: { name: "Z9" },
				before: { name: "Z1" },
			},
		],
		series: {},
	});
	await open();
	const changed = await screen.findByRole("button", { name: "Changed · 1" });

	// Act
	await userEvent.click(changed);

	// Assert
	await waitFor(() => expect(queryCellOf("Z2 wind", "name")).toBeNull());
	expect(cell("Z1 gas", "bus")).toHaveTextContent("Z9");
});

test("an earlier version shows every row though the address asks for Changed", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		versionRows: { generators: GENERATORS },
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
		series: {},
	});

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3/components/generators?changed`,
	});

	// Assert
	expect(await findCellOf("Z2 wind", "name")).toBeVisible();
	expect(cell("Z1 gas", "name")).toBeVisible();
});

test("a value that does not parse stays in the editor with the reason", async () => {
	// Arrange
	await open();

	// Act
	await editCell("Z1 gas", "p_nom", "P nom", "lots");

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent("Enter a number.");
	expect(screen.getByRole("textbox", { name: "P nom of Z1 gas" })).toHaveValue(
		"lots",
	);
	expect(await stored()).toBeUndefined();
});

// Safari reports a composing IME's key by keyCode 229 alone.
const COMPOSING = [
	["a composition", { isComposing: true, keyCode: 229 }],
	["a composition Safari reports", { keyCode: 229 }],
] as const;

test.each(COMPOSING)(
	"Enter that ends %s leaves the editor open",
	async (_, composing) => {
		// Arrange
		await open();
		await userEvent.dblClick(cell("Z1 gas", "p_nom"));
		const input = await screen.findByRole("textbox", {
			name: "P nom of Z1 gas",
		});
		await userEvent.clear(input);
		await userEvent.type(input, "5");

		// Act
		fireEvent.keyDown(input, { key: "Enter", ...composing });

		// Assert
		expect(
			screen.getByRole("textbox", { name: "P nom of Z1 gas" }),
		).toHaveValue("5");
		expect(await stored()).toBeUndefined();
	},
);

test.each(COMPOSING)(
	"Escape that ends %s leaves the editor open, and a click elsewhere keeps the edit",
	async (_, composing) => {
		// Arrange
		await open();
		await userEvent.dblClick(cell("Z1 gas", "p_nom"));
		const input = await screen.findByRole("textbox", {
			name: "P nom of Z1 gas",
		});
		await userEvent.clear(input);
		await userEvent.type(input, "2000");

		// Act
		fireEvent.keyDown(input, { key: "Escape", ...composing });

		// Assert
		expect(
			screen.getByRole("textbox", { name: "P nom of Z1 gas" }),
		).toHaveValue("2000");
		await userEvent.click(cell("Z2 wind", "name"));
		expect(await stored()).toMatchObject({
			entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
		});
	},
);

test.each([
	["digits grouped in threes", "p_nom", "P nom", "1,600", 1600, { p_nom: 900 }],
	[
		"Infinity, where the default is not finite",
		"p_nom_max",
		"P nom max",
		"Infinity",
		"Infinity",
		{},
	],
	[
		"∞, where the default is not finite",
		"p_nom_max",
		"P nom max",
		"∞",
		"Infinity",
		{},
	],
])("a number cell takes %s", async (_, column, label, text, value, before) => {
	// Arrange
	await open();

	// Act
	await editCell("Z2 wind", column, label, text);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z2 wind", { [column]: value }, before)],
	});
});

test("a number cell opens a saved unbounded value as ∞", async () => {
	// Arrange
	setUp(undefined, {
		rows: [
			{ ...GENERATORS[0], p_nom_max: "-Infinity" },
			GENERATORS[1],
		] as ComponentBody[],
	});
	await open();

	// Act
	await userEvent.dblClick(cell("Z1 gas", "p_nom_max"));

	// Assert
	expect(
		await screen.findByRole("textbox", { name: "P nom max of Z1 gas" }),
	).toHaveValue("-∞");
});

test.each([
	["digits grouped wrongly", "1,60"],
	["Infinity, where the default is finite", "Infinity"],
])("a number cell refuses %s", async (_, text) => {
	// Arrange
	await open();

	// Act
	await editCell("Z2 wind", "p_nom", "P nom", text);

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent("Enter a number.");
	expect(screen.getByRole("textbox", { name: "P nom of Z2 wind" })).toHaveValue(
		text,
	);
	expect(await stored()).toBeUndefined();
});

test("Escape leaves the cell as it was", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z1 gas", "p_nom"));
	const input = await screen.findByRole("textbox", { name: "P nom of Z1 gas" });
	await userEvent.clear(input);
	await userEvent.type(input, "5");

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("textbox", { name: "P nom of Z1 gas" }),
		).toBeNull(),
	);
	expect(cell("Z1 gas", "p_nom")).toHaveTextContent("1,600");
	expect(cell("Z1 gas", "p_nom")).toHaveFocus();
	expect(await stored()).toBeUndefined();
});

test("a Take over from another tab stores the text an open cell editor holds before this tab lets go", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z1 gas", "p_nom"));
	const input = await screen.findByRole("textbox", { name: "P nom of Z1 gas" });
	await userEvent.clear(input);
	await userEvent.type(input, "1700");
	const taker = anotherTab();
	void taker.locks.request(
		`conductor.draft-take/${KEY}`,
		() => new Promise<void>(() => {}),
	);
	void taker.locks.request(
		`conductor.draft/${KEY}`,
		() => new Promise<void>(() => {}),
	);
	const heard: unknown[] = [];
	const channel = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => channel.close());
	channel.onmessage = (event) => heard.push(event.data);
	await waitFor(async () =>
		expect(
			((await navigator.locks.query()).held ?? []).map(({ name }) => name),
		).toContain(`conductor.draft-take/${KEY}`),
	);

	// Act
	channel.postMessage({
		kind: "release",
		key: KEY,
		id: "take",
		from: taker.id,
	});

	// Assert
	await waitFor(() =>
		expect(heard).toContainEqual({ kind: "released", key: KEY, id: "take" }),
	);
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 1700 }, { p_nom: 1600 })],
	});
	expect(screen.queryByText("Another tab is editing this draft.")).toBeNull();
});

test("a Take over stores the text of a cell editor opened while this tab settles its last write", async () => {
	// Arrange
	await open();
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	await editCell("Z1 gas", "p_nom", "P nom", "1700");
	const taker = anotherTab();
	for (const name of ["conductor.draft-take", "conductor.draft"])
		void taker.locks.request(
			`${name}/${KEY}`,
			() => new Promise<void>(() => {}),
		);
	const heard: unknown[] = [];
	const channel = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => channel.close());
	channel.onmessage = (event) => heard.push(event.data);
	channel.postMessage({
		kind: "release",
		key: KEY,
		id: "take",
		from: taker.id,
	});
	await waitFor(() =>
		expect(heard).toContainEqual({ kind: "releasing", key: KEY, id: "take" }),
	);
	await userEvent.dblClick(cell("Z1 gas", "p_nom"));
	const input = await screen.findByRole("textbox", { name: "P nom of Z1 gas" });
	await userEvent.clear(input);
	await userEvent.type(input, "1800");

	// Act
	await act(async () => releaseWrites());

	// Assert
	await waitFor(() =>
		expect(heard).toContainEqual({ kind: "released", key: KEY, id: "take" }),
	);
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 1800 }, { p_nom: 1600 })],
	});
});

test("a Take over promised while leaving stores the text of a cell editor opened on coming back", async () => {
	// Arrange
	const { router } = await open();
	const releaseWrites = holdIndexedDbWrites();
	onTestFinished(releaseWrites);
	await editCell("Z1 gas", "p_nom", "P nom", "1700");
	await act(async () => router.navigate({ href: "/" }));
	await waitFor(() => expect(queryCellOf("Z1 gas", "name")).toBeNull());
	const taker = anotherTab();
	for (const name of ["conductor.draft-take", "conductor.draft"])
		void taker.locks.request(
			`${name}/${KEY}`,
			() => new Promise<void>(() => {}),
		);
	const heard: unknown[] = [];
	const channel = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => channel.close());
	channel.onmessage = (event) => heard.push(event.data);
	channel.postMessage({
		kind: "release",
		key: KEY,
		id: "take",
		from: taker.id,
	});
	await waitFor(() =>
		expect(heard).toContainEqual({ kind: "releasing", key: KEY, id: "take" }),
	);
	await act(async () =>
		router.navigate({ href: `${NETWORK}/components/generators` }),
	);
	await findCellOf("Z1 gas", "name");
	await userEvent.dblClick(cell("Z1 gas", "p_nom"));
	const input = await screen.findByRole("textbox", { name: "P nom of Z1 gas" });
	await userEvent.clear(input);
	await userEvent.type(input, "1800");

	// Act
	await act(async () => releaseWrites());

	// Assert
	await waitFor(() =>
		expect(heard).toContainEqual({ kind: "released", key: KEY, id: "take" }),
	);
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 1800 }, { p_nom: 1600 })],
	});
});

test("editing a cell back to its saved value takes it out of the draft", async () => {
	// Arrange
	await open();
	await editCell("Z1 gas", "p_nom", "P nom", "2000");
	await stored();

	// Act
	await editCell("Z1 gas", "p_nom", "P nom", "1600");

	// Assert
	expect(await stored()).toBeUndefined();
	expect(marked("Z1 gas", "p_nom")).toBe(false);
});

test("an emptied number cell resets the field to its default", async () => {
	// Arrange
	await open();

	// Act
	await editCell("Z1 gas", "p_nom", "P nom", " ");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: null }, { p_nom: 1600 })],
	});
	await waitFor(() => expect(shown("Z1 gas", "p_nom")).toBe("0"));
});

test("a changed cell's Revert takes it out of the draft", async () => {
	// Arrange
	await open();
	await editCell("Z1 gas", "carrier", "Carrier", "coal");
	await stored();

	// Act
	await userEvent.click(
		within(cell("Z1 gas", "carrier")).getByRole("button", {
			name: "Revert Carrier of Z1 gas",
		}),
	);

	// Assert
	expect(await stored()).toBeUndefined();
	await waitFor(() =>
		expect(cell("Z1 gas", "carrier")).not.toHaveTextContent("coal"),
	);
});

test("Undo takes back a cell edit", async () => {
	// Arrange
	await open();
	await editCell("Z1 gas", "p_nom", "P nom", "2000");
	await editCell("Z2 wind", "p_nom", "P nom", "1000");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
	});
	await waitFor(() =>
		expect(cell("Z2 wind", "p_nom")).toHaveTextContent("900"),
	);
});

test("a true/false cell is a tick box, its default faded", async () => {
	// Arrange
	await open();

	// Act
	const unset = box("Z1 gas");
	const own = box("Z2 wind");

	// Assert
	expect(unset).not.toBeChecked();
	expect(unset).toHaveClass("opacity-60");
	expect(own).toBeChecked();
	expect(own).not.toHaveClass("opacity-60");
	expect(queryBoolEditor(EXTENDABLE)).toBeNull();
});

test("a click on a true/false cell's box flips it", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(box("Z1 gas"));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom_extendable: true }, { p_nom_extendable: null }),
		],
	});
	await waitFor(() => expect(box("Z1 gas")).toBeChecked());
	expect(queryBoolEditor(EXTENDABLE)).toBeNull();
});

test("a click on an untouched true/false cell's box leaves focus in the grid, so Space flips it back", async () => {
	// Arrange
	await open();
	await userEvent.click(box("Z1 gas"));
	await waitFor(() => expect(box("Z1 gas")).toBeChecked());

	// Act
	await userEvent.keyboard(" ");

	// Assert
	await waitFor(() => expect(box("Z1 gas")).not.toBeChecked());
	expect(cell("Z1 gas", "p_nom_extendable")).toHaveFocus();
});

test("a second click of a double-click on a true/false cell's box flips nothing more", async () => {
	// Arrange
	await open();

	// Act
	fireEvent.click(box("Z1 gas"), { detail: 1 });
	await waitFor(() => expect(box("Z1 gas")).toBeChecked());
	fireEvent.click(box("Z1 gas"), { detail: 2 });

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom_extendable: true }, { p_nom_extendable: null }),
		],
	});
});

test("a double-click on a true/false cell's box flips once and opens no editor", async () => {
	// Arrange
	await open();

	// Act
	fireEvent.click(box("Z1 gas"), { detail: 1 });
	await waitFor(() => expect(box("Z1 gas")).toBeChecked());
	fireEvent.click(box("Z1 gas"), { detail: 2 });
	fireEvent.dblClick(box("Z1 gas"), { detail: 2 });

	// Assert
	await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
	expect(queryBoolEditor(EXTENDABLE)).toBeNull();
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom_extendable: true }, { p_nom_extendable: null }),
		],
	});
});

test.each([
	["Enter", "{Enter}"],
	["F2", "{F2}"],
])(
	"%s opens a true/false cell's editor, which edits the draft",
	async (_, key) => {
		// Arrange
		await open();
		await userEvent.click(cell("Z1 gas", "p_nom_extendable"));

		// Act
		await userEvent.keyboard(key);
		await userEvent.click(await findBoolEditor(EXTENDABLE));

		// Assert
		expect(await stored()).toMatchObject({
			entries: [
				update(
					"Z1 gas",
					{ p_nom_extendable: true },
					{ p_nom_extendable: null },
				),
			],
		});
		expect(queryBoolEditor(EXTENDABLE)).toBeChecked();
		expect(marked("Z1 gas", "p_nom_extendable")).toBe(true);
	},
);

test("a double-click opens a true/false cell's editor", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.dblClick(cell("Z1 gas", "p_nom_extendable"));

	// Assert
	expect(await findBoolEditor(EXTENDABLE)).not.toBeChecked();
});

test("Space on a true/false cell flips it", async () => {
	// Arrange
	await open();
	await userEvent.click(cell("Z1 gas", "p_nom_extendable"));

	// Act
	await userEvent.keyboard(" ");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom_extendable: true }, { p_nom_extendable: null }),
		],
	});
	await waitFor(() => expect(box("Z1 gas")).toBeChecked());
	expect(queryBoolEditor(EXTENDABLE)).toBeNull();
});

test("a set true/false cell resets to its default", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z2 wind", "p_nom_extendable"));

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Reset to default (False)" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z2 wind", { p_nom_extendable: null }, { p_nom_extendable: true }),
		],
	});
	await waitFor(() => expect(box("Z2 wind")).not.toBeChecked());
	expect(queryBoolEditor(WIND_EXTENDABLE)).toHaveFocus();
});

test("an unset true/false cell offers no reset", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.dblClick(cell("Z1 gas", "p_nom_extendable"));

	// Assert
	await findBoolEditor(EXTENDABLE);
	expect(
		screen.queryByRole("button", { name: /^Reset to default/ }),
	).toBeNull();
});

test("a reference cell picks from the names its target type holds", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z1 gas", "bus"));
	const picker = await screen.findByRole("combobox", { name: "Bus of Z1 gas" });
	await screen.findByRole("option", { name: "Z3" });

	// Act
	await userEvent.clear(picker);
	await userEvent.type(picker, "Z3");
	await screen.findByRole("option", { name: "Z3" });
	expect(screen.queryByRole("option", { name: "Z1" })).toBeNull();
	await userEvent.click(screen.getByRole("option", { name: "Z3" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { bus: "Z3" }, { bus: "Z1" })],
	});
	await waitFor(() => expect(cell("Z1 gas", "bus")).toHaveTextContent("Z3"));
});

test("Enter picks the name typed into a reference cell", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z1 gas", "bus"));
	const picker = await screen.findByRole("combobox", { name: "Bus of Z1 gas" });
	await screen.findByRole("option", { name: "Z3" });
	await userEvent.clear(picker);

	// Act
	await userEvent.type(picker, "Z3{Enter}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { bus: "Z3" }, { bus: "Z1" })],
	});
});

test("Ctrl+Enter in a reference cell sets the matched name into the range, in one Undo", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}{Enter}");
	const picker = await screen.findByRole("combobox", {
		name: "Bus of Z2 wind",
	});
	await screen.findByRole("option", { name: "Z3" });
	await user.clear(picker);
	await user.type(picker, "Z3");
	await screen.findByRole("option", { name: "Z3" });

	// Act
	await user.keyboard("{Control>}{Enter}{/Control}");

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			entries: [
				update("Z1 gas", { bus: "Z3" }, { bus: "Z1" }),
				update("Z2 wind", { bus: "Z3" }, { bus: "Z2" }),
			],
		}),
	);
	expect(screen.queryByRole("combobox", { name: "Bus of Z2 wind" })).toBeNull();
	expect(cell("Z1 gas", "bus")).toHaveTextContent("Z3");
	await user.keyboard("{Control>}z{/Control}");
	await waitFor(async () => expect(await stored()).toBeUndefined());
	await waitFor(() => expect(cell("Z1 gas", "bus")).toHaveTextContent("Z1"));
	expect(cell("Z2 wind", "bus")).toHaveTextContent("Z2");
});

test("Ctrl+Enter in a reference cell sets the name moved to with the arrow keys, not the first match", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}{Enter}");
	const picker = await screen.findByRole("combobox", {
		name: "Bus of Z2 wind",
	});
	await screen.findByRole("option", { name: "Z3" });
	await user.clear(picker);
	await user.type(picker, "Z");
	await screen.findByRole("option", { name: "Z1" });

	// Act
	await user.keyboard("{ArrowDown}{Control>}{Enter}{/Control}");

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			entries: [update("Z1 gas", { bus: "Z2" }, { bus: "Z1" })],
		}),
	);
});

test("Ctrl+Enter in a reference cell before any search sets the cell's own name into the range", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}{Enter}");
	await screen.findByRole("combobox", { name: "Bus of Z2 wind" });
	await screen.findByRole("option", { name: "Z3" });

	// Act
	await user.keyboard("{Control>}{Enter}{/Control}");

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			entries: [update("Z1 gas", { bus: "Z2" }, { bus: "Z1" })],
		}),
	);
	expect(cell("Z2 wind", "bus")).toHaveTextContent("Z2");
});

test("Enter after an edit keeps it and moves down one row", async () => {
	// Arrange
	await open();

	// Act
	await editCell("Z1 gas", "p_nom", "P nom", "2000");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
	});
	await waitFor(() => expect(cell("Z2 wind", "p_nom")).toHaveFocus());
});

test("Enter after an edit on the last row keeps it and stays on that row", async () => {
	// Arrange
	await open();

	// Act
	await editCell("Z2 wind", "p_nom", "P nom", "1000");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z2 wind", { p_nom: 1000 }, { p_nom: 900 })],
	});
	await waitFor(() => expect(cell("Z2 wind", "p_nom")).toHaveFocus());
});

test("Enter picking a reference's name moves down one row", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z1 gas", "bus"));
	const picker = await screen.findByRole("combobox", { name: "Bus of Z1 gas" });
	await screen.findByRole("option", { name: "Z3" });
	await userEvent.clear(picker);

	// Act
	await userEvent.type(picker, "Z3{Enter}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { bus: "Z3" }, { bus: "Z1" })],
	});
	await waitFor(() => expect(cell("Z2 wind", "bus")).toHaveFocus());
});

test("a click on a reference's name keeps the focus on its row", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z1 gas", "bus"));
	await screen.findByRole("combobox", { name: "Bus of Z1 gas" });

	// Act
	await userEvent.click(await screen.findByRole("option", { name: "Z3" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { bus: "Z3" }, { bus: "Z1" })],
	});
	await waitFor(() => expect(cell("Z1 gas", "bus")).toHaveFocus());
});

test("Enter on a true/false editor moves down one row", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z1 gas", "p_nom_extendable"));
	await waitFor(() => expect(queryBoolEditor(EXTENDABLE)).toHaveFocus());

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(cell("Z2 wind", "p_nom_extendable")).toHaveFocus(),
	);
});

async function typeIntoCell(
	row: string,
	column: string,
	label: string,
	text: string,
) {
	await userEvent.dblClick(cell(row, column));
	const input = await screen.findByRole("textbox", {
		name: `${label} of ${row}`,
	});
	await userEvent.clear(input);
	await userEvent.type(input, text);
}

test("Shift+Enter after an edit keeps it and moves up one row", async () => {
	// Arrange
	await open();
	await typeIntoCell("Z2 wind", "p_nom", "P nom", "1000");

	// Act
	await userEvent.keyboard("{Shift>}{Enter}{/Shift}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z2 wind", { p_nom: 1000 }, { p_nom: 900 })],
	});
	await waitFor(() => expect(cell("Z1 gas", "p_nom")).toHaveFocus());
});

test("Shift+Enter after an edit on the first row keeps it and stays on that row", async () => {
	// Arrange
	await open();
	await typeIntoCell("Z1 gas", "p_nom", "P nom", "2000");

	// Act
	await userEvent.keyboard("{Shift>}{Enter}{/Shift}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
	});
	await waitFor(() => expect(cell("Z1 gas", "p_nom")).toHaveFocus());
});

test.each([
	["Alt+Enter", "{Alt>}{Enter}{/Alt}"],
	["Ctrl+Enter outside a range", "{Control>}{Enter}{/Control}"],
])("%s after an edit keeps it and stays on its row", async (_, keys) => {
	// Arrange
	await open();
	await typeIntoCell("Z1 gas", "p_nom", "P nom", "2000");

	// Act
	await userEvent.keyboard(keys);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
	});
	await waitFor(() => expect(cell("Z1 gas", "p_nom")).toHaveFocus());
});

test("Enter after an edit that re-sorts the rows moves to the row that was below it", async () => {
	// Arrange
	setUp(undefined, {
		rows: [
			{ component_type: "Generator", name: "Z1 gas", bus: "Z1", p_nom: 10 },
			{ component_type: "Generator", name: "Z2 wind", bus: "Z2", p_nom: 20 },
			{ component_type: "Generator", name: "Z3 solar", bus: "Z3", p_nom: 30 },
		] as ComponentBody[],
	});
	await open();
	const header = await screen.findByRole("columnheader", { name: /^p_nom\b/ });
	await userEvent.click(within(header).getByText("p_nom"));
	await waitFor(() => expect(header).toHaveAttribute("aria-sort", "ascending"));

	// Act
	await editCell("Z1 gas", "p_nom", "P nom", "25");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 25 }, { p_nom: 10 })],
	});
	await waitFor(() => expect(cell("Z2 wind", "p_nom")).toHaveFocus());
});

test("a header clicked after Enter on an unchanged cell keeps the focus through its sort", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z1 gas", "p_nom"));
	await screen.findByRole("textbox", { name: "P nom of Z1 gas" });
	await userEvent.keyboard("{Enter}");
	await waitFor(() => expect(cell("Z2 wind", "p_nom")).toHaveFocus());
	const header = await screen.findByRole("columnheader", { name: /^p_nom\b/ });

	// Act
	await userEvent.click(within(header).getByText("p_nom"));

	// Assert
	await waitFor(() => expect(header).toHaveAttribute("aria-sort", "ascending"));
	expect(header).toContainElement(document.activeElement as HTMLElement);
});

test.each([
	["Alt+Enter", "{Alt>}{Enter}{/Alt}"],
	["Enter on the last row", "{Enter}"],
])(
	"%s renaming a row the draft adds keeps the focus on the renamed row",
	async (_, keys) => {
		// Arrange
		storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
			baseVersion: "v7",
			entries: [
				{
					op: "create",
					type: "generators",
					name: "Z3 solar",
					id: "c1",
					body: { bus: "Z3", p_nom: 300 },
				},
			],
			series: {},
		});
		await open();
		const header = await screen.findByRole("columnheader", { name: /^name\b/ });
		await userEvent.click(within(header).getByText("name"));
		await waitFor(() =>
			expect(header).toHaveAttribute("aria-sort", "ascending"),
		);
		await userEvent.dblClick(cell("Z3 solar", "name"));
		const input = await screen.findByRole("textbox", { name: "Name" });
		await userEvent.clear(input);
		await userEvent.type(input, "A solar");

		// Act
		await userEvent.keyboard(keys);

		// Assert
		await waitFor(() => expect(queryCellOf("Z3 solar", "name")).toBeNull());
		const rowIndex = (name: string) =>
			Number(cell(name, "name").closest("[role=row]")?.ariaRowIndex);
		expect(rowIndex("A solar")).toBeLessThan(rowIndex("Z1 gas"));
		await waitFor(() => expect(cell("A solar", "name")).toHaveFocus());
	},
);

test("a series cell reads its steps and opens no editor", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.dblClick(cell("Z2 wind", "p_max_pu"));

	// Assert
	expect(cell("Z2 wind", "p_max_pu")).toHaveTextContent("24 steps");
	expect(screen.queryByRole("textbox")).toBeNull();
});

test("an output cell opens no editor, and a drafted row's outputs are left out", async () => {
	// Arrange
	setUp(SOLVED);
	localStorage.setItem(
		"conductor.columns.pypsa/generators",
		JSON.stringify(FIELDS.map((each) => each.name)),
	);
	await open();
	await waitFor(() =>
		expect(cell("Z1 gas", "p_nom_opt")).toHaveTextContent("1,700"),
	);

	// Act
	await userEvent.dblClick(cell("Z2 wind", "p_nom_opt"));
	expect(screen.queryByRole("textbox")).toBeNull();
	await editCell("Z1 gas", "p_nom", "P nom", "2000");

	// Assert
	await waitFor(() =>
		expect(cell("Z1 gas", "p_nom_opt")).toHaveTextContent("—"),
	);
	expect(cell("Z2 wind", "p_nom_opt")).toHaveTextContent("950");
});

test("a component the draft adds shows as a marked row", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z3 solar",
				body: { bus: "Z3", p_nom: 300 },
			},
		],
		series: {},
	});

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(cell("Z3 solar", "p_nom")).toHaveTextContent("300"),
	);
	expect(marked("Z3 solar", "name")).toBe(true);
	expect(
		within(cell("Z3 solar", "name")).getByText("Added in your draft"),
	).toHaveClass("sr-only");
	expect(marked("Z1 gas", "name")).toBe(false);
	expect(
		within(cell("Z1 gas", "name")).queryByText("Added in your draft"),
	).toBeNull();
});

test("a port only a component the draft adds holds gets its column", async () => {
	// Arrange
	arrange({
		fields: {
			links: [
				field("bus0", { value_type: "string", required: true, rank: 1 }),
				field("bus1", { value_type: "string", required: true, rank: 2 }),
			],
		},
		families: {
			links: [
				{
					name: "bus",
					base: "bus1",
					input: true,
					pattern: "^bus(?:[2-9]|[1-9]\\d+)$",
					members: "",
					references: null,
				},
			],
		},
		rows: {
			links: [
				{ component_type: "Link", name: "L1", bus0: "Z1", bus1: "Z2" },
			] as ComponentBody[],
		},
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "links",
				name: "L2",
				body: { bus0: "Z1", bus1: "Z2", bus2: "Z3" },
			},
		],
		series: {},
	});

	// Act
	await open(`${NETWORK}/components/links`, "L1");

	// Assert
	await waitFor(() => expect(cell("L2", "bus2")).toHaveTextContent("Z3"));
});

test("an earlier version opens no editor", async () => {
	// Arrange
	setUp();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		versionRows: { generators: GENERATORS },
	});

	// Act
	await open(`${NETWORK}/versions/v3/components/generators`);
	await userEvent.dblClick(cell("Z1 gas", "p_nom"));
	await userEvent.click(box("Z1 gas"));
	await userEvent.dblClick(cell("Z1 gas", "p_nom_extendable"));

	// Assert
	expect(screen.queryByRole("textbox")).toBeNull();
	expect(box("Z1 gas")).toHaveAttribute("aria-readonly", "true");
	expect(box("Z1 gas")).not.toBeChecked();
	expect(queryBoolEditor(EXTENDABLE)).toBeNull();
	expect(await stored()).toBeUndefined();
});

test("a reader shows the writer's draft, but opens no editor and offers no add", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
		series: {},
	});
	holdElsewhere(LOCK);

	// Act
	await open();
	await screen.findByText("Editing in another tab");
	await userEvent.dblClick(cell("Z1 gas", "p_nom"));
	await userEvent.click(box("Z1 gas"));
	await userEvent.dblClick(cell("Z1 gas", "p_nom_extendable"));

	// Assert
	expect(cell("Z1 gas", "p_nom")).toHaveTextContent("2,000");
	expect(screen.queryByRole("textbox")).toBeNull();
	expect(box("Z1 gas")).toHaveAttribute("aria-readonly", "true");
	expect(box("Z1 gas")).not.toBeChecked();
	expect(queryBoolEditor(EXTENDABLE)).toBeNull();
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
	});
	expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
	expect(screen.queryByRole("button", { name: /^Add an? / })).toBeNull();
});

test("a reader edits once the writer's tab lets go", async () => {
	// Arrange
	const release = holdElsewhere(LOCK);
	await open();
	await screen.findByText("Editing in another tab");

	// Act
	release();
	await waitFor(() =>
		expect(screen.queryByText("Editing in another tab")).toBeNull(),
	);
	await editCell("Z1 gas", "p_nom", "P nom", "2000");

	// Assert
	expect(await stored()).toBeDefined();
	expect(cell("Z1 gas", "p_nom")).toHaveTextContent("2,000");
});

test("an earlier version shows none of the draft", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		versionRows: { generators: GENERATORS },
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
		series: {},
	});

	// Act
	await open(`${NETWORK}/versions/v3/components/generators`);

	// Assert
	expect(cell("Z1 gas", "p_nom")).toHaveTextContent("1,600");
	expect(marked("Z1 gas", "p_nom")).toBe(false);
	const list = within(
		screen.getByRole("navigation", { name: "Component types" }),
	);
	expect(list.getByRole("link", { name: /^Generators/ })).toBeVisible();
	expect(list.queryByText(/edited in your draft/)).toBeNull();
});

test("Enter on a drafted cell opens its editor holding the draft value", async () => {
	// Arrange
	await open();
	await editCell("Z1 gas", "p_nom", "P nom", "2000");
	await userEvent.click(cell("Z1 gas", "p_nom"));

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(
		await screen.findByRole("textbox", { name: "P nom of Z1 gas" }),
	).toHaveValue("2000");
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
	});
});

test("Enter on text left as it was records no step for Undo", async () => {
	// Arrange
	await open();
	await editCell("Z2 wind", "p_nom", "P nom", "1000");
	await userEvent.dblClick(cell("Z1 gas", "p_nom"));
	await waitFor(() =>
		expect(
			screen.getByRole("textbox", { name: "P nom of Z1 gas" }),
		).toHaveFocus(),
	);
	await userEvent.keyboard("{Enter}");
	await waitFor(() =>
		expect(
			screen.queryByRole("textbox", { name: "P nom of Z1 gas" }),
		).toBeNull(),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	expect(await stored()).toBeUndefined();
});

test.each([
	["a saved text with spaces round it", "carrier", "Carrier", " AC "],
	["a blank optional text", "notes", "Notes", ""],
])(
	"Enter on %s left as it was stores nothing",
	async (_, column, label, saved) => {
		// Arrange
		arrange({
			fields: {
				generators: [
					...FIELDS,
					field("notes", { value_type: "string", rank: 8 }),
				],
			},
			rows: {
				generators: [
					{
						component_type: "Generator",
						name: "Z1 gas",
						bus: "Z1",
						carrier: saved,
						notes: saved,
					},
				] as ComponentBody[],
				buses: BUSES,
			},
		});
		await open();
		await userEvent.click(cell("Z1 gas", column));
		await userEvent.keyboard("{Enter}");
		await screen.findByRole("textbox", { name: `${label} of Z1 gas` });

		// Act
		await userEvent.keyboard("{Enter}");

		// Assert
		await waitFor(() =>
			expect(
				screen.queryByRole("textbox", { name: `${label} of Z1 gas` }),
			).toBeNull(),
		);
		expect(await stored()).toBeUndefined();
	},
);

test("Enter on an empty required field left empty closes with no reason", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z1 gas", "carrier"));
	await waitFor(() =>
		expect(
			screen.getByRole("textbox", { name: "Carrier of Z1 gas" }),
		).toHaveFocus(),
	);

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("textbox", { name: "Carrier of Z1 gas" }),
		).toBeNull(),
	);
	expect(screen.queryByRole("alert")).toBeNull();
	expect(await stored()).toBeUndefined();
});

test("a required field emptied stays in the editor with the reason", async () => {
	// Arrange
	await open();

	// Act
	await editCell("Z1 gas", "carrier", "Carrier", " ");

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"Carrier is required.",
	);
	expect(
		screen.getByRole("textbox", { name: "Carrier of Z1 gas" }),
	).toHaveValue(" ");
	expect(await stored()).toBeUndefined();
});

test("typing over a selected cell starts an edit with what was typed", async () => {
	// Arrange
	await open();
	await userEvent.click(cell("Z1 gas", "p_nom"));

	// Act
	await userEvent.keyboard("7");
	const input = await screen.findByRole("textbox", { name: "P nom of Z1 gas" });
	await userEvent.type(input, "5{Enter}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 75 }, { p_nom: 1600 })],
	});
});

test("typing over a selected reference cell starts its search with what was typed", async () => {
	// Arrange
	await open();
	await userEvent.click(cell("Z1 gas", "bus"));

	// Act
	await userEvent.keyboard("Z");
	const picker = await screen.findByRole("combobox", { name: "Bus of Z1 gas" });
	expect(picker).toHaveValue("Z");
	await userEvent.type(picker, "3");
	await screen.findByRole("option", { name: "Z3" });
	expect(screen.queryByRole("option", { name: "Z1" })).toBeNull();
	await userEvent.click(screen.getByRole("option", { name: "Z3" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { bus: "Z3" }, { bus: "Z1" })],
	});
});

test("Enter straight after typing over a selected reference cell picks the first match", async () => {
	// Arrange
	await open();
	await userEvent.click(cell("Z1 gas", "bus"));
	await userEvent.keyboard("3");
	const picker = await screen.findByRole("combobox", { name: "Bus of Z1 gas" });
	await screen.findByRole("option", { name: "Z3" });

	// Act
	await userEvent.type(picker, "{Enter}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { bus: "Z3" }, { bus: "Z1" })],
	});
	await waitFor(() => expect(cell("Z2 wind", "bus")).toHaveFocus());
});

test.each(COMPOSING)(
	"Enter that ends %s in a reference cell typed over picks nothing",
	async (_, composing) => {
		// Arrange
		await open();
		await userEvent.click(cell("Z1 gas", "bus"));
		await userEvent.keyboard("3");
		const picker = await screen.findByRole("combobox", {
			name: "Bus of Z1 gas",
		});
		await screen.findByRole("option", { name: "Z3" });

		// Act
		fireEvent.keyDown(picker, { key: "Enter", ...composing });

		// Assert
		expect(screen.getByRole("combobox", { name: "Bus of Z1 gas" })).toHaveValue(
			"3",
		);
		expect(await stored()).toBeUndefined();
	},
);

test.each(COMPOSING)(
	"Escape that ends %s in a reference cell leaves the picker open",
	async (_, composing) => {
		// Arrange
		await open();
		await userEvent.dblClick(cell("Z1 gas", "bus"));
		const picker = await screen.findByRole("combobox", {
			name: "Bus of Z1 gas",
		});
		await screen.findByRole("option", { name: "Z3" });

		// Act
		fireEvent.keyDown(picker, { key: "Escape", ...composing });

		// Assert
		expect(
			screen.getByRole("combobox", { name: "Bus of Z1 gas" }),
		).toBeVisible();
		expect(await stored()).toBeUndefined();
	},
);

test("Tab on a number that does not parse keeps it in the editor with the reason", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z1 gas", "p_nom"));
	const input = await screen.findByRole("textbox", { name: "P nom of Z1 gas" });
	await userEvent.clear(input);
	await userEvent.type(input, "lots");

	// Act
	await userEvent.tab();

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent("Enter a number.");
	expect(screen.getByRole("textbox", { name: "P nom of Z1 gas" })).toHaveValue(
		"lots",
	);
	expect(await stored()).toBeUndefined();
});

test("Tab on a number that parses keeps the edit", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z1 gas", "p_nom"));
	const input = await screen.findByRole("textbox", { name: "P nom of Z1 gas" });
	await userEvent.clear(input);
	await userEvent.type(input, "2000");

	// Act
	await userEvent.tab();

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
	});
	expect(screen.queryByRole("textbox", { name: "P nom of Z1 gas" })).toBeNull();
});

test("a click elsewhere keeps the edit", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z1 gas", "p_nom"));
	const input = await screen.findByRole("textbox", { name: "P nom of Z1 gas" });
	await userEvent.clear(input);
	await userEvent.type(input, "2000");

	// Act
	await userEvent.click(cell("Z2 wind", "name"));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
	});
});

test("a click elsewhere keeps a number that does not parse in the editor with the reason", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z1 gas", "p_nom"));
	const input = await screen.findByRole("textbox", { name: "P nom of Z1 gas" });
	await userEvent.clear(input);
	await userEvent.type(input, "lots");

	// Act
	await userEvent.click(cell("Z2 wind", "name"));

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent("Enter a number.");
	expect(screen.getByRole("textbox", { name: "P nom of Z1 gas" })).toHaveValue(
		"lots",
	);
	expect(await stored()).toBeUndefined();
});

test("Ctrl+Enter on an emptied reference search resets the range, not to the name it held", async () => {
	// Arrange
	const user = userEvent.setup();
	await open(LINE_PATH, "L1");
	await user.click(cell("L1", "type"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}{Enter}");
	const picker = await screen.findByRole("combobox", { name: "Type of L2" });
	await screen.findByRole("option", { name: STANDARD });
	await user.clear(picker);

	// Act
	await user.keyboard("{Control>}{Enter}{/Control}");

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			entries: [
				{
					op: "update",
					type: "lines",
					name: "L2",
					patch: { type: null },
					before: { type: STANDARD },
				},
			],
		}),
	);
	expect(shown("L2", "type")).not.toContain(STANDARD);
});

test("Ctrl+Enter after a name moved to with the arrow keys is searched away resets the range", async () => {
	// Arrange
	const user = userEvent.setup();
	await open(LINE_PATH, "L1");
	await user.click(cell("L1", "type"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}{Enter}");
	const picker = await screen.findByRole("combobox", { name: "Type of L2" });
	await screen.findByRole("option", { name: STANDARD });
	await user.keyboard("{ArrowDown}");
	await user.clear(picker);
	await user.type(picker, "   ");

	// Act
	await user.keyboard("{Control>}{Enter}{/Control}");

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			entries: [
				{
					op: "update",
					type: "lines",
					name: "L2",
					patch: { type: null },
					before: { type: STANDARD },
				},
			],
		}),
	);
});

test("a reference emptied, then a click elsewhere, resets the field to its default", async () => {
	// Arrange
	await open(LINE_PATH, "L1");
	await userEvent.dblClick(cell("L2", "type"));
	const picker = await screen.findByRole("combobox", { name: "Type of L2" });
	await userEvent.clear(picker);

	// Act
	await userEvent.click(cell("L1", "name"));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "update",
				type: "lines",
				name: "L2",
				patch: { type: null },
				before: { type: STANDARD },
			},
		],
	});
});

test("an editor left open a moment still takes what is typed", async () => {
	// Arrange
	await open();
	const anchor = cell("Z1 gas", "p_nom");
	await userEvent.dblClick(anchor);
	await screen.findByRole("textbox", { name: "P nom of Z1 gas" });
	// AG Grid measures a popup editor's cell every 200 ms; wait for one check.
	const measured = vi.spyOn(Element.prototype, "getBoundingClientRect");
	onTestFinished(() => measured.mockRestore());
	await waitFor(() => expect(measured.mock.contexts).toContain(anchor));

	// Act
	const input = screen.getByRole("textbox", { name: "P nom of Z1 gas" });
	await userEvent.clear(input);
	await userEvent.type(input, "2000{Enter}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
	});
});

test("a whole number too large to keep exactly stays in the editor with the reason", async () => {
	// Arrange
	await open();

	// Act
	await editCell("Z1 gas", "min_up_time", "Min up time", "9007199254740993");

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"That number is too large to keep exactly.",
	);
	expect(await stored()).toBeUndefined();
});

test("a reference cell lists a component the draft adds", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [{ op: "create", type: "buses", name: "Z4", body: {} }],
		series: {},
	});
	await open();

	// Act
	await userEvent.dblClick(cell("Z1 gas", "bus"));

	// Assert
	expect(await screen.findByRole("option", { name: "Z4" })).toBeVisible();
	expect(screen.getByRole("option", { name: "Z1" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
});

test("a reference emptied, then typed back, then a click elsewhere, leaves the field as it was", async () => {
	// Arrange
	await open(LINE_PATH, "L1");
	await userEvent.dblClick(cell("L2", "type"));
	const picker = await screen.findByRole("combobox", { name: "Type of L2" });
	await userEvent.clear(picker);
	await userEvent.type(picker, STANDARD);

	// Act
	await userEvent.click(cell("L1", "name"));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("combobox", { name: "Type of L2" })).toBeNull(),
	);
	expect(await stored()).toBeUndefined();
	expect(cell("L2", "type")).toHaveTextContent(STANDARD);
});

test("a reference emptied, typed in and emptied again, then a click elsewhere, resets the field to its default", async () => {
	// Arrange
	await open(LINE_PATH, "L1");
	await userEvent.dblClick(cell("L2", "type"));
	const picker = await screen.findByRole("combobox", { name: "Type of L2" });
	await userEvent.clear(picker);
	await userEvent.type(picker, "Al");
	await userEvent.clear(picker);

	// Act
	await userEvent.click(cell("L1", "name"));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "update",
				type: "lines",
				name: "L2",
				patch: { type: null },
				before: { type: STANDARD },
			},
		],
	});
});

const LINE_PATH = `${NETWORK}/components/lines`;

test("a line's type can be set to a standard type from the catalogue", async () => {
	// Arrange
	await open(LINE_PATH, "L1");
	await userEvent.dblClick(cell("L1", "type"));
	await screen.findByRole("option", { name: STANDARD });

	// Act
	await userEvent.click(screen.getByRole("option", { name: STANDARD }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "update",
				type: "lines",
				name: "L1",
				patch: { type: STANDARD },
				before: { type: null },
			},
		],
	});
	await waitFor(() => expect(cell("L1", "type")).toHaveTextContent(STANDARD));
});

test("a reference holding a standard type opens with it picked", async () => {
	// Arrange
	await open(LINE_PATH, "L1");

	// Act
	await userEvent.dblClick(cell("L2", "type"));

	// Assert
	expect(await screen.findByRole("option", { name: STANDARD })).toHaveAttribute(
		"aria-selected",
		"true",
	);
});

test("an optional reference resets to its default", async () => {
	// Arrange
	await open(LINE_PATH, "L1");
	await userEvent.dblClick(cell("L2", "type"));

	// Act
	await userEvent.click(
		await screen.findByRole("option", { name: "Reset to default" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "update",
				type: "lines",
				name: "L2",
				patch: { type: null },
				before: { type: STANDARD },
			},
		],
	});
});

test("a required reference offers no reset", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.dblClick(cell("Z1 gas", "bus"));

	// Assert
	await screen.findByRole("option", { name: "Z1" });
	expect(
		screen.queryByRole("option", { name: /^Reset to default/ }),
	).toBeNull();
});

test("a reference whose names cannot be read says so, and tries again", async () => {
	// Arrange
	let fail = true;
	server.use(
		getListComponentsMockHandler(({ params }) => {
			if (params.type === "buses" && fail) {
				throw HttpResponse.json(
					{
						type: "about:blank",
						title: "Unavailable",
						status: 503,
						detail: "Names are unavailable.",
					},
					{ status: 503 },
				);
			}
			return {
				version_id: "v7",
				items: params.type === "buses" ? BUSES : GENERATORS,
				total: 0,
				limit: null,
				offset: 0,
			};
		}),
	);
	await open();
	await userEvent.dblClick(cell("Z1 gas", "bus"));

	// Act
	const failed = await screen.findByRole("alert");
	fail = false;
	await userEvent.click(
		within(failed).getByRole("button", { name: "Try again" }),
	);

	// Assert
	expect(failed).toHaveTextContent("Names are unavailable.");
	expect(await screen.findByRole("option", { name: "Z3" })).toBeVisible();
});

test("an edit to the value a cell already holds records no step for Undo", async () => {
	// Arrange
	await open();
	await editCell("Z2 wind", "p_nom", "P nom", "1000");
	await editCell("Z1 gas", "p_nom", "P nom", "1600.0");
	await waitFor(() =>
		expect(
			screen.queryByRole("textbox", { name: "P nom of Z1 gas" }),
		).toBeNull(),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	expect(await stored()).toBeUndefined();
});

test("a true/false editor on a solved row stays open as it flips", async () => {
	// Arrange
	setUp({ ...SOLVED, series: { "Z1 gas": { p: 24 } } });
	await open();
	await userEvent.dblClick(cell("Z1 gas", "p_nom_extendable"));
	await userEvent.click(await findBoolEditor(EXTENDABLE));
	await stored();

	// Act
	await userEvent.click(await findBoolEditor(EXTENDABLE));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom_extendable: false }, { p_nom_extendable: null }),
		],
	});
	expect(queryBoolEditor(EXTENDABLE)).not.toBeChecked();
});

test("a reference whose type another field names is typed in", async () => {
	// Arrange
	await open(`${NETWORK}/components/shapes`, "S1");

	// Act
	await editCell("S1", "idx", "Idx", "Z3");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "update",
				type: "shapes",
				name: "S1",
				patch: { idx: "Z3" },
				before: { idx: "Z1" },
			},
		],
	});
});

test.each(["Delete", "Backspace"])(
	"%s clears a cell to its default, drafted or not",
	async (key) => {
		// Arrange
		await open();
		await editCell("Z1 gas", "p_nom", "P nom", "2000");
		await stored();

		// Act
		await userEvent.click(cell("Z1 gas", "p_nom"));
		await userEvent.keyboard(`{${key}}`);
		await userEvent.click(cell("Z2 wind", "p_nom_extendable"));
		await userEvent.keyboard(`{${key}}`);

		// Assert
		expect(await stored()).toMatchObject({
			entries: [
				update("Z1 gas", { p_nom: null }, { p_nom: 1600 }),
				update(
					"Z2 wind",
					{ p_nom_extendable: null },
					{ p_nom_extendable: true },
				),
			],
		});
		await waitFor(() => expect(shown("Z1 gas", "p_nom")).toBe("0"));
		expect(box("Z2 wind")).not.toBeChecked();
		expect(
			screen.queryByRole("textbox", { name: "P nom of Z1 gas" }),
		).toBeNull();
		expect(queryBoolEditor(WIND_EXTENDABLE)).toBeNull();
	},
);

test.each([
	["a required cell", "Z1 gas", "bus"],
	["a series cell", "Z2 wind", "p_max_pu"],
])(
	"Delete on %s changes nothing and warns of nothing",
	async (_, row, column) => {
		// Arrange
		const warn = vi.spyOn(console, "warn");
		onTestFinished(() => warn.mockRestore());
		await open();
		await editCell("Z2 wind", "p_nom", "P nom", "1000");
		await stored();
		await userEvent.click(cell(row, column));

		// Act
		await userEvent.keyboard("{Delete}");

		// Assert
		expect(await stored()).toMatchObject({
			entries: [update("Z2 wind", { p_nom: 1000 }, { p_nom: 900 })],
		});
		expect(warn).not.toHaveBeenCalled();
	},
);

test("an editor on a row the draft adds writes nothing once another tab discards the draft", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z3 solar",
				body: { bus: "Z3", p_nom: 300 },
			},
		],
		series: {},
	});
	await open();
	await userEvent.dblClick(cell("Z3 solar", "p_nom"));
	const input = await screen.findByRole("textbox", {
		name: "P nom of Z3 solar",
	});
	await userEvent.clear(input);
	await userEvent.type(input, "400");
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, undefined);

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(await stored()).toBeUndefined();
	await waitFor(() => expect(queryCellOf("Z3 solar", "name")).toBeNull());
});

test("an editor on a row another tab's draft no longer adds leaves that draft as stored and tells no tab", async () => {
	// Arrange
	const told = vi.spyOn(BroadcastChannel.prototype, "postMessage");
	onTestFinished(() => told.mockRestore());
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z3 solar",
				body: { bus: "Z3", p_nom: 300 },
			},
		],
		series: {},
	});
	await open();
	await userEvent.dblClick(cell("Z3 solar", "p_nom"));
	const input = await screen.findByRole("textbox", {
		name: "P nom of Z3 solar",
	});
	await userEvent.clear(input);
	await userEvent.type(input, "400");
	const theirs = {
		baseVersion: "v7",
		entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
		series: {},
		stamp: "another-tab",
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, theirs);

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(await stored()).toEqual(theirs);
	await waitFor(() => expect(queryCellOf("Z3 solar", "name")).toBeNull());
	expect(told).not.toHaveBeenCalled();
});

test("an editor on a row the draft adds writes nothing once another tab renames that create and gives its name to another", async () => {
	// Arrange
	const solar = {
		op: "create",
		type: "generators",
		name: "Z3 solar",
		id: "c1",
		body: { bus: "Z3", p_nom: 300 },
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [solar],
		series: {},
	});
	await open();
	await userEvent.dblClick(cell("Z3 solar", "p_nom"));
	const input = await screen.findByRole("textbox", {
		name: "P nom of Z3 solar",
	});
	await userEvent.clear(input);
	await userEvent.type(input, "400");
	const theirs = {
		baseVersion: "v7",
		entries: [
			{ ...solar, name: "Z3 solar old" },
			{ ...solar, id: "c2", body: { bus: "Z1", p_nom: 50 } },
		],
		series: {},
		stamp: "another-tab",
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, theirs);

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("textbox", { name: "P nom of Z3 solar" }),
		).toBeNull(),
	);
	expect(await stored()).toEqual(theirs);
});

test("an editor on a row the draft adds without an id writes nothing once another tab renames that create and gives its name to one with an id", async () => {
	// Arrange
	const solar = {
		op: "create",
		type: "generators",
		name: "Z3 solar",
		body: { bus: "Z3", p_nom: 300 },
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [solar],
		series: {},
	});
	await open();
	await userEvent.dblClick(cell("Z3 solar", "p_nom"));
	const input = await screen.findByRole("textbox", {
		name: "P nom of Z3 solar",
	});
	await userEvent.clear(input);
	await userEvent.type(input, "400");
	const theirs = {
		baseVersion: "v7",
		entries: [
			{ ...solar, name: "Z3 solar old" },
			{ ...solar, id: "c2", body: { bus: "Z1", p_nom: 50 } },
		],
		series: {},
		stamp: "another-tab",
	};
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, theirs);

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("textbox", { name: "P nom of Z3 solar" }),
		).toBeNull(),
	);
	expect(await stored()).toEqual(theirs);
});

test("Enter on Try again, after typing over a type cell whose catalogue cannot be read, tries again and picks nothing", async () => {
	// Arrange
	let fail = true;
	server.use(
		getListFrameworkStandardTypesMockHandler(() => {
			if (fail)
				throw HttpResponse.json(
					{
						type: "about:blank",
						title: "Unavailable",
						status: 503,
						detail: "The catalogue is unavailable.",
					},
					{ status: 503 },
				);
			return { items: [{ name: STANDARD, values: { r_per_length: 0.03 } }] };
		}),
	);
	await open(LINE_PATH, "L1");
	await userEvent.click(cell("L1", "type"));
	await userEvent.keyboard("O");
	const picker = await screen.findByRole("combobox", { name: "Type of L1" });
	const failed = await screen.findByRole("alert");
	await screen.findByRole("option", { name: "Own type" });
	await waitFor(() => expect(picker).toHaveFocus());
	await userEvent.keyboard("{Tab}");
	expect(
		within(failed).getByRole("button", { name: "Try again" }),
	).toHaveFocus();
	fail = false;

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByText("The catalogue is unavailable.")).toBeNull(),
	);
	expect(screen.getByRole("combobox", { name: "Type of L1" })).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a reference picker lists names when the results cannot be read", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler(({ params, request }) => {
			if (
				params.type === "buses" &&
				new URL(request.url).searchParams.has("outputs")
			) {
				throw HttpResponse.json(
					{
						type: "about:blank",
						title: "Unavailable",
						status: 503,
						detail: "Results are unavailable.",
					},
					{ status: 503 },
				);
			}
			return {
				version_id: "v7",
				items: params.type === "buses" ? BUSES : GENERATORS,
				total: 0,
				limit: null,
				offset: 0,
			};
		}),
	);
	await open();

	// Act
	await userEvent.dblClick(cell("Z1 gas", "bus"));

	// Assert
	expect(await screen.findByRole("option", { name: "Z3" })).toBeVisible();
	expect(screen.queryByRole("alert")).toBeNull();
});

test("a drafted cell whose saved value is empty text says so", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler(({ params }) => ({
			version_id: "v7",
			items:
				params.type === "buses"
					? BUSES
					: GENERATORS.map((each) => ({ ...each, carrier: "" })),
			total: 0,
			limit: null,
			offset: 0,
		})),
	);
	await open();

	// Act
	await editCell("Z1 gas", "carrier", "Carrier", "coal");

	// Assert
	expect(
		await within(cell("Z1 gas", "carrier")).findByTitle(
			"Draft · saved value empty",
		),
	).toBeVisible();
});

test("the open true/false editor shows the value Undo takes it back to", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z1 gas", "p_nom_extendable"));
	await userEvent.click(await findBoolEditor(EXTENDABLE));
	await stored();

	// Act
	await userEvent.keyboard("{Control>}z{/Control}");

	// Assert
	expect(await stored()).toBeUndefined();
	await waitFor(() => expect(queryBoolEditor(EXTENDABLE)).not.toBeChecked());
});

const WIND_EXTENDABLE = "P nom extendable of Z2 wind";

test("Tab moves from the true/false editor to Reset to default, where Enter resets", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z2 wind", "p_nom_extendable"));
	await waitFor(() => expect(queryBoolEditor(WIND_EXTENDABLE)).toHaveFocus());

	// Act
	await userEvent.keyboard("{Tab}");
	expect(
		screen.getByRole("button", { name: "Reset to default (False)" }),
	).toHaveFocus();
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z2 wind", { p_nom_extendable: null }, { p_nom_extendable: true }),
		],
	});
	const control = await findBoolEditor(WIND_EXTENDABLE);
	await waitFor(() => expect(control).not.toBeChecked());
	expect(control).toHaveFocus();
});

test("Enter on the true/false editor closes the editor without a flip", async () => {
	// Arrange
	await open();
	await userEvent.dblClick(cell("Z2 wind", "p_nom_extendable"));
	await waitFor(() => expect(queryBoolEditor(WIND_EXTENDABLE)).toHaveFocus());

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() => expect(queryBoolEditor(WIND_EXTENDABLE)).toBeNull());
	expect(await stored()).toBeUndefined();
});

test("a catalogue that cannot be read still offers the network's own types and the reset", async () => {
	// Arrange
	server.use(
		getListFrameworkStandardTypesMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "about:blank",
					title: "Unavailable",
					status: 503,
					detail: "The catalogue is unavailable.",
				},
				{ status: 503 },
			);
		}),
	);
	await open(LINE_PATH, "L1");
	await userEvent.dblClick(cell("L1", "type"));
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"The catalogue is unavailable.",
	);

	// Act
	await userEvent.click(
		await screen.findByRole("option", { name: "Own type" }),
	);
	await waitFor(() => expect(cell("L1", "type")).toHaveTextContent("Own type"));
	await userEvent.dblClick(cell("L2", "type"));
	await userEvent.click(
		await screen.findByRole("option", { name: "Reset to default" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "update",
				type: "lines",
				name: "L1",
				patch: { type: "Own type" },
				before: { type: null },
			},
			{
				op: "update",
				type: "lines",
				name: "L2",
				patch: { type: null },
				before: { type: STANDARD },
			},
		],
	});
});

test("an edit to the value a cell already holds tells no other tab", async () => {
	// Arrange
	const heard: unknown[] = [];
	const otherTab = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => otherTab.close());
	otherTab.onmessage = (event) => heard.push(event.data);
	await open();
	await editCell("Z1 gas", "p_nom", "P nom", "1600.0");
	await stored();
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(heard).toEqual([]);

	// Act
	await editCell("Z2 wind", "p_nom", "P nom", "1000");
	await stored();

	// Assert
	await waitFor(() => expect(heard).toEqual([KEY]));
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(heard).toEqual([KEY]);
});

test("Export counts the components the draft adds", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [{ op: "create", type: "generators", name: "Z3 solar", body: {} }],
		series: {},
	});
	await open();
	await findCellOf("Z3 solar", "name");

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Export" }));

	// Assert
	expect(await screen.findByText("All 3 rows")).toBeVisible();
});

const withDefault = (
	fields: FieldDescription[],
	name: string,
	fallback: FieldDescription["default"],
) =>
	fields.map((each) =>
		each.name === name ? { ...each, default: fallback } : each,
	);

test("an emptied number cell shows its default as the locale writes it", async () => {
	// Arrange
	setUp(undefined, { generators: withDefault(FIELDS, "p_nom", 1600) });
	await open();
	await userEvent.dblClick(cell("Z2 wind", "p_nom"));
	const input = await screen.findByRole("textbox", {
		name: "P nom of Z2 wind",
	});

	// Act
	await userEvent.clear(input);

	// Assert
	expect(input).toHaveAttribute("placeholder", "default 1,600");
});

test("a set true/false cell's reset names the default, in its title too", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.dblClick(cell("Z2 wind", "p_nom_extendable"));

	// Assert
	const reset = await screen.findByRole("button", {
		name: "Reset to default (False)",
	});
	expect(reset).toHaveAttribute("title", "Reset to default (False)");
});

test("an optional reference with a default names it in its reset", async () => {
	// Arrange
	setUp(undefined, { lines: withDefault(LINE_FIELDS, "type", "Own type") });
	await open(LINE_PATH, "L1");
	await userEvent.dblClick(cell("L2", "type"));

	// Act
	await userEvent.click(
		await screen.findByRole("option", { name: "Reset to default (Own type)" }),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{ op: "update", type: "lines", name: "L2", patch: { type: null } },
		],
	});
});

test("names that arrive late leave the search as typed", async () => {
	// Arrange
	const arrive = namesArriveLate("buses", BUSES);
	await open();
	await userEvent.dblClick(cell("Z1 gas", "bus"));
	const picker = await screen.findByRole("combobox", { name: "Bus of Z1 gas" });
	await screen.findByText("Loading…");
	await userEvent.type(picker, "Z3");

	// Act
	arrive();

	// Assert
	await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
	expect(picker).toHaveValue("Z3");
	expect(screen.getByRole("option", { name: "Z3" })).toBeVisible();
	expect(screen.queryByRole("option", { name: "Z1" })).toBeNull();
});

test("Tab reaches Try again when a reference's names cannot be read, and back", async () => {
	// Arrange
	let fail = true;
	server.use(
		getListComponentsMockHandler(({ params }) => {
			if (params.type === "buses" && fail) {
				throw HttpResponse.json(
					{
						type: "about:blank",
						title: "Unavailable",
						status: 503,
						detail: "Names are unavailable.",
					},
					{ status: 503 },
				);
			}
			return {
				version_id: "v7",
				items: params.type === "buses" ? BUSES : GENERATORS,
				total: 0,
				limit: null,
				offset: 0,
			};
		}),
	);
	await open();
	await userEvent.click(cell("Z1 gas", "bus"));
	await userEvent.keyboard("{Enter}");
	const picker = await screen.findByRole("combobox", { name: "Bus of Z1 gas" });
	const failed = await screen.findByRole("alert");
	const retry = within(failed).getByRole("button", { name: "Try again" });
	await waitFor(() => expect(picker).toHaveFocus());

	// Act
	await userEvent.keyboard("{Tab}");
	expect(retry).toHaveFocus();
	await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
	expect(picker).toHaveFocus();
	await userEvent.keyboard("{Tab}");
	fail = false;
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(await screen.findByRole("option", { name: "Z3" })).toBeVisible();
	expect(picker).toHaveFocus();
	expect(await stored()).toBeUndefined();
});

test("Escape on Try again closes the editor, writes nothing and returns to the cell", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler(({ params }) => {
			if (params.type === "buses") {
				throw HttpResponse.json(
					{
						type: "about:blank",
						title: "Unavailable",
						status: 503,
						detail: "Names are unavailable.",
					},
					{ status: 503 },
				);
			}
			return {
				version_id: "v7",
				items: GENERATORS,
				total: 0,
				limit: null,
				offset: 0,
			};
		}),
	);
	await open();
	await userEvent.click(cell("Z1 gas", "bus"));
	await userEvent.keyboard("{Enter}");
	const picker = await screen.findByRole("combobox", { name: "Bus of Z1 gas" });
	const failed = await screen.findByRole("alert");
	await waitFor(() => expect(picker).toHaveFocus());
	await userEvent.keyboard("{Tab}");
	expect(
		within(failed).getByRole("button", { name: "Try again" }),
	).toHaveFocus();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("combobox", { name: "Bus of Z1 gas" }),
		).toBeNull(),
	);
	await waitFor(() => expect(cell("Z1 gas", "bus")).toHaveFocus());
	expect(await stored()).toBeUndefined();
});

test("a type whose only rows the draft adds stays listed, with its badge, on another type", async () => {
	// Arrange
	arrange({
		counts: { generators: 2, links: 0 },
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "links",
				name: "L1",
				body: { bus0: "Z1", bus1: "Z2" },
			},
		],
		series: {},
	});
	await open(`${NETWORK}/components/links`, "L1");
	const list = within(
		screen.getByRole("navigation", { name: "Component types" }),
	);

	// Act
	await userEvent.click(list.getByRole("link", { name: /^Generators/ }));

	// Assert
	await screen.findByRole("heading", { level: 1, name: "Generators" });
	const links = within(
		screen.getByRole("navigation", { name: "Component types" }),
	).getByRole("link", { name: /^Links/ });
	expect(links).toHaveTextContent("1 edited in your draft");
	expect(links).toHaveTextContent(/0$/);
});

test("typing a reference cell's own value over it and Enter keeps that value", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [
				{ component_type: "Generator", name: "G1", bus: "B", carrier: "gas" },
			] as ComponentBody[],
			buses: [
				{ component_type: "Bus", name: "A" },
				{ component_type: "Bus", name: "B" },
			] as ComponentBody[],
		},
	});
	await open(`${NETWORK}/components/generators`, "G1");
	await userEvent.click(cell("G1", "bus"));
	await userEvent.keyboard("B");
	const picker = await screen.findByRole("combobox", { name: "Bus of G1" });
	await screen.findByRole("option", { name: "B" });

	// Act
	await userEvent.type(picker, "{Enter}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("combobox", { name: "Bus of G1" })).toBeNull(),
	);
	expect(await stored()).toBeUndefined();
	await waitFor(() => expect(cell("G1", "bus")).toHaveTextContent("B"));
});

async function enterUntouched(open: string) {
	await userEvent.click(cell("Z1 gas", "p_nom"));
	await userEvent.keyboard(open);
	await screen.findByRole("textbox", { name: "P nom of Z1 gas" });
	await userEvent.keyboard("{Enter}");
}

test.each([
	["typed with grouping", () => editCell("Z1 gas", "p_nom", "P nom", "2,000")],
	["typed exactly", () => editCell("Z1 gas", "p_nom", "P nom", "2000")],
	["kept by Enter, then Enter", () => enterUntouched("{Enter}")],
	["kept by F2, then Enter", () => enterUntouched("{F2}")],
])(
	"a value entered again after its write failed, %s, is stored as one step for Undo",
	async (_, enterAgain) => {
		// Arrange
		await open();
		const stopAborts = abortIndexedDbCommits();
		await editCell("Z1 gas", "p_nom", "P nom", "2000");
		expect(await stored()).toBeUndefined();
		stopAborts();

		// Act
		await enterAgain();

		// Assert
		expect(await stored()).toMatchObject({
			entries: [update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 })],
		});
		await userEvent.click(
			screen.getByRole("button", { name: "Undo last edit" }),
		);
		expect(await stored()).toBeUndefined();
		expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull();
	},
);

test("Enter after a second character typed over an optional reference while its names load picks nothing", async () => {
	// Arrange
	let arrive = () => {};
	const arrived = new Promise<void>((resolve) => {
		arrive = resolve;
	});
	onTestFinished(() => arrive());
	server.use(
		getListComponentsMockHandler(async ({ params }) => {
			if (params.type === "line_types") await arrived;
			return {
				version_id: "v7",
				items: params.type === "line_types" ? LINE_TYPES : LINES,
				total: 0,
				limit: null,
				offset: 0,
			};
		}),
	);
	await open(LINE_PATH, "L1");
	await userEvent.click(cell("L2", "type"));
	await userEvent.keyboard("r");
	const picker = await screen.findByRole("combobox", { name: "Type of L2" });
	await screen.findByText("Loading…");
	await userEvent.type(picker, "e");
	await screen.findByRole("option", { name: "Reset to default" });

	// Act
	await userEvent.type(picker, "{Enter}");

	// Assert
	expect(await stored()).toBeUndefined();
});

test("Enter straight after typing over an optional reference while its names load picks nothing", async () => {
	// Arrange
	let arrive = () => {};
	const arrived = new Promise<void>((resolve) => {
		arrive = resolve;
	});
	onTestFinished(() => arrive());
	server.use(
		getListComponentsMockHandler(async ({ params }) => {
			if (params.type === "line_types") await arrived;
			return {
				version_id: "v7",
				items: params.type === "line_types" ? LINE_TYPES : LINES,
				total: 0,
				limit: null,
				offset: 0,
			};
		}),
	);
	await open(LINE_PATH, "L1");
	await userEvent.click(cell("L1", "type"));
	await userEvent.keyboard("e");
	const picker = await screen.findByRole("combobox", { name: "Type of L1" });
	await screen.findByRole("option", { name: STANDARD });
	await screen.findByText("Loading…");

	// Act
	await userEvent.type(picker, "{Enter}");

	// Assert
	expect(picker).toHaveAttribute("aria-expanded", "true");
	expect(picker).toHaveValue("e");
	expect(await stored()).toBeUndefined();
});

function namesArriveLate(type: string, items: ComponentBody[]) {
	let arrive = () => {};
	const arrived = new Promise<void>((resolve) => {
		arrive = resolve;
	});
	onTestFinished(() => arrive());
	server.use(
		getListComponentsMockHandler(async ({ params }) => {
			if (params.type === type) await arrived;
			return {
				version_id: "v7",
				items:
					params.type === type
						? items
						: params.type === "lines"
							? LINES
							: GENERATORS,
				total: 0,
				limit: null,
				offset: 0,
			};
		}),
	);
	return arrive;
}

test("Enter after the names arrive picks the match for what was typed while they loaded", async () => {
	// Arrange
	const arrive = namesArriveLate("buses", BUSES);
	await open();
	await userEvent.dblClick(cell("Z1 gas", "bus"));
	const picker = await screen.findByRole("combobox", { name: "Bus of Z1 gas" });
	await screen.findByText("Loading…");
	await userEvent.type(picker, "Z3");
	arrive();
	await screen.findByRole("option", { name: "Z3" });

	// Act
	await userEvent.type(picker, "{Enter}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { bus: "Z3" }, { bus: "Z1" })],
	});
});

test("Enter after the names arrive picks the first match for two characters typed over an optional reference", async () => {
	// Arrange
	const arrive = namesArriveLate("line_types", [
		{ component_type: "LineType", name: "Rebuilt" },
	] as ComponentBody[]);
	await open(LINE_PATH, "L1");
	await userEvent.click(cell("L2", "type"));
	await userEvent.keyboard("r");
	const picker = await screen.findByRole("combobox", { name: "Type of L2" });
	await screen.findByText("Loading…");
	await userEvent.type(picker, "e");
	arrive();
	await screen.findByRole("option", { name: "Rebuilt" });

	// Act
	await userEvent.type(picker, "{Enter}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "update",
				type: "lines",
				name: "L2",
				patch: { type: "Rebuilt" },
				before: { type: STANDARD },
			},
		],
	});
});
