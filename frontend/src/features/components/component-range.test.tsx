import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
	FieldReference,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { delay } from "msw";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { arrange, COUNTS, field, NETWORK } from "@/test/components";
import { findBoolEditor, queryBoolEditor } from "@/test/grid-rows";
import {
	abortIndexedDbCommits,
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

const KEY = draftKey("gb", "zonal");

const NAMES_A_BUS: FieldReference = {
	kind: "component",
	component_types: ["Bus"],
	type_from_field: null,
	component_type: null,
	strength: "required",
	also_catalogue: false,
};

// A save keeps an advisory reference that names nothing, and only warns.
const NAMES_A_BUS_LOOSELY: FieldReference = {
	...NAMES_A_BUS,
	strength: "advisory",
};

const FIELDS: FieldDescription[] = [
	{
		...field("bus", { value_type: "string", required: true, rank: 1 }),
		references: NAMES_A_BUS,
	},
	field("carrier", { value_type: "string", rank: 2 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
	field("p_max_pu", { group: "operation", default: 1, series: "optional" }),
];

const Z1_GAS = {
	component_type: "Generator",
	name: "Z1 gas",
	bus: "Z1",
	p_nom: 1600,
} as ComponentBody;
const Z2_WIND = {
	component_type: "Generator",
	name: "Z2 wind",
	bus: "Z2",
	carrier: "wind",
	p_nom: 900,
} as ComponentBody;
const Z3_SOLAR = {
	component_type: "Generator",
	name: "Z3 solar",
	bus: "Z3",
	p_nom: 300,
} as ComponentBody;

const GENERATORS = [Z1_GAS, Z2_WIND, Z3_SOLAR];

beforeEach(() => {
	vi.restoreAllMocks();
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": 24 } } },
	});
});

async function open() {
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
}

async function openAt(first: string) {
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell(first, "name"));
}

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| { entries: unknown[] }
		| undefined;
}

const update = (name: string, patch: object, before: object) => ({
	op: "update",
	type: "generators",
	name,
	patch,
	before,
});

async function editCell(
	user: ReturnType<typeof userEvent.setup>,
	row: string,
	column: string,
	label: string,
	text: string,
) {
	await user.dblClick(cell(row, column));
	const input = await screen.findByRole("textbox", {
		name: `${label} of ${row}`,
	});
	await user.clear(input);
	await user.type(input, `${text}{Enter}`);
}

function deleted(name: string) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "generators",
				name,
				cascade: false,
				referrers: [],
			},
		],
		series: {},
	});
}

function withRows(rows: ComponentBody[]) {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: rows },
		series: { generators: { p_max_pu: { "Z2 wind": 24 } } },
	});
}

const BUSES = [
	{ component_type: "Bus", name: "Z1" },
	{ component_type: "Bus", name: "Z2" },
	{ component_type: "Bus", name: "Z3" },
] as ComponentBody[];

function withBuses(fields: FieldDescription[] = FIELDS) {
	arrange({
		fields: { generators: fields },
		rows: { generators: GENERATORS, buses: BUSES },
		series: { generators: { p_max_pu: { "Z2 wind": 24 } } },
	});
}

// Two columns that both name a bus, as a link's two ends do.
function withTwoBusColumns() {
	withBuses([
		{
			...field("bus", { value_type: "string", required: true, rank: 1 }),
			references: NAMES_A_BUS,
		},
		{
			...field("bus_return", { value_type: "string", rank: 2 }),
			references: NAMES_A_BUS,
		},
		field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
	]);
}

function withAdvisoryBus() {
	withBuses([
		{
			...field("bus", { value_type: "string", required: true, rank: 1 }),
			references: NAMES_A_BUS_LOOSELY,
		},
		field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
	]);
}

// One column takes the framework's standard names and the other does not, so one menu
// cannot serve both.
function withUnlikeBusColumns() {
	withBuses([
		{
			...field("bus", { value_type: "string", required: true, rank: 1 }),
			references: NAMES_A_BUS,
		},
		{
			...field("bus_return", { value_type: "string", rank: 2 }),
			references: { ...NAMES_A_BUS, also_catalogue: true },
		},
	]);
}

function withWholeNumbers() {
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("n_units", { group: "capacity", value_type: "int", rank: 4 }),
			],
		},
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": 24 } } },
	});
}

function withTicksOnByDefault() {
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("p_nom_extendable", {
					group: "capacity",
					value_type: "bool",
					default: true,
					rank: 4,
				}),
			],
		},
		rows: { generators: GENERATORS },
	});
}

function withTwoTicks() {
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("p_nom_extendable", {
					group: "capacity",
					value_type: "bool",
					default: false,
					rank: 4,
				}),
				field("committable", {
					group: "capacity",
					value_type: "bool",
					default: false,
					rank: 5,
				}),
			],
		},
		rows: { generators: GENERATORS },
	});
}

// Every row holds a series, which no text can replace.
function withSeriesEverywhere() {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: {
			generators: {
				p_max_pu: { "Z1 gas": 24, "Z2 wind": 24, "Z3 solar": 24 },
			},
		},
	});
}

function withTicks() {
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("p_nom_extendable", {
					group: "capacity",
					value_type: "bool",
					default: false,
					rank: 4,
				}),
			],
		},
		rows: {
			generators: [Z1_GAS, { ...Z2_WIND, p_nom_extendable: true }, Z3_SOLAR],
		},
		series: { generators: { p_max_pu: { "Z2 wind": 24 } } },
	});
}

const CURVE = { "0.5": 400, "1": 900 };

const header = (column: string) =>
	screen.getByTestId(gridTestId.headerCell(column));

// jsdom resolves neither var() nor color-mix(), so a header is lit when a rule that
// gives it the accent's colour matches it.
function lit(column: string) {
	const element = header(column);
	return [...document.styleSheets].some((sheet) =>
		[...sheet.cssRules].some(
			(rule) =>
				rule instanceof CSSStyleRule &&
				rule.style.getPropertyValue("color") === "var(--brand)" &&
				element.matches(rule.selectorText),
		),
	);
}

// The range repaints on a timer after it changes.
const settle = () =>
	act(() => new Promise((resolve) => setTimeout(resolve, 50)));

const inRange = (row: string, column: string) =>
	cell(row, column).classList.contains("data-grid-range");

async function shiftClick(
	user: ReturnType<typeof userEvent.setup>,
	target: HTMLElement,
) {
	await user.keyboard("{Shift>}");
	await user.click(target);
	await user.keyboard("{/Shift}");
}

// What Edit > Copy from the Electron menu does: a copy event, with no keydown.
function copyFromGrid(
	target: Element = document.activeElement ?? document.body,
) {
	const data: Record<string, string> = {};
	const clipboardData = {
		setData: (type: string, text: string) => {
			data[type] = text;
		},
	};
	const unprevented = fireEvent.copy(target, { clipboardData });
	return { text: data["text/plain"], prevented: !unprevented };
}

test("Delete clears a range into the draft, and one Undo takes the whole clear back", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{ArrowRight}{/Shift}");

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom: null }, { p_nom: 1600 }),
			update(
				"Z2 wind",
				{ carrier: null, p_nom: null },
				{
					carrier: "wind",
					p_nom: 900,
				},
			),
			update("Z3 solar", { p_nom: null }, { p_nom: 300 }),
		],
	});
	await waitFor(() => expect(cell("Z2 wind", "p_nom")).toHaveTextContent("0"));

	// Act
	await user.keyboard("{Control>}z{/Control}");

	// Assert
	expect(await stored()).toBeUndefined();
	await waitFor(() =>
		expect(cell("Z2 wind", "p_nom")).toHaveTextContent("900"),
	);
	expect(cell("Z2 wind", "carrier")).toHaveTextContent("wind");
});

test("Fill down writes the range's top row into the rows below it", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z2 wind", { p_nom: 1600 }, { p_nom: 900 }),
			update("Z3 solar", { p_nom: 1600 }, { p_nom: 300 }),
		],
	});
	await waitFor(() =>
		expect(cell("Z3 solar", "p_nom")).toHaveTextContent("1,600"),
	);
	expect(await screen.findByText("Filled 2 cells")).toBeVisible();
});

test("a range write skips a series cell, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_max_pu"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await screen.findByText("1 cell not written")).toBeVisible();
	expect(screen.getByText("p_max_pu is a series")).toBeVisible();
	expect(await stored()).toBeUndefined();
	expect(cell("Z2 wind", "p_max_pu")).toHaveTextContent("24 steps");
});

test("Delete removes a series in the range as it clears the rest, and two Undos take back the clear, then the removal", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");

	// Act
	await user.keyboard("{Delete}");

	// Assert
	await waitFor(() =>
		expect(cell("Z2 wind", "p_max_pu")).not.toHaveTextContent("24 steps"),
	);
	expect(await screen.findByText("Removed 1 series")).toBeVisible();
	expect(screen.queryByText("p_max_pu is a series")).toBeNull();
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom: null }, { p_nom: 1600 }),
			update("Z2 wind", { p_nom: null }, { p_nom: 900 }),
		],
	});

	// Act
	await user.keyboard("{Control>}z{/Control}");

	// Assert
	await waitFor(() =>
		expect(cell("Z2 wind", "p_nom")).toHaveTextContent("900"),
	);
	expect(cell("Z2 wind", "p_max_pu")).not.toHaveTextContent("24 steps");

	// Act
	await user.keyboard("{Control>}z{/Control}");

	// Assert
	await waitFor(() =>
		expect(cell("Z2 wind", "p_max_pu")).toHaveTextContent("24 steps"),
	);
});

test("Delete removes the series of a component the draft renames, under its saved name", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [update("Z2 wind", { name: "Z2 onshore" }, { name: "Z2 wind" })],
		series: {},
	});
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "p_max_pu"));

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(await screen.findByText("Removed 1 series")).toBeVisible();
	await waitFor(() =>
		expect(cell("Z2 wind", "p_max_pu")).not.toHaveTextContent("24 steps"),
	);
	expect(
		((await stored()) as { seriesRemoved?: object } | undefined)?.seriesRemoved,
	).toEqual({ generators: { p_max_pu: { "Z2 wind": true } } });
});

test("Delete leaves a required cell as it was", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(await screen.findByText("1 cell not written")).toBeVisible();
	expect(screen.getByText("bus is required")).toBeVisible();
	expect(await stored()).toBeUndefined();
	expect(cell("Z1 gas", "bus")).toHaveTextContent("Z1");
});

test("Copy puts the range on the clipboard as tab-separated text", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");

	// Act
	const copy = copyFromGrid();

	// Assert
	expect(copy.text).toBe("\t1600\nwind\t900");
	expect(copy.prevented).toBe(true);
	expect(await screen.findByText("Copied 4 cells")).toBeVisible();
});

test("Copy with headers puts the column names above the cells", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "carrier"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");

	// Act
	await user.keyboard("{Control>}{Shift>}c{/Shift}{/Control}");

	// Assert
	await waitFor(async () =>
		expect(await navigator.clipboard.readText()).toBe(
			"carrier\tp_nom\nwind\t900",
		),
	);
});

test("Escape ends the range, and Delete then clears only the focused cell, its moving corner", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await user.keyboard("{Escape}");

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z2 wind", { p_nom: null }, { p_nom: 900 })],
	});
});

test("an earlier version clears nothing", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		versionRows: { generators: GENERATORS },
	});
	const user = userEvent.setup();
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Delete}");
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await stored()).toBeUndefined();
	expect(cell("Z2 wind", "p_nom")).toHaveTextContent("900");
});

test("Shift+click after an arrow key extends the range from the focused cell", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));
	await user.keyboard("{ArrowDown}");
	await shiftClick(user, cell("Z3 solar", "p_nom"));

	// Act
	const copy = copyFromGrid();

	// Assert
	expect(copy.text).toBe("Z2\twind\t900\nZ3\t\t300");
});

test("the menu's Copy with headers puts the column names above the cells", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "carrier"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
	const menu = await rightClick("Z2 wind", "p_nom");

	// Act
	await user.click(menu.getByRole("menuitem", { name: /^Copy with headers/ }));

	// Assert
	await waitFor(async () =>
		expect(await navigator.clipboard.readText()).toBe(
			"carrier\tp_nom\nwind\t900",
		),
	);
});

test("Copy guards text a spreadsheet would run as a formula, as CSV export does", async () => {
	// Arrange
	const user = userEvent.setup();
	withRows([
		{ ...Z1_GAS, carrier: "=HYPERLINK(1)" },
		{ ...Z2_WIND, carrier: "-1+2", p_nom: -5 },
	]);
	await open();
	await user.click(cell("Z1 gas", "carrier"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");

	// Act
	const copy = copyFromGrid();

	// Assert
	expect(copy.text).toBe("'=HYPERLINK(1)\t1600\n'-1+2\t-5");
});

test("dragging across cells selects the rectangle between them", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.pointer([
		{ keys: "[MouseLeft>]", target: cell("Z1 gas", "carrier") },
		{ target: cell("Z2 wind", "carrier") },
		{ target: cell("Z2 wind", "p_nom") },
		{ keys: "[/MouseLeft]" },
	]);

	// Act
	const copy = copyFromGrid();

	// Assert
	expect(copy.text).toBe("\t1600\nwind\t900");
});

test("Ctrl+A then Ctrl+C copies the whole table", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "p_nom"));

	// Act
	await user.keyboard("{Control>}a{/Control}");
	const copy = copyFromGrid();

	// Assert
	expect(copy.text).toBe(
		[
			"Z1 gas\tZ1\t\t1600\t",
			"Z2 wind\tZ2\twind\t900\tseries · 24",
			"Z3 solar\tZ3\t\t300\t",
		].join("\n"),
	);
});

test("Select All copies every row of a long table", async () => {
	// Arrange
	const many = Array.from({ length: 60 }, (_, index) => ({
		component_type: "Generator",
		name: `G${index}`,
		bus: "Z1",
		p_nom: index,
	})) as ComponentBody[];
	withRows(many);
	const user = userEvent.setup();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("G0", "name"));
	await user.click(cell("G0", "p_nom"));

	// Act
	await user.keyboard("{Control>}a{/Control}");
	const copy = copyFromGrid();

	// Assert
	expect(copy.text).toBe(
		many.map(({ name, p_nom }) => `${name}\tZ1\t\t${p_nom}\t`).join("\n"),
	);
});

test("Backspace clears the range into the draft", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Backspace}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom: null }, { p_nom: 1600 }),
			update("Z2 wind", { p_nom: null }, { p_nom: 900 }),
		],
	});
});

test("a fill that leaves the draft empty says so, with no Undo", async () => {
	// Arrange
	withRows([Z1_GAS, Z2_WIND, { ...Z3_SOLAR, p_nom: 900 }]);
	const user = userEvent.setup();
	await open();
	await editCell(user, "Z3 solar", "p_nom", "P nom", "500");
	await user.click(cell("Z2 wind", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await stored()).toBeUndefined();
	expect(await screen.findByText("Filled 1 cell")).toBeInTheDocument();
	expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull();
});

test("the fill's toast stays closed once a later edit has come and gone", async () => {
	// Arrange
	withRows([Z1_GAS, Z2_WIND, { ...Z3_SOLAR, p_nom: 600 }]);
	const user = userEvent.setup();
	await open();
	await editCell(user, "Z3 solar", "p_nom", "P nom", "500");
	await user.click(cell("Z2 wind", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await user.keyboard("{Control>}d{/Control}");
	await screen.findByRole("button", { name: "Undo" });

	// Act
	await editCell(user, "Z1 gas", "carrier", "Carrier", "coal");
	await user.click(
		within(cell("Z1 gas", "carrier")).getByRole("button", {
			name: "Revert Carrier of Z1 gas",
		}),
	);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z3 solar", { p_nom: 900 }, { p_nom: 600 })],
	});
	await waitFor(() =>
		expect(
			screen.queryByRole("button", { name: "Undo" }),
		).not.toBeInTheDocument(),
	);
	expect(cell("Z3 solar", "p_nom")).toHaveTextContent("900");
});

test("a fill that changes no cell says nothing, and Undo still reaches the edit before it", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await editCell(user, "Z2 wind", "p_nom", "P nom", "1600");
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Control>}d{/Control}");
	await user.keyboard("{Control>}z{/Control}");

	// Assert
	expect(await stored()).toBeUndefined();
	expect(screen.queryByText(/^Filled/)).not.toBeInTheDocument();
	await waitFor(() =>
		expect(cell("Z2 wind", "p_nom")).toHaveTextContent("900"),
	);
});

test("Fill down writes a required reference", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z2 wind", { bus: "Z1" }, { bus: "Z2" })],
	});
});

test("Fill down from a deleted row writes nothing, and says so", async () => {
	// Arrange
	deleted("Z2 wind");
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await screen.findByText("1 cell not written")).toBeVisible();
	expect(screen.getByText("Deleted")).toBeVisible();
	expect(await stored()).toMatchObject({
		entries: [{ op: "delete", name: "Z2 wind" }],
	});
	expect(cell("Z3 solar", "p_nom")).toHaveTextContent("300");
});

test("Fill down from a series cell writes nothing, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "p_max_pu"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await screen.findByText("1 cell not written")).toBeVisible();
	expect(screen.getByText("p_max_pu is a series")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("Fill down from a curve writes nothing, and says so", async () => {
	// Arrange
	withRows([Z1_GAS, { ...Z2_WIND, p_nom: CURVE }, Z3_SOLAR]);
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await screen.findByText("1 cell not written")).toBeVisible();
	expect(screen.getByText("p_nom is a curve")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a clear skips a curve, and says so", async () => {
	// Arrange
	withRows([Z1_GAS, { ...Z2_WIND, p_nom: CURVE }, Z3_SOLAR]);
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(await screen.findByText("1 cell not written")).toBeVisible();
	expect(screen.getByText("p_nom is a curve")).toBeVisible();
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom: null }, { p_nom: 1600 }),
			update("Z3 solar", { p_nom: null }, { p_nom: 300 }),
		],
	});
});

test("a clear across a deleted row lists it once", async () => {
	// Arrange
	deleted("Z2 wind");
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{ArrowRight}{/Shift}");

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(await screen.findByText("2 cells not written")).toBeVisible();
	expect(screen.getAllByText("Deleted")).toHaveLength(1);
});

test("a sort ends the range", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await waitFor(() => expect(inRange("Z2 wind", "p_nom")).toBe(true));

	// Act
	await user.click(within(header("carrier")).getByText("carrier"));

	// Assert
	await waitFor(() => expect(inRange("Z2 wind", "p_nom")).toBe(false));
	expect(inRange("Z1 gas", "p_nom")).toBe(false);
});

test("a filter ends the range", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await waitFor(() => expect(inRange("Z2 wind", "p_nom")).toBe(true));

	// Act
	await user.type(screen.getByRole("searchbox", { name: "Filter rows" }), "Z");

	// Assert
	await waitFor(() => expect(inRange("Z2 wind", "p_nom")).toBe(false));
	expect(inRange("Z1 gas", "p_nom")).toBe(false);
});

test("the range's column headers are lit, unless it spans every column", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));

	// Act
	await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");

	// Assert
	await waitFor(() => expect(lit("carrier")).toBe(true));
	expect(lit("p_nom")).toBe(true);
	expect(lit("bus")).toBe(false);

	// Act
	await user.keyboard("{Control>}a{/Control}");

	// Assert
	await waitFor(() => expect(lit("carrier")).toBe(false));
	expect(lit("p_nom")).toBe(false);
});

test("Shift+Arrow moves focus to the range's moving corner, which carries the ring", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));

	// Act
	await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");

	// Assert
	await waitFor(() =>
		expect(cell("Z2 wind", "p_nom")).toHaveClass("data-grid-range-end"),
	);
	expect(cell("Z2 wind", "p_nom")).toHaveFocus();
	expect(cell("Z1 gas", "carrier")).not.toHaveClass("data-grid-range-end");
});

test("opening an earlier version closes the fill's toast, and leaves the draft as it was", async () => {
	// Arrange
	const user = userEvent.setup();
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await user.keyboard("{Control>}d{/Control}");
	await screen.findByRole("button", { name: "Undo" });

	// Act
	await act(async () =>
		router.navigate({ href: `${NETWORK}/versions/v3/components/generators` }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("button", { name: "Undo" }),
		).not.toBeInTheDocument(),
	);
	expect(await stored()).toMatchObject({
		entries: [update("Z2 wind", { p_nom: 1600 }, { p_nom: 900 })],
	});
});

test("after a drag, focus is on the range's moving corner, so Escape then Delete clears only it", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.pointer([
		{ keys: "[MouseLeft>]", target: cell("Z1 gas", "carrier") },
		{ target: cell("Z2 wind", "carrier") },
		{ target: cell("Z2 wind", "p_nom") },
		{ keys: "[/MouseLeft]" },
	]);
	await user.keyboard("{Escape}");

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z2 wind", { p_nom: null }, { p_nom: 900 })],
	});
});

test("Fill down copies the saved value exactly, trailing space and all", async () => {
	// Arrange
	withRows([{ ...Z1_GAS, carrier: "offshore " }, Z2_WIND, Z3_SOLAR]);
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z2 wind", { carrier: "offshore " }, { carrier: "wind" })],
	});
});

test("one selected cell carries the range's wash, edges and ring, and lights its header", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();

	// Act
	await user.click(cell("Z2 wind", "carrier"));

	// Assert
	await waitFor(() => expect(inRange("Z2 wind", "carrier")).toBe(true));
	expect(cell("Z2 wind", "carrier")).toHaveClass(
		"data-grid-range-top",
		"data-grid-range-bottom",
		"data-grid-range-left",
		"data-grid-range-right",
		"data-grid-range-end",
	);
	await waitFor(() => expect(lit("carrier")).toBe(true));
	expect(lit("p_nom")).toBe(false);
});

const tinted = (row: string) =>
	cell(row, "name").classList.contains("data-grid-range-row");

test("a range tints the name cell of each row it spans, and no other", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "carrier"));

	// Act
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Assert
	await waitFor(() => expect(inRange("Z3 solar", "carrier")).toBe(true));
	expect(tinted("Z2 wind")).toBe(true);
	expect(tinted("Z3 solar")).toBe(true);
	expect(tinted("Z1 gas")).toBe(false);
});

test("a click then Delete clears the one cell to its default", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "p_nom"));
	await waitFor(() => expect(inRange("Z2 wind", "p_nom")).toBe(true));

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z2 wind", { p_nom: null }, { p_nom: 900 })],
	});
});

test("a click then Delete on a drafted cell clears it to its default, not back to the saved value", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await editCell(user, "Z2 wind", "p_nom", "P nom", "700");
	await user.click(cell("Z2 wind", "p_nom"));
	await waitFor(() => expect(inRange("Z2 wind", "p_nom")).toBe(true));

	// Act
	await user.keyboard("{Delete}");

	// Assert
	await waitFor(async () =>
		expect(await stored()).toMatchObject({
			entries: [update("Z2 wind", { p_nom: null }, { p_nom: 900 })],
		}),
	);
});

test("a range across every column but the name lights no header", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();

	// Act
	await user.pointer([
		{ keys: "[MouseLeft>]", target: cell("Z1 gas", "bus") },
		{ target: cell("Z2 wind", "p_nom") },
		{ target: cell("Z2 wind", "p_max_pu") },
		{ keys: "[/MouseLeft]" },
	]);

	// Assert
	await waitFor(() => expect(inRange("Z2 wind", "p_max_pu")).toBe(true));
	expect(inRange("Z1 gas", "name")).toBe(false);
	await act(async () => {});
	expect(lit("bus")).toBe(false);
	expect(lit("p_max_pu")).toBe(false);
});

test("a clear over a row the draft already changes keeps one entry per row", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await editCell(user, "Z2 wind", "carrier", "Carrier", "solar");
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update(
				"Z2 wind",
				{ carrier: "solar", p_nom: null },
				{ carrier: "wind", p_nom: 900 },
			),
			update("Z1 gas", { p_nom: null }, { p_nom: 1600 }),
		],
	});
});

test("Shift+click on a true/false cell extends the range and leaves it as it was", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("committable", {
					group: "operation",
					value_type: "bool",
					default: false,
					rank: 4,
				}),
			],
		},
		rows: { generators: GENERATORS },
	});
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));

	// Act
	await shiftClick(
		user,
		within(cell("Z2 wind", "committable")).getByRole("checkbox"),
	);

	// Assert
	await waitFor(() => expect(inRange("Z2 wind", "committable")).toBe(true));
	expect(inRange("Z1 gas", "p_nom")).toBe(true);
	expect(queryBoolEditor()).toBeNull();
	expect(await stored()).toBeUndefined();
});

test("Shift+click on a cell's Revert extends the range and keeps the edit", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await editCell(user, "Z2 wind", "carrier", "Carrier", "solar");
	await user.click(cell("Z1 gas", "p_nom"));

	// Act
	await shiftClick(
		user,
		within(cell("Z2 wind", "carrier")).getByRole("button", {
			name: "Revert Carrier of Z2 wind",
		}),
	);

	// Assert
	await waitFor(() => expect(inRange("Z2 wind", "carrier")).toBe(true));
	expect(inRange("Z1 gas", "p_nom")).toBe(true);
	expect(await stored()).toMatchObject({
		entries: [update("Z2 wind", { carrier: "solar" }, { carrier: "wind" })],
	});
});

test("Undo clicked while the fill's toast closes on an earlier version changes nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await user.keyboard("{Control>}d{/Control}");
	const undo = await screen.findByRole("button", { name: "Undo" });
	// jsdom runs no animation, so a closing toast would leave at once; this holds it
	// in its exit transition, as a browser does.
	const closing = screen.getByRole("dialog", { name: "Filled 1 cell" });
	Object.defineProperty(closing, "getAnimations", {
		value: () => [{ finished: new Promise(() => {}) }],
	});
	await act(async () =>
		router.navigate({ href: `${NETWORK}/versions/v3/components/generators` }),
	);
	expect(closing).toBeInTheDocument();
	expect(closing).toHaveAttribute("data-ending-style");

	// Act
	fireEvent.click(undo);

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z2 wind", { p_nom: 1600 }, { p_nom: 900 })],
	});
});

test("a later edit closes the fill's toast", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await user.keyboard("{Control>}d{/Control}");
	await screen.findByRole("button", { name: "Undo" });

	// Act
	await editCell(user, "Z1 gas", "carrier", "Carrier", "coal");

	// Assert
	await waitFor(() =>
		expect(screen.queryByText("Filled 1 cell")).not.toBeInTheDocument(),
	);
	expect(
		screen.queryByRole("button", { name: "Undo" }),
	).not.toBeInTheDocument();
	expect(await stored()).toMatchObject({
		entries: [
			update("Z2 wind", { p_nom: 1600 }, { p_nom: 900 }),
			update("Z1 gas", { carrier: "coal" }, { carrier: null }),
		],
	});
});

test("a fill that writes some cells and skips others says both in one warning, with its Undo", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	const shown = await screen.findByRole("dialog", { name: "Filled 1 cell" });
	expect(screen.getAllByRole("dialog")).toEqual([shown]);
	expect(shown).toHaveAttribute("data-type", "warning");
	expect(within(shown).getByText("1 cell not written")).toBeVisible();
	expect(within(shown).getByText("p_max_pu is a series")).toBeVisible();
	expect(within(shown).getByRole("button", { name: "Undo" })).toBeVisible();
	expect(await stored()).toMatchObject({
		entries: [update("Z2 wind", { p_nom: 1600 }, { p_nom: 900 })],
	});
});

test("the list of cells not written sits in no paragraph", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));

	// Act
	await user.keyboard("{Delete}");

	// Assert
	const list = await screen.findByRole("list", { name: "Not written" });
	expect(list.closest("p")).toBeNull();
});

test("hiding the anchor's column ends the range, so Shift+click starts afresh", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));
	await user.click(screen.getByRole("button", { name: /^Columns/ }));
	const columns = within(
		await screen.findByRole("dialog", { name: "Columns" }),
	);
	await user.click(columns.getByRole("checkbox", { name: "Show Carrier" }));
	await user.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("Z1 gas", "carrier")),
		).not.toBeInTheDocument(),
	);

	// Act
	await shiftClick(user, cell("Z2 wind", "p_nom"));

	// Assert
	await waitFor(() => expect(inRange("Z2 wind", "p_nom")).toBe(true));
	expect(inRange("Z1 gas", "p_nom")).toBe(false);
	expect(inRange("Z1 gas", "bus")).toBe(false);
});

async function rightClick(row: string, column: string) {
	const user = userEvent.setup();
	await user.pointer({ keys: "[MouseRight]", target: cell(row, column) });
	return within(await screen.findByRole("menu"));
}

test("a paste writes down from the focused cell, and one past the last row adds no rows", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "p_nom"));

	// Act
	await user.paste("1\n2\n3");

	// Assert
	const draft = await stored();
	expect(draft).toMatchObject({
		entries: [
			update("Z2 wind", { p_nom: 1 }, { p_nom: 900 }),
			update("Z3 solar", { p_nom: 2 }, { p_nom: 300 }),
		],
	});
	expect(draft?.entries).toHaveLength(2);
	expect(await screen.findByText("Pasted into 2 cells")).toBeVisible();
	expect(
		screen.getByText("1 pasted cell past the grid's edge left out."),
	).toBeVisible();
	expect(screen.getAllByRole("row")).toHaveLength(2 + GENERATORS.length);
});

test("a paste selects the cells it pasted", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));

	// Act
	await user.paste("a\t1\nb\t2");

	// Assert
	await waitFor(() => expect(inRange("Z2 wind", "p_nom")).toBe(true));
	expect(inRange("Z1 gas", "carrier")).toBe(true);
	expect(inRange("Z2 wind", "carrier")).toBe(true);
	expect(inRange("Z1 gas", "p_nom")).toBe(true);
	expect(inRange("Z3 solar", "carrier")).toBe(false);
	expect(inRange("Z1 gas", "bus")).toBe(false);
});

test("a paste selects only the cells it wrote, not one it refused", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));

	// Act
	await user.paste("12\nbad");

	// Assert
	await waitFor(() => expect(inRange("Z1 gas", "p_nom")).toBe(true));
	expect(inRange("Z2 wind", "p_nom")).toBe(false);
	expect(await screen.findByText(/^p_nom: Enter /)).toBeVisible();
});

test("a ragged paste ends the range, as its rectangle holds a cell it never wrote", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));

	// Act
	await user.paste("11\t12\n13");

	// Assert
	await waitFor(() => expect(cell("Z1 gas", "p_nom")).toHaveTextContent("12"));
	await settle();
	expect(inRange("Z1 gas", "carrier")).toBe(false);
	expect(inRange("Z2 wind", "carrier")).toBe(false);
	expect(inRange("Z1 gas", "p_nom")).toBe(false);
});

test("a paste scrolls its moving corner into view", async () => {
	// Arrange
	const many = Array.from({ length: 60 }, (_, index) => ({
		component_type: "Generator",
		name: `G${index}`,
		bus: "Z1",
		p_nom: index,
	})) as ComponentBody[];
	withRows(many);
	const user = userEvent.setup();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("G0", "name"));
	await user.click(cell("G0", "p_nom"));
	const scrolled = vi.spyOn(Element.prototype, "scrollTop", "set");

	// Act
	await user.paste(many.map((_, index) => String(index + 100)).join("\n"));

	// Assert
	await waitFor(() => expect(inRange("G59", "p_nom")).toBe(true));
	expect(scrolled).toHaveBeenCalled();
});

test("a paste onto a name cell lists it, with why", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "name"));

	// Act
	await user.paste("x");

	// Assert
	const shown = await screen.findByRole("dialog", {
		name: "1 cell not written",
	});
	expect(within(shown).getByText("name can't be written")).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a paste onto a result cell lists it, with why", async () => {
	// Arrange
	withOutputTicks();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "committed"));

	// Act
	await user.paste("1");

	// Assert
	const shown = await screen.findByRole("dialog", {
		name: "1 cell not written",
	});
	expect(within(shown).getByText("committed is read-only")).toBeVisible();
});

test("a paste that leaves out many cells lists each with its reason, and counts them all", async () => {
	// Arrange
	const many = Array.from({ length: 12 }, (_, index) => ({
		component_type: "Generator",
		name: `G${index}`,
		bus: "Z1",
		p_nom: index,
	})) as ComponentBody[];
	withRows(many);
	const user = userEvent.setup();
	await openAt("G0");
	await user.click(cell("G0", "p_nom"));

	// Act
	await user.paste(many.map(() => "bad").join("\n"));

	// Assert
	const shown = await screen.findByRole("dialog", {
		name: "12 cells not written",
	});
	expect(within(shown).queryByText(/more$/)).not.toBeInTheDocument();
	expect(within(shown).getAllByRole("listitem")).toHaveLength(12);
	expect(within(shown).getByText("G11")).toBeVisible();
});

test("a paste of an empty clipboard says nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	vi.spyOn(navigator.clipboard, "readText").mockResolvedValue("");
	const menu = await rightClick("Z1 gas", "p_nom");

	// Act
	await user.click(menu.getByRole("menuitem", { name: /^Paste/ }));

	// Assert
	await act(async () => {});
	expect(await stored()).toBeUndefined();
	expect(document.querySelector('[data-slot="toast"]')).toBeNull();
});

test("one value pasted on a range fills it, and one Undo takes the paste back", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
	await user.paste("5");
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom: 5 }, { p_nom: 1600 }),
			update("Z2 wind", { p_nom: 5 }, { p_nom: 900 }),
			update("Z3 solar", { p_nom: 5 }, { p_nom: 300 }),
		],
	});

	// Act
	await user.keyboard("{Control>}z{/Control}");

	// Assert
	expect(await stored()).toBeUndefined();
});

test("the range's menu offers its actions in order", async () => {
	// Arrange
	withTicks();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");
	await user.paste("5");

	// Act
	const menu = await rightClick("Z2 wind", "p_nom");

	// Assert
	expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(
		[
			"CopyCtrl+C",
			"Copy with headersCtrl+Shift+C",
			"PasteCtrl+V",
			"ClearDelete",
			"Fill downCtrl+D",
			"Set selected cells…",
			"Tick",
			"Revert 2 cells",
			"Delete 2 generators",
		],
	);
});

test("the menu's items sit in a scroll area, so a short window scrolls them", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));

	// Act
	const menu = await rightClick("Z1 gas", "p_nom");

	// Assert
	const viewport = menu
		.getByRole("menuitem", { name: /^Copy(?! with)/ })
		.closest('[data-slot="scroll-area-viewport"]');
	expect(viewport).not.toBeNull();
	expect(
		viewport?.closest('[data-slot="context-menu-content"]'),
	).not.toBeNull();
});

test("Revert takes the range's changes out of the draft", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await user.paste("5");
	await stored();
	const menu = await rightClick("Z1 gas", "p_nom");

	// Act
	await user.click(menu.getByRole("menuitem", { name: "Revert 2 cells" }));

	// Assert
	expect(await stored()).toBeUndefined();
	await waitFor(() =>
		expect(cell("Z2 wind", "p_nom")).toHaveTextContent("900"),
	);
});

test("a range Revert whose write fails keeps the save refusals, so Undo brings the marks back", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await editCell(user, "Z3 solar", "p_nom", "P nom", "7");
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await user.paste("5");
	await stored();
	act(() =>
		useSaveVersion.getState().refuse(KEY, [
			{
				entry: { type: "generators", name: "Z1 gas" },
				field: "p_nom",
				message: "p_nom must be at least 10.",
				part: "components",
			},
		]),
	);
	const marked = () =>
		within(cell("Z1 gas", "p_nom")).queryByTitle("p_nom must be at least 10.");
	expect(marked()).toBeInTheDocument();
	const stopAborts = abortIndexedDbCommits();
	const menu = await rightClick("Z1 gas", "p_nom");
	await user.click(menu.getByRole("menuitem", { name: "Revert 2 cells" }));
	await waitFor(() => expect(marked()).toBeNull());
	stopAborts();

	// Act
	await user.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	await waitFor(() => expect(marked()).toBeInTheDocument());
});

test("a range Delete whose write fails keeps the save refusals marked", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await user.paste("5");
	await stored();
	act(() =>
		useSaveVersion.getState().refuse(KEY, [
			{
				entry: { type: "generators", name: "Z1 gas" },
				field: "p_nom",
				message: "p_nom must be at least 10.",
				part: "components",
			},
		]),
	);
	const marked = () =>
		within(cell("Z1 gas", "p_nom")).queryByTitle("p_nom must be at least 10.");
	expect(marked()).toBeInTheDocument();
	const stopAborts = abortIndexedDbCommits();

	// Act
	await user.keyboard("{Delete}");

	// Assert
	await settle();
	expect(marked()).toBeInTheDocument();
	stopAborts();
	await user.paste("6");
	await waitFor(() => expect(marked()).toBeNull());
});

test("the menu's Paste reads the clipboard", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await navigator.clipboard.writeText("8");
	const menu = await rightClick("Z1 gas", "p_nom");

	// Act
	await user.click(menu.getByRole("menuitem", { name: /^Paste/ }));

	// Assert
	expect(await screen.findByText("Pasted into 1 cell")).toBeVisible();
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 8 }, { p_nom: 1600 })],
	});
});

test("the menu's Paste says so when the browser will not read the clipboard", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	vi.spyOn(navigator.clipboard, "readText").mockRejectedValue(
		new DOMException("Denied", "NotAllowedError"),
	);
	const menu = await rightClick("Z1 gas", "p_nom");

	// Act
	await user.click(menu.getByRole("menuitem", { name: /^Paste/ }));

	// Assert
	expect(
		await screen.findByText(
			"Couldn't read the clipboard. Use Ctrl/⌘V to paste.",
		),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("Set selected cells… writes one value into every cell of the range", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
	const menu = await rightClick("Z2 wind", "p_nom");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);

	// Act
	await user.type(dialog.getByRole("textbox", { name: "P nom" }), "12");
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom: 12 }, { p_nom: 1600 }),
			update("Z2 wind", { p_nom: 12 }, { p_nom: 900 }),
			update("Z3 solar", { p_nom: 12 }, { p_nom: 300 }),
		],
	});
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Set selected cells" }),
		).toBeNull(),
	);
});

test("Space on a true/false range ticks every cell, and Untick clears them", async () => {
	// Arrange
	withTicks();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom_extendable"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{ArrowLeft}{/Shift}");

	// Act
	await user.keyboard(" ");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom_extendable: true }, { p_nom_extendable: null }),
			update(
				"Z3 solar",
				{ p_nom_extendable: true },
				{ p_nom_extendable: null },
			),
		],
	});

	// Act
	const menu = await rightClick("Z2 wind", "p_nom_extendable");
	await user.click(menu.getByRole("menuitem", { name: /^Untick/ }));

	// Assert
	const draft = await stored();
	expect(draft?.entries).toContainEqual(
		update("Z2 wind", { p_nom_extendable: false }, { p_nom_extendable: true }),
	);
	expect(draft?.entries).toHaveLength(3);
	expect(cell("Z1 gas", "p_nom")).toHaveTextContent("1,600");
});

test("Tick waits for a true/false column in the range, and Untick is not offered", async () => {
	// Arrange
	await open();

	// Act
	const menu = await rightClick("Z1 gas", "p_nom");

	// Assert
	expect(menu.getByRole("menuitem", { name: /^Tick/ })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
	expect(menu.getByRole("menuitem", { name: /^Tick/ })).toHaveTextContent(
		/^Tick$/,
	);
	expect(menu.queryByRole("menuitem", { name: "Untick" })).toBeNull();
	expect(menu.queryByRole("menuitem", { name: /^Revert/ })).toBeNull();
});

test("an earlier version's menu only copies", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		versionRows: { generators: GENERATORS },
	});
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));

	// Act
	const menu = await rightClick("Z1 gas", "p_nom");

	// Assert
	expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(
		["CopyCtrl+C", "Copy with headersCtrl+Shift+C"],
	);
});

test("a paste that changes no cell says nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));

	// Act
	await user.paste("1600");

	// Assert
	expect(await stored()).toBeUndefined();
	expect(screen.queryByText(/^Pasted/)).not.toBeInTheDocument();
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("a paste that writes some cells and skips others says both in one warning, with its Undo", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "p_nom"));

	// Act
	await user.paste("5\t6");

	// Assert
	const shown = await screen.findByRole("dialog", {
		name: "Pasted into 1 cell",
	});
	expect(screen.getAllByRole("dialog")).toEqual([shown]);
	expect(shown).toHaveAttribute("data-type", "warning");
	expect(within(shown).getByText("1 cell not written")).toBeVisible();
	expect(within(shown).getByText("p_max_pu is a series")).toBeVisible();

	// Act
	await user.click(within(shown).getByRole("button", { name: "Undo" }));

	// Assert
	expect(await stored()).toBeUndefined();
});

test("a later edit closes the paste's toast", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.paste("5");
	await screen.findByRole("button", { name: "Undo" });

	// Act
	await editCell(user, "Z1 gas", "carrier", "Carrier", "coal");

	// Assert
	await waitFor(() =>
		expect(screen.queryByText("Pasted into 1 cell")).not.toBeInTheDocument(),
	);
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 5, carrier: "coal" }, { p_nom: 1600 })],
	});
});

test("Revert on a range takes its edits out of the draft after the network saved another value, and one Undo puts them back", async () => {
	// Arrange
	withRows([{ ...Z1_GAS, p_nom: 1700 }, Z2_WIND, Z3_SOLAR]);
	const edits = update(
		"Z1 gas",
		{ p_nom: 5, carrier: "coal" },
		{ p_nom: 1600, carrier: null },
	);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v6",
		entries: [edits],
		series: {},
	});
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	const menu = await rightClick("Z1 gas", "p_nom");

	// Act
	await user.click(menu.getByRole("menuitem", { name: "Revert 1 cell" }));

	// Assert
	expect((await stored())?.entries).toEqual([
		update("Z1 gas", { carrier: "coal" }, { carrier: null }),
	]);

	// Act
	await user.keyboard("{Control>}z{/Control}");

	// Assert
	expect((await stored())?.entries).toEqual([edits]);
});

test("a menu Paste whose read ends after the page moved to an earlier version writes nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	let read: (text: string) => void = () => {};
	vi.spyOn(navigator.clipboard, "readText").mockImplementation(
		() =>
			new Promise((resolve) => {
				read = resolve;
			}),
	);
	const menu = await rightClick("Z1 gas", "p_nom");
	await user.click(menu.getByRole("menuitem", { name: /^Paste/ }));
	await waitFor(() => expect(navigator.clipboard.readText).toHaveBeenCalled());
	await act(async () =>
		router.navigate({ href: `${NETWORK}/versions/v3/components/generators` }),
	);

	// Act
	await act(async () => read("8"));

	// Assert
	expect(await stored()).toBeUndefined();
	expect(screen.queryByText(/^Pasted/)).not.toBeInTheDocument();
});

test("a mixed Set writes the cells it can and leaves a warning out", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "p_nom"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
	const menu = await rightClick("Z2 wind", "p_nom");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);
	await user.type(dialog.getByRole("textbox", { name: "Value" }), "7");

	// Act
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z2 wind", { p_nom: 7 }, { p_nom: 900 })],
	});
	expect(document.querySelector('[data-slot="toast"]')).toBeNull();
});

test("Ctrl+Enter on unchanged text with a range still retries the cell's failed write", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	const stopAborts = abortIndexedDbCommits();
	await editCell(user, "Z1 gas", "p_nom", "P nom", "2000");
	await editCell(user, "Z2 wind", "p_nom", "P nom", "2000");
	expect(await stored()).toBeUndefined();
	stopAborts();
	await user.click(cell("Z2 wind", "p_nom"));
	await user.keyboard("{Shift>}{ArrowUp}{/Shift}");
	await user.keyboard("{Enter}");
	await screen.findByRole("textbox", { name: "P nom of Z1 gas" });

	// Act
	await user.keyboard("{Control>}{Enter}{/Control}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom: 2000 }, { p_nom: 1600 }),
			update("Z2 wind", { p_nom: 2000 }, { p_nom: 900 }),
		],
	});
	await waitFor(() => expect(cell("Z1 gas", "p_nom")).toHaveFocus());
});

test.each([
	["outside the range, makes that cell the range", "Z3 solar", ["Z3 solar"]],
	["inside the range, keeps the range", "Z2 wind", ["Z1 gas", "Z2 wind"]],
])("a long press %s the menu acts on", async (_name, pressed, cleared) => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await waitFor(() => expect(inRange("Z2 wind", "p_nom")).toBe(true));

	// Act
	fireEvent.touchStart(cell(pressed, "p_nom"), {
		touches: [{ clientX: 10, clientY: 10 }],
	});
	const menu = within(await screen.findByRole("menu"));
	await user.click(menu.getByRole("menuitem", { name: /^Clear/ }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: cleared.map((name) =>
			update(
				name,
				{ p_nom: null },
				{ p_nom: { "Z1 gas": 1600, "Z2 wind": 900, "Z3 solar": 300 }[name] },
			),
		),
	});
});

test("a long press away from the cells opens no menu", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));

	// Act
	fireEvent.touchStart(header("p_nom"), {
		touches: [{ clientX: 10, clientY: 10 }],
	});
	await act(async () => new Promise((resolve) => setTimeout(resolve, 800)));

	// Assert
	expect(screen.queryByRole("menu")).toBeNull();
});

test("a paste whose written cells include a row the filter then hides ends the range", async () => {
	// Arrange
	withRows(
		[
			["A", 10],
			["B", 10],
			["C", 30],
		].map(([name, p_nom]) => ({
			component_type: "Generator",
			name,
			bus: "Z1",
			p_nom,
		})) as ComponentBody[],
	);
	const user = userEvent.setup();
	await openAt("A");
	await user.type(screen.getByRole("searchbox", { name: "Filter rows" }), "10");
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("C", "name"))).toBeNull(),
	);
	await user.click(cell("A", "p_nom"));

	// Act
	await user.paste("5\n10");

	// Assert
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("A", "name"))).toBeNull(),
	);
	await settle();
	expect(inRange("B", "p_nom")).toBe(false);
});

test("a paste whose written cells the filter then hides all ends the range", async () => {
	// Arrange
	withRows(
		[
			["A", 10],
			["B", 10],
			["C", 30],
		].map(([name, p_nom]) => ({
			component_type: "Generator",
			name,
			bus: "Z1",
			p_nom,
		})) as ComponentBody[],
	);
	const user = userEvent.setup();
	await openAt("A");
	await user.type(screen.getByRole("searchbox", { name: "Filter rows" }), "10");
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("C", "name"))).toBeNull(),
	);
	await user.click(cell("A", "p_nom"));

	// Act
	await user.paste("5\n6");
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("B", "name"))).toBeNull(),
	);
	await user.clear(screen.getByRole("searchbox", { name: "Filter rows" }));

	// Assert
	await screen.findByTestId(gridTestId.cell("C", "name"));
	await settle();
	for (const row of ["A", "B", "C"]) {
		expect(inRange(row, "p_nom")).toBe(false);
	}
});

test("a paste that skips many cells while it writes one lists eight and counts the rest", async () => {
	// Arrange
	const many = Array.from({ length: 12 }, (_, index) => ({
		component_type: "Generator",
		name: `G${index}`,
		bus: "Z1",
		p_nom: index + 100,
	})) as ComponentBody[];
	withRows(many);
	const user = userEvent.setup();
	await openAt("G0");
	await user.click(cell("G0", "p_nom"));

	// Act
	await user.paste(["1", ...many.slice(1).map(() => "bad")].join("\n"));

	// Assert
	const shown = await screen.findByRole("dialog", {
		name: "Pasted into 1 cell",
	});
	expect(within(shown).getByText("11 cells not written")).toBeVisible();
	expect(within(shown).getAllByRole("listitem")).toHaveLength(9);
	expect(within(shown).getByText("and 3 more")).toBeVisible();
});

test("a menu Paste whose read ends after the page left its scope and came back writes nothing", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS, buses: [field("v_nom", { rank: 1 })] },
		rows: {
			generators: GENERATORS,
			buses: [{ component_type: "Bus", name: "Z1" } as ComponentBody],
		},
		series: { generators: { p_max_pu: { "Z2 wind": 24 } } },
	});
	const user = userEvent.setup();
	const { router } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	const resolve = heldRead();
	const menu = await rightClick("Z1 gas", "p_nom");
	await user.click(menu.getByRole("menuitem", { name: /^Paste/ }));
	await act(async () =>
		router.navigate({ href: `${NETWORK}/components/buses` }),
	);
	await screen.findByTestId(gridTestId.cell("Z1", "name"));
	await act(async () =>
		router.navigate({ href: `${NETWORK}/components/generators` }),
	);
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));

	// Act
	await resolve("8");

	// Assert
	expect(await stored()).toBeUndefined();
	expect(screen.queryByText(/^Pasted/)).not.toBeInTheDocument();
});

test("a Set selected cells dialog left open as the network moves to a new version writes nothing into it", async () => {
	// Arrange
	const user = userEvent.setup();
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	await user.click(cell("Z1 gas", "p_nom"));
	const menu = await rightClick("Z1 gas", "p_nom");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	await screen.findByRole("dialog", { name: "Set selected cells" });
	server.use(
		getGetNetworkMockHandler(
			getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: "v8",
				status: "not_run",
				timesteps: [],
				component_counts: COUNTS,
			}),
		),
		getListComponentsMockHandler({
			version_id: "v8",
			items: GENERATORS,
			total: GENERATORS.length,
			limit: null,
			offset: 0,
		}),
	);

	// Act
	await act(async () => queryClient.invalidateQueries());
	await settle();

	// Assert
	expect(
		screen.queryByRole("dialog", { name: "Set selected cells" }),
	).toBeNull();
});

test("Space on a true/false cell flips it once", async () => {
	// Arrange
	withTicks();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom_extendable"));

	// Act
	await user.keyboard(" ");

	// Assert
	expect((await stored())?.entries).toEqual([
		update("Z1 gas", { p_nom_extendable: true }, { p_nom_extendable: null }),
	]);
});

test("Tick on a range of true/false and other cells ticks the true/false ones and lists the others", async () => {
	// Arrange
	withTicks();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");
	const menu = await rightClick("Z1 gas", "p_nom");

	// Act
	await user.click(menu.getByRole("menuitem", { name: /^Tick/ }));

	// Assert
	expect((await stored())?.entries).toEqual([
		update("Z1 gas", { p_nom_extendable: true }, { p_nom_extendable: null }),
	]);
	const shown = await screen.findByRole("dialog", {
		name: "2 cells not written",
	});
	const listed = within(
		within(shown).getByRole("list", { name: "Not written" }),
	).getAllByRole("listitem");
	expect(listed.map((each) => each.textContent)).toEqual([
		"Z1 gasp_nom is not a checkbox",
		"Z2 windp_nom is not a checkbox",
	]);
});

test("Space on a mixed range takes its direction from the true/false cells alone", async () => {
	// Arrange
	withTicks();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "p_nom"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");

	// Act
	await user.keyboard(" ");

	// Assert
	expect((await stored())?.entries).toEqual([
		update("Z2 wind", { p_nom_extendable: false }, { p_nom_extendable: true }),
	]);
	expect(
		await screen.findByText("p_nom is not a checkbox"),
	).toBeInTheDocument();
});

test("a paste wider than the columns left writes what fits and says how many it left out", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_max_pu"));

	// Act
	await user.paste("0.5\t7");

	// Assert
	expect((await stored())?.entries).toEqual([
		update("Z1 gas", { p_max_pu: 0.5 }, { p_max_pu: null }),
	]);
	const shown = await screen.findByRole("dialog", {
		name: "Pasted into 1 cell",
	});
	expect(shown).toHaveAttribute("data-type", "warning");
	expect(
		within(shown).getByText("1 pasted cell past the grid's edge left out."),
	).toBeVisible();
});

test("a paste past the last row that changes nothing still says how many it left out", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z3 solar", "p_nom"));

	// Act
	await user.paste("300\n1\n2\n3\n4");

	// Assert
	expect(
		await screen.findByRole("dialog", {
			name: "4 pasted cells past the grid's edge left out.",
		}),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a shorter block pasted on a range repeats down it", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");

	// Act
	await user.paste("1\n2");

	// Assert
	expect((await stored())?.entries).toEqual([
		update("Z1 gas", { p_nom: 1 }, { p_nom: 1600 }),
		update("Z2 wind", { p_nom: 2 }, { p_nom: 900 }),
		update("Z3 solar", { p_nom: 1 }, { p_nom: 300 }),
	]);
});

test("a block taller than the range runs on past it, and adds no rows", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.paste("1\n2\n3\n4");

	// Assert
	expect((await stored())?.entries).toEqual([
		update("Z1 gas", { p_nom: 1 }, { p_nom: 1600 }),
		update("Z2 wind", { p_nom: 2 }, { p_nom: 900 }),
		update("Z3 solar", { p_nom: 3 }, { p_nom: 300 }),
	]);
	expect(
		await screen.findByText("1 pasted cell past the grid's edge left out."),
	).toBeVisible();
	expect(screen.getAllByRole("row")).toHaveLength(2 + GENERATORS.length);
});

test("a pasted quoted cell keeps its tab, across CRLF line ends", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));

	// Act
	await user.paste('"gas\tCCGT"\r\ncoal\r\n');

	// Assert
	expect((await stored())?.entries).toEqual([
		update("Z1 gas", { carrier: "gas\tCCGT" }, { carrier: null }),
		update("Z2 wind", { carrier: "coal" }, { carrier: "wind" }),
	]);
});

test("Set selected cells… says nothing once it has written", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	const menu = await rightClick("Z1 gas", "p_nom");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);
	await user.type(dialog.getByRole("textbox", { name: "P nom" }), "12");

	// Act
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { p_nom: 12 }, { p_nom: 1600 })],
	});
	expect(document.querySelector('[data-slot="toast"]')).toBeNull();
});

test("Set selected cells… keeps its count while it closes", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
	const menu = await rightClick("Z2 wind", "p_nom");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Set selected cells",
	});
	// jsdom runs no animation, so a closing dialog would leave at once; this holds it
	// in its exit transition, as a browser does.
	Object.defineProperty(dialog, "getAnimations", {
		value: () => [{ finished: new Promise(() => {}) }],
	});
	await user.type(within(dialog).getByRole("textbox", { name: "P nom" }), "12");

	// Act
	await user.click(within(dialog).getByRole("button", { name: "Set" }));

	// Assert
	await waitFor(() => expect(dialog).toHaveAttribute("data-ending-style"));
	expect(
		within(dialog).getByText("One value for the 3 selected cells."),
	).toBeInTheDocument();
});

test("Set selected cells gives a true/false column a switch", async () => {
	// Arrange
	withTicks();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom_extendable"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
	const menu = await rightClick("Z2 wind", "p_nom_extendable");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);
	expect(dialog.queryByRole("textbox")).toBeNull();

	// Act
	await user.click(dialog.getByRole("switch", { name: "P nom extendable" }));
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom_extendable: true }, { p_nom_extendable: null }),
			update(
				"Z3 solar",
				{ p_nom_extendable: true },
				{ p_nom_extendable: null },
			),
		],
	});
});

test("Set selected cells refuses a number column text that is not a number", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	const menu = await rightClick("Z1 gas", "p_nom");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const shown = await screen.findByRole("dialog", {
		name: "Set selected cells",
	});
	const dialog = within(shown);
	const box = dialog.getByRole("textbox", { name: "P nom" });
	expect(box).toHaveAttribute("placeholder", "default 0");

	// Act
	await user.type(box, "abc");
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(dialog.getByRole("alert")).toHaveTextContent("Enter a number.");
	expect(shown).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("Set selected cells gives a reference column a menu of its names", async () => {
	// Arrange
	withBuses();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	const menu = await rightClick("Z2 wind", "bus");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);

	// Act
	await user.type(dialog.getByRole("combobox", { name: "Bus" }), "Z");
	await user.click(await screen.findByRole("option", { name: "Z3" }));
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { bus: "Z3" }, { bus: "Z1" }),
			update("Z2 wind", { bus: "Z3" }, { bus: "Z2" }),
		],
	});
});

test("Set selected cells refuses text no selected number column can take", async () => {
	// Arrange
	withWholeNumbers();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
	const menu = await rightClick("Z1 gas", "n_units");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const shown = await screen.findByRole("dialog", {
		name: "Set selected cells",
	});
	const dialog = within(shown);

	// Act
	await user.type(dialog.getByRole("textbox", { name: "Value" }), "abc");
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(dialog.getByRole("alert")).toHaveTextContent("Enter a number.");
	expect(shown).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("Set selected cells refuses text one selected number column cannot take", async () => {
	// Arrange
	withWholeNumbers();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
	const menu = await rightClick("Z1 gas", "n_units");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const shown = await screen.findByRole("dialog", {
		name: "Set selected cells",
	});
	const dialog = within(shown);

	// Act
	await user.type(dialog.getByRole("textbox", { name: "Value" }), "1.5");
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(dialog.getByRole("alert")).toHaveTextContent("Enter a whole number.");
	expect(shown).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("Set selected cells gives two true/false columns one switch", async () => {
	// Arrange
	withTwoTicks();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom_extendable"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
	const menu = await rightClick("Z1 gas", "committable");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);

	// Act
	await user.click(dialog.getByRole("switch", { name: "Value" }));
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update(
				"Z1 gas",
				{ committable: true, p_nom_extendable: true },
				{ committable: null, p_nom_extendable: null },
			),
		],
	});
});

test("Set selected cells gives two columns that name a bus one menu of names", async () => {
	// Arrange
	withTwoBusColumns();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
	const menu = await rightClick("Z1 gas", "bus_return");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);

	// Act
	await user.type(dialog.getByRole("combobox", { name: "Value" }), "Z");
	await user.click(await screen.findByRole("option", { name: "Z3" }));
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update(
				"Z1 gas",
				{ bus: "Z3", bus_return: "Z3" },
				{ bus: "Z1", bus_return: null },
			),
		],
	});
});

test("Set selected cells starts a true/false column's switch at its default", async () => {
	// Arrange
	withTicksOnByDefault();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom_extendable"));
	const menu = await rightClick("Z1 gas", "p_nom_extendable");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);

	// Act
	const control = dialog.getByRole("switch", { name: "P nom extendable" });

	// Assert
	expect(control).toBeChecked();
	await user.click(control);
	await user.click(dialog.getByRole("button", { name: "Set" }));
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { p_nom_extendable: false }, { p_nom_extendable: null }),
		],
	});
});

test("Set selected cells refuses a name a reference column's menu does not hold", async () => {
	// Arrange
	withBuses();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));
	const menu = await rightClick("Z1 gas", "bus");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const shown = await screen.findByRole("dialog", {
		name: "Set selected cells",
	});
	const dialog = within(shown);
	// The read must land, or the menu refuses no name.
	await user.type(dialog.getByRole("combobox", { name: "Bus" }), "Z");
	await screen.findByRole("option", { name: "Z3" });

	// Act
	await user.clear(dialog.getByRole("combobox", { name: "Bus" }));
	await user.type(dialog.getByRole("combobox", { name: "Bus" }), "Z9");
	// The open menu hides the rest of the dialog, so Escape closes the menu first.
	await user.keyboard("{Escape}");
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(dialog.getByRole("alert")).toHaveTextContent("No name matches.");
	expect(shown).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("Set selected cells keeps an advisory reference's unlisted name", async () => {
	// Arrange
	withAdvisoryBus();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));
	const menu = await rightClick("Z1 gas", "bus");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);
	const picker = dialog.getByRole("combobox", { name: "Bus" });
	await user.type(picker, "Z");
	await screen.findByRole("option", { name: "Z3" });

	// Act
	await user.clear(picker);
	await user.type(picker, "Z9");
	await user.keyboard("{Escape}");
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z1 gas", { bus: "Z9" }, { bus: "Z1" })],
	});
});

test("Set waits while a required reference's names are read", async () => {
	// Arrange
	withBuses();
	server.use(
		getListComponentsMockHandler(async ({ params }) => {
			if (params.type === "buses") await delay("infinite");
			return {
				version_id: "v7",
				items: GENERATORS,
				total: GENERATORS.length,
				limit: null,
				offset: 0,
			};
		}),
	);
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));
	const menu = await rightClick("Z1 gas", "bus");

	// Act
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);

	// Assert
	expect(dialog.getByRole("button", { name: "Set" })).toBeDisabled();
});

test("Set selected cells is off over two reference columns that name unlike types", async () => {
	// Arrange
	withUnlikeBusColumns();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");

	// Act
	const menu = await rightClick("Z1 gas", "bus_return");

	// Assert
	expect(
		menu.getByRole("menuitem", { name: "Set selected cells…" }),
	).toHaveAttribute("aria-disabled", "true");
});

test("Escape closes the menu, then the dialog, once a name is picked", async () => {
	// Arrange
	withBuses();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));
	const menu = await rightClick("Z1 gas", "bus");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const dialog = await screen.findByRole("dialog", {
		name: "Set selected cells",
	});
	await user.type(within(dialog).getByRole("combobox", { name: "Bus" }), "Z");
	await user.click(await screen.findByRole("option", { name: "Z3" }));

	// Act
	await user.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Set selected cells" }),
		).toBeNull(),
	);
	expect(await stored()).toBeUndefined();
});

test("Set selected cells refuses an empty value for a required column", async () => {
	// Arrange
	withBuses();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));
	const menu = await rightClick("Z1 gas", "bus");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const shown = await screen.findByRole("dialog", {
		name: "Set selected cells",
	});
	const dialog = within(shown);
	await user.type(dialog.getByRole("combobox", { name: "Bus" }), "Z");
	await screen.findByRole("option", { name: "Z3" });
	await user.keyboard("{Escape}");

	// Act
	await user.clear(dialog.getByRole("combobox", { name: "Bus" }));
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(dialog.getByRole("alert")).toHaveTextContent("Bus is required.");
	expect(shown).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("Set selected cells gives a text column its box, named for the column", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	const menu = await rightClick("Z2 wind", "carrier");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);

	// Act
	await user.type(dialog.getByRole("textbox", { name: "Carrier" }), "gas");
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			update("Z1 gas", { carrier: "gas" }, { carrier: null }),
			update("Z2 wind", { carrier: "gas" }, { carrier: "wind" }),
		],
	});
});

test("Set selected cells is off over columns of two types", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");

	// Act
	const menu = await rightClick("Z1 gas", "p_nom");

	// Assert
	expect(
		menu.getByRole("menuitem", { name: "Set selected cells…" }),
	).toHaveAttribute("aria-disabled", "true");
});

test("a menu Paste whose read ends after a filter hid one of its rows writes nothing, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	let read: (text: string) => void = () => {};
	vi.spyOn(navigator.clipboard, "readText").mockImplementation(
		() =>
			new Promise((resolve) => {
				read = resolve;
			}),
	);
	const menu = await rightClick("Z2 wind", "p_nom");
	await user.click(menu.getByRole("menuitem", { name: /^Paste/ }));
	await user.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"wind",
	);
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("Z3 solar", "name")),
		).toBeNull(),
	);

	// Act
	await act(async () => read("1\n2"));

	// Assert
	expect(await screen.findByText(CHANGED)).toBeVisible();
	expect(await stored()).toBeUndefined();
});

const CHANGED =
	"The cells shown changed before the clipboard was read. Paste again.";

function heldRead() {
	let read: (text: string) => void = () => {};
	vi.spyOn(navigator.clipboard, "readText").mockImplementation(
		() =>
			new Promise((resolve) => {
				read = resolve;
			}),
	);
	return (text: string) => act(async () => read(text));
}

const rowAt = (row: string) =>
	cell(row, "name").closest("[role=row]")?.getAttribute("aria-rowindex");

test("a menu Paste whose read ends after a sort moved its rows writes nothing, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	const resolve = heldRead();
	const menu = await rightClick("Z1 gas", "p_nom");
	await user.click(menu.getByRole("menuitem", { name: /^Paste/ }));
	const name = within(header("name")).getByText("name");
	const first = rowAt("Z1 gas");
	await user.click(name);
	await user.click(name);
	await waitFor(() => expect(rowAt("Z3 solar")).toBe(first));

	// Act
	await resolve("1\n2");

	// Assert
	expect(await screen.findByText(CHANGED)).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a menu Paste whose read ends after a cleared filter showed a row between its rows writes nothing, and says so", async () => {
	// Arrange
	withRows([Z1_GAS, Z2_WIND, { ...Z3_SOLAR, carrier: "gas" }]);
	const user = userEvent.setup();
	await open();
	const search = screen.getByRole("searchbox", { name: "Filter rows" });
	await user.type(search, "gas");
	await waitFor(() =>
		expect(screen.queryByTestId(gridTestId.cell("Z2 wind", "name"))).toBeNull(),
	);
	const resolve = heldRead();
	const menu = await rightClick("Z1 gas", "p_nom");
	await user.click(menu.getByRole("menuitem", { name: /^Paste/ }));
	await user.clear(search);
	await screen.findByTestId(gridTestId.cell("Z2 wind", "name"));

	// Act
	await resolve("1\n2");

	// Assert
	expect(await screen.findByText(CHANGED)).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a menu Paste whose read ends after one of its columns was hidden writes nothing, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	const resolve = heldRead();
	const menu = await rightClick("Z1 gas", "carrier");
	await user.click(menu.getByRole("menuitem", { name: /^Paste/ }));
	await user.click(screen.getByRole("button", { name: /^Columns/ }));
	const columns = within(
		await screen.findByRole("dialog", { name: "Columns" }),
	);
	await user.click(columns.getByRole("checkbox", { name: "Show P nom" }));
	await user.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("Z1 gas", "p_nom")),
		).not.toBeInTheDocument(),
	);

	// Act
	await resolve("gas\t5");

	// Assert
	expect(await screen.findByText(CHANGED)).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a menu Paste whose read ends after a column was shown between its columns writes nothing, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(screen.getByRole("button", { name: /^Columns/ }));
	await user.click(
		within(await screen.findByRole("dialog", { name: "Columns" })).getByRole(
			"checkbox",
			{ name: "Show P nom" },
		),
	);
	await user.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("Z1 gas", "p_nom")),
		).not.toBeInTheDocument(),
	);
	const resolve = heldRead();
	const menu = await rightClick("Z1 gas", "carrier");
	await user.click(menu.getByRole("menuitem", { name: /^Paste/ }));
	await user.click(screen.getByRole("button", { name: /^Columns/ }));
	await user.click(
		within(await screen.findByRole("dialog", { name: "Columns" })).getByRole(
			"checkbox",
			{ name: "Show P nom" },
		),
	);
	await user.keyboard("{Escape}");
	await screen.findByTestId(gridTestId.cell("Z1 gas", "p_nom"));

	// Act
	await resolve("gas\t0.5");

	// Assert
	expect(await screen.findByText(CHANGED)).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a menu Paste whose read ends after an output column is hidden still writes", async () => {
	// Arrange
	withOutputTicks();
	const user = userEvent.setup();
	await open();
	const resolve = heldRead();
	const menu = await rightClick("Z1 gas", "p_nom");
	await user.click(menu.getByRole("menuitem", { name: /^Paste/ }));
	await user.click(screen.getByRole("button", { name: /^Columns/ }));
	await user.click(
		within(await screen.findByRole("dialog", { name: "Columns" })).getByRole(
			"checkbox",
			{ name: "Show Committed" },
		),
	);
	await user.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("Z1 gas", "committed")),
		).not.toBeInTheDocument(),
	);
	expect(cell("Z1 gas", "p_nom")).toBeVisible();

	// Act
	await resolve("8");

	// Assert
	expect((await stored())?.entries).toEqual([
		update("Z1 gas", { p_nom: 8 }, { p_nom: 1600 }),
	]);
});

test("Space on a Revert inside a range presses only that Revert", async () => {
	// Arrange
	withTicks();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "p_nom_extendable"));
	await user.keyboard(" ");
	await stored();
	await user.click(cell("Z1 gas", "p_nom_extendable"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await waitFor(() =>
		expect(inRange("Z2 wind", "p_nom_extendable")).toBe(true),
	);
	const revert = within(cell("Z2 wind", "p_nom_extendable")).getByRole(
		"button",
		{ name: /^Revert/ },
	);
	act(() => revert.focus());
	expect(inRange("Z1 gas", "p_nom_extendable")).toBe(true);

	// Act
	await user.keyboard(" ");

	// Assert
	await waitFor(async () => expect(await stored()).toBeUndefined());
	expect(
		within(cell("Z1 gas", "p_nom_extendable")).getByRole("checkbox"),
	).not.toBeChecked();
});

describe.each(["Control", "Meta"])(
	"%s+Enter in a cell's editor",
	(modifier) => {
		test("sets every selected cell as one Undo step, and says nothing of the ones it cannot write", async () => {
			// Arrange
			const user = userEvent.setup();
			await open();
			await user.click(cell("Z1 gas", "p_nom"));
			await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{ArrowRight}{/Shift}");
			await user.keyboard("{Enter}");
			const input = await screen.findByRole("textbox", {
				name: /^P max pu of /,
			});
			await user.clear(input);
			await user.type(input, "0.5");

			// Act
			await user.keyboard(`{${modifier}>}{Enter}{/${modifier}}`);

			// Assert
			expect((await stored())?.entries).toEqual([
				update(
					"Z1 gas",
					{ p_nom: 0.5, p_max_pu: 0.5 },
					{ p_nom: 1600, p_max_pu: null },
				),
				update("Z2 wind", { p_nom: 0.5 }, { p_nom: 900 }),
				update(
					"Z3 solar",
					{ p_nom: 0.5, p_max_pu: 0.5 },
					{ p_nom: 300, p_max_pu: null },
				),
			]);
			expect(document.querySelector('[data-slot="toast"]')).toBeNull();
			expect(
				screen.queryByRole("textbox", { name: /^P max pu of / }),
			).not.toBeInTheDocument();

			// Act
			await user.keyboard("{Control>}z{/Control}");

			// Assert
			expect(await stored()).toBeUndefined();
		});
	},
);

test("Ctrl+Enter in a number cell sets text it cannot read into the text cells of the range, and skips the number cells", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}{Enter}");
	const input = await screen.findByRole("textbox", { name: "P nom of Z1 gas" });
	await user.clear(input);
	await user.type(input, "coal");

	// Act
	await user.keyboard("{Control>}{Enter}{/Control}");

	// Assert
	expect((await stored())?.entries).toEqual([
		update("Z1 gas", { carrier: "coal" }, { carrier: null }),
	]);
	expect(cell("Z1 gas", "p_nom")).toHaveTextContent("1,600");
	expect(screen.queryByRole("textbox", { name: /^P nom of / })).toBeNull();
});

test("a copied blank cell pasted over an optional field resets it", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));
	const text = copyFromGrid().text;
	await user.click(cell("Z2 wind", "carrier"));

	// Act
	await user.paste(text);

	// Assert
	expect((await stored())?.entries).toEqual([
		update("Z2 wind", { carrier: null }, { carrier: "wind" }),
	]);
});

test("the menu shows Space beside Untick when every true/false cell is ticked", async () => {
	// Arrange
	withTicks();
	await open();

	// Act
	const menu = await rightClick("Z2 wind", "p_nom_extendable");

	// Assert
	expect(menu.getByRole("menuitem", { name: /^Tick/ })).toHaveTextContent(
		/^Tick$/,
	);
	expect(menu.getByRole("menuitem", { name: /^Untick/ })).toHaveTextContent(
		"UntickSpace",
	);
});

const OUTPUT_TICKS = [
	...FIELDS,
	field("p_nom_extendable", {
		group: "capacity",
		value_type: "bool",
		default: false,
		rank: 4,
	}),
	field("committed", {
		group: "capacity",
		value_type: "bool",
		rank: 5,
		pairedInput: "p_nom_extendable",
	}),
];

function withOutputTicks() {
	arrange({
		fields: { generators: OUTPUT_TICKS },
		columns: { generators: OUTPUT_TICKS.map((each) => each.name) },
		rows: {
			generators: [Z1_GAS, { ...Z2_WIND, p_nom_extendable: true }, Z3_SOLAR],
		},
		series: { generators: { p_max_pu: { "Z2 wind": 24 } } },
		outputs: {
			generators: {
				status: "succeeded",
				values: {
					"Z1 gas": { committed: 1 },
					"Z2 wind": { committed: 0 },
				},
				series: {},
			},
		},
	});
}

test("a range of a true/false output column offers no Tick, and leaves Space to the cell", async () => {
	// Arrange
	withOutputTicks();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "committed"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await waitFor(() => expect(inRange("Z2 wind", "committed")).toBe(true));
	const reached = vi.fn();
	cell("Z2 wind", "committed").addEventListener("keydown", reached);

	// Act
	await user.keyboard(" ");

	// Assert
	expect(reached).toHaveBeenCalled();
	const menu = await rightClick("Z2 wind", "committed");
	expect(menu.getByRole("menuitem", { name: /^Tick/ })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
	expect(menu.queryByRole("menuitem", { name: /^Untick/ })).toBeNull();
	expect(await stored()).toBeUndefined();
});

test("Space on a range of a true/false input and its output takes its direction from the input alone", async () => {
	// Arrange
	withOutputTicks();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "p_nom_extendable"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
	await waitFor(() => expect(inRange("Z2 wind", "committed")).toBe(true));

	// Act
	await user.keyboard(" ");

	// Assert
	expect((await stored())?.entries).toEqual([
		update("Z2 wind", { p_nom_extendable: false }, { p_nom_extendable: true }),
	]);
});

test("Edit > Copy, a copy event with no key press, puts the range on the clipboard", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	const copy = copyFromGrid();

	// Assert
	expect(copy.text).toBe("\nwind");
	expect(copy.prevented).toBe(true);
	expect(await screen.findByText("Copied 2 cells")).toBeVisible();
});

test("a copy event from outside the cells is left to the browser", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	const search = screen.getByRole("searchbox", { name: "Filter rows" });
	await user.click(search);

	// Act
	const copy = copyFromGrid(search);

	// Assert
	expect(copy.text).toBeUndefined();
	expect(copy.prevented).toBe(false);
});

test("Ctrl+C on a range writes nothing itself, so the copy event it raises is the one write", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "carrier"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	const before = await navigator.clipboard.readText();

	// Act
	const unprevented = fireEvent.keyDown(document.activeElement as Element, {
		key: "c",
		ctrlKey: true,
	});

	// Assert
	expect(unprevented).toBe(true);
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(await navigator.clipboard.readText()).toBe(before);
	expect(screen.queryByText(/^Copied/)).toBeNull();
});

function order() {
	return [...document.querySelectorAll(".ag-cell[col-id=name]")]
		.sort(
			(a, b) =>
				Number(a.closest(".ag-row")?.getAttribute("row-index")) -
				Number(b.closest(".ag-row")?.getAttribute("row-index")),
		)
		.map((cell) => cell.textContent);
}

test("a fill that re-sorts the rows ends the range rather than pull in rows never selected", async () => {
	// Arrange
	withRows(
		[
			["A", 30],
			["B", 10],
			["C", 10],
			["D", 20],
		].map(([name, p_nom]) => ({
			component_type: "Generator",
			name,
			bus: "Z1",
			p_nom,
		})) as ComponentBody[],
	);
	const user = userEvent.setup();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("A", "name"));
	await user.click(await within(header("p_nom")).findByText("p_nom"));
	await waitFor(() => expect(order()).toEqual(["B", "C", "D", "A"]));
	await user.click(cell("B", "p_nom"));
	await shiftClick(user, cell("A", "p_nom"));
	await waitFor(() => expect(inRange("D", "p_nom")).toBe(true));

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	await waitFor(() => expect(cell("A", "p_nom")).toHaveTextContent("10"));
	for (const row of ["A", "B", "C", "D"]) {
		await waitFor(() => expect(inRange(row, "p_nom")).toBe(false));
	}
});

const WITH_RESULTS: FieldDescription[] = [
	...FIELDS,
	field("p_nom_opt", {
		group: "capacity",
		unit: "MW",
		default: 0,
		rank: 4,
		pairedInput: "p_nom",
	}),
];

const SOLVED = {
	status: "succeeded",
	values: { "Z1 gas": { p_nom_opt: 1700 }, "Z2 wind": { p_nom_opt: 950 } },
	series: {},
} as const;

test.each([
	["Delete", "{Delete}", "3 cells not written"],
	["Fill down", "{Control>}d{/Control}", "2 cells not written"],
])(
	"%s counts a Results cell it cannot write, and says why",
	async (_name, key, warning) => {
		// Arrange
		arrange({
			fields: { generators: WITH_RESULTS },
			rows: { generators: GENERATORS },
			outputs: { generators: SOLVED },
			columns: { generators: WITH_RESULTS.map((each) => each.name) },
		});
		const user = userEvent.setup();
		await open();
		await waitFor(() =>
			expect(cell("Z1 gas", "p_nom_opt")).toHaveTextContent("1,700"),
		);
		await user.click(cell("Z1 gas", "p_nom_opt"));
		await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");

		// Act
		await user.keyboard(key);

		// Assert
		expect(await screen.findByText(warning)).toBeVisible();
		expect(screen.getAllByText("p_nom_opt is read-only")).not.toHaveLength(0);
		expect(await stored()).toBeUndefined();
	},
);

test("a warning's row name can shrink, so the reason stays in view", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "bus"));

	// Act
	await user.keyboard("{Delete}");

	// Assert
	const name = (
		await screen.findByRole("list", { name: "Not written" })
	).querySelector("li > span") as HTMLElement;
	expect(name).toHaveTextContent("Z1 gas");
	expect(name).toHaveClass("min-w-0", "truncate");
	expect(name).toHaveAttribute("title", "Z1 gas");
	expect(name).not.toHaveClass("shrink-0");
});

test("a warning names a renamed row as it is now", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.dblClick(cell("Z1 gas", "name"));
	const input = await screen.findByRole("textbox", { name: "Name" });
	await user.clear(input);
	await user.type(input, "Z1 coal{Enter}");
	await stored();
	await user.click(cell("Z1 gas", "bus"));

	// Act
	await user.keyboard("{Delete}");

	// Assert
	const list = await screen.findByRole("list", { name: "Not written" });
	expect(within(list).getByText("Z1 coal")).toBeVisible();
	expect(within(list).queryByText("Z1 gas")).toBeNull();
});

test("Ctrl+D on one row is kept from the browser, and fills nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));

	// Act
	const unprevented = fireEvent.keyDown(document.activeElement as Element, {
		key: "d",
		ctrlKey: true,
	});

	// Assert
	expect(unprevented).toBe(false);
	expect(await stored()).toBeUndefined();
});

test("a drag whose mouse-up was missed ends when the mouse comes back with no button held", async () => {
	// Arrange
	await open();
	fireEvent.mouseDown(cell("Z1 gas", "p_nom"), { button: 0, buttons: 1 });
	fireEvent.mouseOver(cell("Z2 wind", "p_nom"), { buttons: 1 });
	await waitFor(() => expect(inRange("Z2 wind", "p_nom")).toBe(true));

	// Act
	fireEvent.mouseOver(cell("Z3 solar", "p_nom"), { buttons: 0 });

	// Assert
	fireEvent.mouseOver(cell("Z3 solar", "p_nom"), { buttons: 1 });
	await settle();
	expect(inRange("Z1 gas", "p_nom")).toBe(true);
	expect(inRange("Z2 wind", "p_nom")).toBe(true);
	expect(inRange("Z3 solar", "p_nom")).toBe(false);
});

test("a fill down across rows holds a typed reference as one edit does", async () => {
	// Arrange
	arrange({
		fields: {
			shapes: [
				field("component", { value_type: "string", rank: 1 }),
				{
					...field("idx", { value_type: "string", rank: 2 }),
					references: {
						kind: "component",
						component_types: [],
						type_from_field: "component",
						component_type: null,
						strength: null,
						also_catalogue: false,
					},
				},
			],
		},
		rows: {
			shapes: [
				{ component_type: "Shape", name: "S1", component: "Bus", idx: "Z1" },
				{ component_type: "Shape", name: "S2", component: "Line", idx: "L1" },
			] as ComponentBody[],
		},
	});
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: `${NETWORK}/components/shapes` });
	await screen.findByTestId(gridTestId.cell("S1", "name"));
	await user.click(cell("S1", "component"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await stored()).toMatchObject({
		entries: [
			{
				op: "update",
				type: "shapes",
				name: "S2",
				patch: { component: "Bus", idx: "L1" },
				before: { component: "Line", idx: "L1" },
			},
		],
	});
});

test("a paste selects a cell that already held the pasted value", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));

	// Act
	await user.paste("1600\n5");

	// Assert
	await waitFor(() => expect(inRange("Z2 wind", "p_nom")).toBe(true));
	expect(inRange("Z1 gas", "p_nom")).toBe(true);
	expect(inRange("Z3 solar", "p_nom")).toBe(false);
});

test("a paste that matches every cell it targets writes nothing and ends the range", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	expect(inRange("Z2 wind", "p_nom")).toBe(true);

	// Act
	await user.paste("1600\n900");

	// Assert
	await settle();
	expect(inRange("Z1 gas", "p_nom")).toBe(false);
	expect(inRange("Z2 wind", "p_nom")).toBe(false);
	expect(await stored()).toBeUndefined();
});

test("a paste that moves its rows apart ends the range rather than select rows it never wrote", async () => {
	// Arrange
	withRows(
		[
			["A", 30],
			["B", 10],
			["C", 10],
			["D", 20],
		].map(([name, p_nom]) => ({
			component_type: "Generator",
			name,
			bus: "Z1",
			p_nom,
		})) as ComponentBody[],
	);
	const user = userEvent.setup();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("A", "name"));
	await user.click(await within(header("p_nom")).findByText("p_nom"));
	await waitFor(() => expect(order()).toEqual(["B", "C", "D", "A"]));
	await user.click(cell("B", "p_nom"));

	// Act
	await user.paste("40\n15");

	// Assert
	await waitFor(() => expect(order()).toEqual(["C", "D", "A", "B"]));
	await settle();
	for (const row of ["A", "B", "C", "D"]) {
		expect(inRange(row, "p_nom")).toBe(false);
	}
});

test("a paste with a refused cell between the cells it wrote ends the range", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));

	// Act
	await user.paste("12\nbad\n34");

	// Assert
	expect(await screen.findByText(/^p_nom: Enter /)).toBeVisible();
	await settle();
	for (const row of ["Z1 gas", "Z2 wind", "Z3 solar"]) {
		expect(inRange(row, "p_nom")).toBe(false);
	}
});

test("Space before the grid has settled after a fill ticks no row outside the range", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("p_nom_extendable", {
					group: "capacity",
					value_type: "bool",
					default: false,
					rank: 4,
				}),
			],
		},
		rows: {
			generators: [
				["R", 40],
				["O", 20],
				["T", 20],
			].map(([name, p_nom]) => ({
				component_type: "Generator",
				name,
				bus: "Z1",
				p_nom,
			})) as ComponentBody[],
		},
	});
	const user = userEvent.setup();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("R", "name"));
	await user.click(await within(header("p_nom")).findByText("p_nom"));
	await waitFor(() => expect(order()).toEqual(["O", "T", "R"]));
	await user.click(cell("T", "p_nom"));
	await shiftClick(user, cell("R", "p_nom_extendable"));
	await waitFor(() => expect(inRange("R", "p_nom_extendable")).toBe(true));
	const focused = document.activeElement as Element;

	// Act
	fireEvent.keyDown(focused, { key: "d", ctrlKey: true });
	fireEvent.keyDown(focused, { key: " " });

	// Assert
	const entries = ((await stored()) as { entries: { name: string }[] }).entries;
	expect(entries.map((entry) => entry.name)).not.toContain("O");
});

test("Ctrl+click on a Mac leaves the range for the menu it opens", async () => {
	// Arrange
	vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await waitFor(() => expect(inRange("Z2 wind", "p_nom")).toBe(true));

	// Act
	fireEvent.mouseDown(cell("Z3 solar", "p_nom"), { button: 0, ctrlKey: true });

	// Assert
	await settle();
	expect(inRange("Z1 gas", "p_nom")).toBe(true);
	expect(inRange("Z2 wind", "p_nom")).toBe(true);
	expect(inRange("Z3 solar", "p_nom")).toBe(false);
});

test("a paste event from an open true/false editor writes nothing", async () => {
	// Arrange
	withTicks();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom_extendable"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}{Enter}");
	await findBoolEditor();

	// Act
	await user.paste("true");

	// Assert
	await settle();
	expect(await stored()).toBeUndefined();
	expect(screen.queryByText(/^Pasted/)).toBeNull();
});

test("a paste of an empty clipboard leaves the range alone", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await waitFor(() => expect(inRange("Z2 wind", "p_nom")).toBe(true));

	// Act
	fireEvent.paste(document.activeElement as Element, {
		clipboardData: { getData: () => "" },
	});

	// Assert
	await settle();
	expect(inRange("Z1 gas", "p_nom")).toBe(true);
	expect(inRange("Z2 wind", "p_nom")).toBe(true);
});

test("Tick lists a name cell it cannot write", async () => {
	// Arrange
	withTicks();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "name"));
	await shiftClick(user, cell("Z1 gas", "p_nom_extendable"));
	const menu = await rightClick("Z1 gas", "p_nom");

	// Act
	await user.click(menu.getByRole("menuitem", { name: /^Tick/ }));

	// Assert
	const shown = await screen.findByRole("dialog", {
		name: /cells not written$/,
	});
	expect(within(shown).getByText("name can't be written")).toBeVisible();
});

test("a paste onto the name cell of a deleted row lists it as deleted", async () => {
	// Arrange
	deleted("Z2 wind");
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "name"));

	// Act
	await user.paste("x");

	// Assert
	const shown = await screen.findByRole("dialog", {
		name: "1 cell not written",
	});
	expect(within(shown).getByText("Deleted")).toBeVisible();
});

test("the menu offers no Revert for a held typed reference at its saved text", async () => {
	// Arrange
	arrange({
		fields: {
			shapes: [
				field("component", { value_type: "string", rank: 1 }),
				{
					...field("idx", { value_type: "string", rank: 2 }),
					references: {
						kind: "component",
						component_types: [],
						type_from_field: "component",
						component_type: null,
						strength: null,
						also_catalogue: false,
					},
				},
			],
		},
		rows: {
			shapes: [
				{ component_type: "Shape", name: "S1", component: "Bus", idx: "Z1" },
				{ component_type: "Shape", name: "S2", component: "Line", idx: "L1" },
			] as ComponentBody[],
		},
	});
	const user = userEvent.setup();
	await renderWithRouter({ initialLocation: `${NETWORK}/components/shapes` });
	await screen.findByTestId(gridTestId.cell("S1", "name"));
	await user.click(cell("S1", "component"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
	await user.keyboard("{Control>}d{/Control}");
	await stored();
	await user.click(cell("S2", "idx"));

	// Act
	const menu = await rightClick("S2", "idx");

	// Assert
	expect(menu.queryByRole("menuitem", { name: /^Revert/ })).toBeNull();
});

test("a Results cell's warning names the row below that the cell is in", async () => {
	// Arrange
	arrange({
		fields: { generators: WITH_RESULTS },
		rows: { generators: GENERATORS },
		outputs: { generators: SOLVED },
		columns: { generators: WITH_RESULTS.map((each) => each.name) },
	});
	const user = userEvent.setup();
	await open();
	await waitFor(() =>
		expect(cell("Z1 gas", "p_nom_opt")).toHaveTextContent("1,700"),
	);
	await user.click(cell("Z1 gas", "p_nom_opt"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	const list = await screen.findByRole("list", { name: "Not written" });
	expect(within(list).getByText("Z2 wind")).toBeVisible();
	expect(within(list).getByText("Z3 solar")).toBeVisible();
	expect(within(list).queryByText("Z1 gas")).toBeNull();
});

test("a second shortcut before the grid has settled does not write a row outside the range", async () => {
	// Arrange
	withRows(
		[
			["R", 40],
			["O", 20],
			["T", 20],
		].map(([name, p_nom]) => ({
			component_type: "Generator",
			name,
			bus: "Z1",
			p_nom,
		})) as ComponentBody[],
	);
	const user = userEvent.setup();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("R", "name"));
	await user.click(await within(header("p_nom")).findByText("p_nom"));
	await waitFor(() => expect(order()).toEqual(["O", "T", "R"]));
	await user.click(cell("T", "p_nom"));
	await shiftClick(user, cell("R", "p_nom"));
	await waitFor(() => expect(inRange("R", "p_nom")).toBe(true));
	const focused = document.activeElement as Element;

	// Act
	fireEvent.keyDown(focused, { key: "d", ctrlKey: true });
	fireEvent.keyDown(focused, { key: "Delete" });

	// Assert
	const entries = ((await stored()) as { entries: { name: string }[] }).entries;
	expect(entries.map((entry) => entry.name)).not.toContain("O");
});

test("a menu opened before the grid has settled after a fill clears no row outside the range", async () => {
	// Arrange
	withRows(
		[
			["R", 40],
			["O", 20],
			["T", 20],
		].map(([name, p_nom]) => ({
			component_type: "Generator",
			name,
			bus: "Z1",
			p_nom,
		})) as ComponentBody[],
	);
	const user = userEvent.setup();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("R", "name"));
	await user.click(await within(header("p_nom")).findByText("p_nom"));
	await waitFor(() => expect(order()).toEqual(["O", "T", "R"]));
	await user.click(cell("T", "p_nom"));
	await shiftClick(user, cell("R", "p_nom"));
	await waitFor(() => expect(inRange("R", "p_nom")).toBe(true));
	const focused = document.activeElement as Element;

	// Act
	fireEvent.keyDown(focused, { key: "d", ctrlKey: true });
	fireEvent.contextMenu(cell("T", "p_nom"));
	const menu = within(await screen.findByRole("menu"));
	await user.click(menu.getByRole("menuitem", { name: /^Clear/ }));

	// Assert
	const entries = ((await stored()) as { entries: { name: string }[] }).entries;
	expect(entries.map((entry) => entry.name)).not.toContain("O");
});

test("Shift+Ctrl+C with no clipboard API writes once and says so once", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "carrier"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
	const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
	Object.defineProperty(navigator, "clipboard", {
		value: undefined,
		configurable: true,
	});
	const written: string[] = [];
	Object.defineProperty(document, "execCommand", {
		configurable: true,
		value: vi.fn(() => {
			const clipboardData = {
				setData: (_type: string, text: string) => written.push(text),
			};
			fireEvent.copy(document.activeElement as Element, { clipboardData });
			return true;
		}),
	});

	try {
		// Act
		await user.keyboard("{Control>}{Shift>}c{/Shift}{/Control}");

		// Assert
		await screen.findByText("Copied 2 cells");
		expect(written).toEqual(["carrier\tp_nom\nwind\t900"]);
		expect(screen.getAllByText(/^Copied/)).toHaveLength(1);
	} finally {
		Reflect.deleteProperty(document, "execCommand");
		if (clipboard !== undefined) {
			Object.defineProperty(navigator, "clipboard", clipboard);
		}
	}
});

test.each([
	["a Cyrillic layout", { key: "в", code: "KeyD" }],
	["a Dvorak layout", { key: "d", code: "KeyH" }],
])("Fill down answers %s", async (_name, keys) => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

	// Act
	fireEvent.keyDown(document.activeElement as Element, {
		...keys,
		ctrlKey: true,
	});

	// Assert
	expect(await stored()).toMatchObject({
		entries: [update("Z2 wind", { p_nom: 1600 }, { p_nom: 900 })],
	});
});

test("Select All answers a Cyrillic layout", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "p_nom"));

	// Act
	fireEvent.keyDown(document.activeElement as Element, {
		key: "ф",
		code: "KeyA",
		ctrlKey: true,
	});

	// Assert
	await waitFor(() => expect(inRange("Z3 solar", "p_nom")).toBe(true));
	expect(inRange("Z1 gas", "name")).toBe(true);
});

test("a copy of text a spreadsheet would run as a formula pastes back as it was", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("p_nom_max", {
					group: "capacity",
					default: "Infinity",
					rank: 3.5,
				}),
			],
		},
		rows: {
			generators: [
				Z1_GAS,
				{ ...Z2_WIND, carrier: "=x", p_nom_max: "-Infinity" } as ComponentBody,
			],
		},
		series: {},
	});
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "carrier"));
	const carrier = copyFromGrid().text ?? "";
	await user.click(cell("Z2 wind", "p_nom_max"));
	const limit = copyFromGrid().text ?? "";

	// Act
	await user.click(cell("Z1 gas", "carrier"));
	await user.paste(carrier);
	await user.click(cell("Z1 gas", "p_nom_max"));
	await user.paste(limit);

	// Assert
	expect(carrier).toBe("'=x");
	expect((await stored())?.entries).toMatchObject([
		update(
			"Z1 gas",
			{ carrier: "=x", p_nom_max: "-Infinity" },
			{ carrier: null, p_nom_max: null },
		),
	]);
});

test("Set on cells that refuse the value lists the skipped cells", async () => {
	// Arrange
	withSeriesEverywhere();
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_max_pu"));
	await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");
	const menu = await rightClick("Z2 wind", "p_max_pu");
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Set selected cells" }),
	);

	// Act
	await user.type(dialog.getByRole("textbox", { name: "P max pu" }), "0.5");
	await user.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	const shown = await screen.findByRole("dialog", {
		name: "3 cells not written",
	});
	expect(within(shown).getAllByRole("listitem")).toHaveLength(3);
	expect(await stored()).toBeUndefined();
});

test("Ctrl+Enter with text no cell of the range takes lists the skipped cells", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Shift>}{ArrowDown}{/Shift}{Enter}");
	const input = await screen.findByRole("textbox", {
		name: "P nom of Z2 wind",
	});
	await user.clear(input);
	await user.type(input, "abc");

	// Act
	await user.keyboard("{Control>}{Enter}{/Control}");

	// Assert
	const shown = await screen.findByRole("dialog", {
		name: "2 cells not written",
	});
	expect(within(shown).getAllByRole("listitem")).toHaveLength(2);
	expect(await stored()).toBeUndefined();
});

test("Copy with headers guards a column name a spreadsheet would run as a formula", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("-rate", { value_type: "string", group: "capacity", rank: 3.5 }),
			],
		},
		rows: {
			generators: [Z1_GAS, { ...Z2_WIND, "-rate": "x" } as ComponentBody],
		},
		series: {},
	});
	const user = userEvent.setup();
	await open();
	await user.click(cell("Z2 wind", "p_nom"));
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");

	// Act
	await user.keyboard("{Control>}{Shift>}c{/Shift}{/Control}");

	// Assert
	await waitFor(async () =>
		expect((await navigator.clipboard.readText()).split("\n")[0]).toContain(
			"'-rate",
		),
	);
});

test("Delete on a large type lists the first eight cells it left out, and counts the rest", async () => {
	// Arrange
	const many = Array.from({ length: 12 }, (_, index) => ({
		component_type: "Generator",
		name: `G${index}`,
		bus: "Z1",
		p_nom: index + 1,
	})) as ComponentBody[];
	withRows(many);
	const user = userEvent.setup();
	await openAt("G0");
	await user.click(cell("G0", "p_nom"));
	await user.keyboard("{Control>}a{/Control}");

	// Act
	await user.keyboard("{Delete}");

	// Assert
	const shown = await screen.findByRole("list", { name: "Not written" });
	expect(within(shown).getAllByRole("listitem")).toHaveLength(9);
	expect(within(shown).getByText("and 4 more")).toBeVisible();
});

test("an open range menu writes nothing once the grid stops taking edits", async () => {
	// Arrange
	const user = userEvent.setup();
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	await user.click(cell("Z2 wind", "carrier"));
	const menu = await rightClick("Z2 wind", "carrier");
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": 24 } } },
		currentVersion: "v8",
	});
	await act(async () => queryClient.invalidateQueries());
	await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));

	// Act
	await user.click(menu.getByRole("menuitem", { name: /^Clear/ }));

	// Assert
	expect(await stored()).toBeUndefined();
});
