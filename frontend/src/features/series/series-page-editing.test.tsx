import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	ComponentOutputs,
	FieldDescription,
	NetworkSeries,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkOutputSeriesMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import axe from "axe-core";
import { delay } from "msw";
import { beforeEach, expect, test } from "vitest";
import { setWindow, stubPlotRect } from "@/components/chart/testing";
import { gridTestId } from "@/components/data-grid/testing";
import { axisFingerprint } from "@/features/drafts/series-draft";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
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
import { startUserpilot } from "@/test/usage-events";
import { holdElsewhere } from "@/test/web-locks";

const KEY = draftKey("gb", "zonal");

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("p_max_pu", {
		group: "operation",
		unit: "p.u.",
		default: 1,
		series: "optional",
		rank: 3,
	}),
	field("p", {
		group: "operation",
		unit: "MW",
		rank: 2,
		series: "optional",
		pairedInput: null,
	}),
];

const generator = (name: string, body: Record<string, unknown>) =>
	({ component_type: "Generator", name, ...body }) as ComponentBody;

const LABELS = ["2019-01-07 00:00", "2019-01-07 01:00", "2019-01-07 02:00"];

const SAVED: Record<string, number[]> = {
	G2: [0.2, 0.4, 0.8],
	G3: [0.1, 0.3, 0.6],
};

const answer = (url: URL): NetworkSeries => ({
	version_id: url.searchParams.get("version") ?? "v7",
	timesteps: LABELS,
	series: {
		generators: {
			[url.searchParams.get("attribute") ?? ""]: Object.fromEntries(
				url.searchParams
					.getAll("component")
					.map((name) => [name, SAVED[name] ?? [7, 7, 7]]),
			),
		},
	},
});

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [
				generator("G1", { bus: "Z1", p_max_pu: 0.5 }),
				generator("G2", { bus: "Z1" }),
				generator("G3", { bus: "Z2", p_max_pu: 0.4 }),
			],
		},
		series: { generators: { p_max_pu: { G2: 3, G3: 3 } } },
		outputs: {
			generators: {
				status: "succeeded",
				values: {},
				series: { G1: { p: 3 }, G2: { p: 3 }, G3: { p: 3 } },
			} satisfies ComponentOutputs,
		},
		resultsRunId: "run-1",
		timesteps: LABELS,
	});
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) =>
			answer(new URL(request.url)),
		),
		getGetNetworkOutputSeriesMockHandler(({ request }) =>
			answer(new URL(request.url)),
		),
	);
});

const PAGE = `${NETWORK}/components/generators/series?attribute=p_max_pu`;

async function open(location = PAGE) {
	await renderWithRouter({ initialLocation: location });
	const values = await screen.findByRole("grid", { name: "Values" });
	await waitFor(() =>
		expect(
			within(values).getByTestId(gridTestId.cell("2", "c:G3")),
		).toHaveTextContent("0.6"),
	);
	return values;
}

// A component's column; the pinned timestep column is `timestep`.
// Found while a dialog makes the page inert.
const cell = (step: number, component: string) =>
	within(
		screen.getByRole("grid", { name: "Values", hidden: true }),
	).getByTestId(gridTestId.cell(String(step), `c:${component}`));

const timestepCell = (step: number) =>
	within(screen.getByRole("grid", { name: "Values" })).getByTestId(
		gridTestId.cell(String(step), "timestep"),
	);

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| { series?: unknown; values?: unknown }
		| undefined;
}

const storedCells = async () => (await stored())?.series;

async function typeInto(
	user: ReturnType<typeof userEvent.setup>,
	step: number,
	component: string,
	text: string,
) {
	await user.dblClick(cell(step, component));
	const input = await screen.findByRole("textbox", {
		name: `p_max_pu of ${component} at ${LABELS[step]}`,
	});
	await user.clear(input);
	await user.type(input, `${text}{Enter}`);
}

async function select(
	user: ReturnType<typeof userEvent.setup>,
	from: [number, string],
	to: [number, string],
) {
	await user.click(cell(...from));
	await user.keyboard("{Shift>}");
	await user.click(cell(...to));
	await user.keyboard("{/Shift}");
}

async function rangeMenu(
	user: ReturnType<typeof userEvent.setup>,
	step: number,
	component: string,
) {
	await user.pointer({ keys: "[MouseRight]", target: cell(step, component) });
	return screen.findByRole("menu");
}

const undo = (user: ReturnType<typeof userEvent.setup>) =>
	user.click(screen.getByRole("button", { name: "Undo last edit" }));

test("a typed value lands in the draft, marked as an edit, and one Undo takes it back", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();

	// Act
	await typeInto(user, 1, "G2", "0.5");

	// Assert
	expect(await storedCells()).toEqual({
		generators: { p_max_pu: { G2: { "1": "0.5" } } },
	});
	await waitFor(() => expect(cell(1, "G2")).toHaveTextContent("0.5"));
	expect(
		within(cell(1, "G2")).getByText("Edited in your draft"),
	).toBeInTheDocument();
	expect(within(cell(1, "G3")).queryByText("Edited in your draft")).toBeNull();

	// Act
	await undo(user);

	// Assert
	expect(await stored()).toBeUndefined();
	await waitFor(() => expect(cell(1, "G2")).toHaveTextContent("0.4"));
});

test("a paste across two components is one Undo step", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await typeInto(user, 2, "G2", "0.9");
	await user.click(cell(0, "G2"));

	// Act
	await user.paste("0.11\t0.21\n0.12\t0.22");

	// Assert
	expect(await storedCells()).toEqual({
		generators: {
			p_max_pu: {
				G2: { "0": "0.11", "1": "0.12", "2": "0.9" },
				G3: { "0": "0.21", "1": "0.22" },
			},
		},
	});

	// Act
	await undo(user);

	// Assert
	expect(await storedCells()).toEqual({
		generators: { p_max_pu: { G2: { "2": "0.9" } } },
	});
	await waitFor(() => expect(cell(0, "G3")).toHaveTextContent("0.1"));
});

const seriesEdits = (track: ReturnType<typeof startUserpilot>) =>
	track.mock.calls.filter(([event]) => event === "series_edited");

test("a typed cell, then a paste, send one series_edited each, the cell's at once as the paste begins", async () => {
	// Arrange
	const track = startUserpilot();
	const user = userEvent.setup();
	await open();
	await typeInto(user, 2, "G2", "0.9");
	await user.click(cell(0, "G2"));

	// Act
	await user.paste("0.11\t0.21\n0.12\t0.22");

	// Assert
	expect(await storedCells()).toEqual({
		generators: {
			p_max_pu: {
				G2: { "0": "0.11", "1": "0.12", "2": "0.9" },
				G3: { "0": "0.21", "1": "0.22" },
			},
		},
	});
	const edit = { component_type: "generators", attribute: "p_max_pu" };
	await waitFor(() =>
		expect(seriesEdits(track)).toEqual([
			["series_edited", { via: "cell", ...edit, cells: 1 }],
			["series_edited", { via: "paste", ...edit, cells: 4 }],
		]),
	);
});

test("Clear sets each selected column to its own static value", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await select(user, [1, "G2"], [2, "G3"]);

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(await storedCells()).toEqual({
		generators: {
			p_max_pu: {
				G2: { "1": "1", "2": "1" },
				G3: { "1": "0.4", "2": "0.4" },
			},
		},
	});
});

test("Fill down writes each column's top value into the steps below it", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await select(user, [0, "G2"], [2, "G3"]);

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await storedCells()).toEqual({
		generators: {
			p_max_pu: {
				G2: { "1": "0.2", "2": "0.2" },
				G3: { "1": "0.1", "2": "0.1" },
			},
		},
	});
});

test("the range menu offers Set selected cells, Fill down, Clear to the static value and Revert", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {
			generators: { p_max_pu: { G2: { "0": "0.5" }, G3: { "1": "0.6" } } },
		},
	});
	await open();
	await select(user, [0, "G2"], [1, "G3"]);

	// Act
	const menu = await rangeMenu(user, 1, "G3");

	// Assert
	expect(
		within(menu)
			.getAllByRole("menuitem")
			.map((item) => item.firstChild?.textContent),
	).toEqual([
		"Copy",
		"Copy with headers",
		"Paste",
		"Set selected cells…",
		"Fill down",
		"Clear to the static value",
		"Revert 2 cells",
	]);

	// Act
	await user.click(
		within(menu).getByRole("menuitem", { name: "Revert 2 cells" }),
	);

	// Assert
	expect(await stored()).toBeUndefined();
	await waitFor(() => expect(cell(0, "G2")).toHaveTextContent("0.2"));
});

test("Set selected cells writes one value into every selected cell", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await select(user, [0, "G2"], [0, "G3"]);
	const menu = await rangeMenu(user, 0, "G3");

	// Act
	await user.click(
		within(menu).getByRole("menuitem", { name: "Set selected cells…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Set selected cells",
	});
	await user.type(
		within(dialog).getByRole("textbox", { name: "p_max_pu" }),
		"0.7",
	);
	await user.click(within(dialog).getByRole("button", { name: "Set" }));

	// Assert
	expect(await storedCells()).toEqual({
		generators: { p_max_pu: { G2: { "0": "0.7" }, G3: { "0": "0.7" } } },
	});
});

test("Set selected cells refuses a cell value that is not a number, and takes NaN", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await select(user, [0, "G2"], [0, "G3"]);
	const menu = await rangeMenu(user, 0, "G3");
	await user.click(
		within(menu).getByRole("menuitem", { name: "Set selected cells…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Set selected cells",
	});
	const box = within(dialog).getByRole("textbox", { name: "p_max_pu" });

	// Act
	await user.type(box, "abc");
	await user.click(within(dialog).getByRole("button", { name: "Set" }));

	// Assert
	expect(within(dialog).getByRole("alert")).toHaveTextContent(
		"Enter a number.",
	);
	expect(dialog).toBeVisible();

	// Act
	await user.clear(box);
	await user.type(box, "NaN");
	await user.click(within(dialog).getByRole("button", { name: "Set" }));

	// Assert
	expect(await storedCells()).toEqual({
		generators: { p_max_pu: { G2: { "0": "NaN" }, G3: { "0": "NaN" } } },
	});
});

test("a cell that is not a number turns red, is listed with Go to, and keeps Save off", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();

	// Act
	await typeInto(user, 2, "G3", "0.3o");

	// Assert
	await waitFor(() => expect(cell(2, "G3")).toHaveTextContent("0.3o"));
	expect(within(cell(2, "G3")).getByText("Not a number")).toBeInTheDocument();
	const problem = screen.getByRole("status", { name: /not a number/ });
	expect(problem).toHaveTextContent("1 cell is not a number");
	expect(problem).toHaveTextContent("G3 at 2019-01-07 02:00: “0.3o”.");
	expect(screen.getByRole("button", { name: "Save version" })).toBeDisabled();

	// Act
	await user.click(cell(0, "G2"));
	await user.click(within(problem).getByRole("button", { name: "Go to" }));

	// Assert
	await waitFor(() => expect(document.activeElement).toBe(cell(2, "G3")));
});

test("typing into a static component's column gives it a series of its static value with the typed step, and one Undo takes both back", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();

	// Act
	await typeInto(user, 1, "G1", "0.42");

	// Assert
	const after = (await stored()) as { values?: unknown; series?: unknown };
	expect(plain(after.values)).toEqual({
		generators: { p_max_pu: { G1: [0.5, 0.5, 0.5] } },
	});
	expect(after.series).toEqual({
		generators: { p_max_pu: { G1: { "1": "0.42" } } },
	});
	await waitFor(() => expect(cell(1, "G1")).toHaveTextContent("0.42"));
	expect(cell(0, "G1")).toHaveTextContent("0.5");
	await waitFor(() => expect(cell(0, "G1")).not.toHaveAttribute("title"));
	expect(screen.queryByRole("button", { name: /^Add series/ })).toBeNull();

	// Act
	await undo(user);

	// Assert
	expect(await stored()).toBeUndefined();
	await waitFor(() => expect(cell(1, "G1")).toHaveTextContent("0.5"));
	expect(cell(1, "G1")).toHaveAttribute(
		"title",
		"Type or paste to give G1 a series.",
	);
});

test("a static component's faded cell says typing or pasting gives it a series", async () => {
	// Arrange
	await open();

	// Act
	const shown = cell(0, "G1");

	// Assert
	expect(shown).toHaveAttribute("title", "Type or paste to give G1 a series.");
	expect(cell(0, "G1")).toHaveAccessibleDescription(
		"Type or paste to give G1 a series.",
	);
	expect(cell(0, "G2")).not.toHaveAttribute("title");
});

test.each(["G1", "G2"])(
	"an earlier version's cell of %s takes no edit and offers no series by typing",
	async (component) => {
		// Arrange
		const user = userEvent.setup();
		await open(
			`${NETWORK}/versions/v3/components/generators/series?attribute=p_max_pu`,
		);

		// Act
		await user.dblClick(cell(1, component));

		// Assert
		expect(screen.queryByRole("textbox", { name: /^p_max_pu of/ })).toBeNull();
		expect(screen.queryAllByTitle(/^Type or paste/)).toEqual([]);
	},
);

test("a reader shows and copies the writer's draft, but its cells take no edit and it offers no series by typing or Import a sheet", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.5" } } } },
	});
	holdElsewhere("conductor.draft/gb/zonal");
	await open();
	await screen.findByText("Editing in another tab");
	await waitFor(() => expect(cell(0, "G2")).toHaveTextContent("0.5"));

	// Act
	await user.click(cell(0, "G2"));
	const copied: Record<string, string> = {};
	fireEvent.copy(document.activeElement ?? document.body, {
		clipboardData: {
			setData: (type: string, text: string) => {
				copied[type] = text;
			},
		},
	});
	await user.dblClick(cell(1, "G2"));

	// Assert
	expect(copied["text/plain"]).toBe("0.5");
	expect(screen.queryByRole("textbox", { name: /^p_max_pu of G2/ })).toBeNull();
	expect(screen.queryAllByTitle(/^Type or paste/)).toEqual([]);
	expect(screen.queryByRole("button", { name: "Import a sheet" })).toBeNull();
});

test("an output's cells take no edit", async () => {
	// Arrange
	const user = userEvent.setup();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators/series?attribute=p`,
	});
	await waitFor(() => expect(cell(0, "G2")).toHaveTextContent("0.2"));

	// Act
	await user.dblClick(cell(1, "G2"));

	// Assert
	expect(screen.queryByRole("textbox", { name: /^p of G2/ })).toBeNull();
});

test("an output's faded column takes no typing and says nothing on hover", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [
				generator("G1", { bus: "Z1", p_max_pu: 0.5 }),
				generator("G2", { bus: "Z1" }),
				generator("G3", { bus: "Z2", p_max_pu: 0.4 }),
			],
		},
		series: { generators: { p_max_pu: { G2: 3, G3: 3 } } },
		outputs: {
			generators: {
				status: "succeeded",
				values: { G1: { p: 3 } },
				series: { G2: { p: 3 }, G3: { p: 3 } },
			} satisfies ComponentOutputs,
		},
		resultsRunId: "run-1",
		timesteps: LABELS,
	});
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators/series?attribute=p`,
	});
	await waitFor(() => expect(cell(0, "G2")).toHaveTextContent("0.2"));

	// Act
	await user.dblClick(cell(1, "G1"));
	await user.keyboard("9{Enter}");

	// Assert
	expect(screen.queryByRole("textbox", { name: /^p of G1/ })).toBeNull();
	expect(screen.queryAllByTitle(/^Type or paste/)).toEqual([]);
	expect(await stored()).toBeUndefined();
});

test("axe finds nothing on an edited page", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.5", "1": "x" } } } },
	});
	await renderWithRouter({ initialLocation: PAGE });
	await waitFor(() => expect(cell(1, "G2")).toHaveTextContent("x"));
	await screen.findAllByTitle("Type or paste to give G1 a series.");

	// Act
	const results = await axe.run(document.body);

	// Assert
	expect(results.violations).toEqual([]);
});

test("a column the draft creates takes edits under its name", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "G4",
				id: "g4",
				body: { bus: "Z1" },
			},
		],
		series: {},
		values: {
			generators: { p_max_pu: { G4: new Float64Array([0.3, 0.3, 0.3]) } },
		},
	});
	await open();

	// Act
	await typeInto(user, 1, "G4", "0.8");

	// Assert
	expect(await storedCells()).toEqual({
		generators: { p_max_pu: { G4: { "1": "0.8" } } },
	});
});

test("a stale draft's create sharing a saved name is one column, the create's", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "G2",
				id: "g2",
				body: { bus: "Z2" },
			},
		],
		series: {},
		values: {
			generators: { p_max_pu: { G2: new Float64Array([0.9, 0.9, 0.9]) } },
		},
	});

	// Act
	await open();

	// Assert
	await waitFor(() => expect(cell(0, "G2")).toHaveTextContent("0.9"));
	const columns = [
		...document.querySelectorAll('[role="columnheader"][col-id]'),
	].map((header) => header.getAttribute("col-id"));
	expect(columns.filter((id) => id?.startsWith("c:G2"))).toEqual(["c:G2"]);
});

test("a draft resting on another version takes no write from the page", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v6",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	await open();

	// Act
	await typeInto(user, 1, "G2", "0.5");

	// Assert
	expect(await storedCells()).toEqual({
		generators: { p_max_pu: { G2: { "0": "0.9" } } },
	});
	expect(cell(0, "G2")).toHaveTextContent("0.2");
});

test("typing over a removal gives a series of the static value in its place, and Undo brings the removal back", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { G3: true } } },
	});
	await renderWithRouter({ initialLocation: PAGE });

	await waitFor(() => expect(cell(2, "G2")).toHaveTextContent("0.8"));

	// Act
	await typeInto(user, 0, "G3", "0.3");

	// Assert
	const after = (await stored()) as {
		values?: Record<string, Record<string, Record<string, Float64Array>>>;
		series?: unknown;
		seriesRemoved?: unknown;
	};
	expect(Array.from(after.values?.generators?.p_max_pu?.G3 ?? [])).toEqual([
		0.4, 0.4, 0.4,
	]);
	expect(after.series).toEqual({
		generators: { p_max_pu: { G3: { "0": "0.3" } } },
	});
	expect(after).not.toHaveProperty("seriesRemoved");

	// Act
	await undo(user);

	// Assert
	expect(await stored()).toMatchObject({
		seriesRemoved: { generators: { p_max_pu: { G3: true } } },
	});
});

test("Clear and Fill down over a range with a static column leave that column alone", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await select(user, [0, "G1"], [2, "G2"]);

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await storedCells()).toEqual({
		generators: { p_max_pu: { G2: { "1": "0.2", "2": "0.2" } } },
	});

	// Act
	await user.keyboard("{Delete}");

	// Assert
	const after = (await stored()) as { values?: unknown; series?: unknown };
	expect(after.values).toBeUndefined();
	expect(after.series).toEqual({
		generators: { p_max_pu: { G2: { "0": "1", "1": "1", "2": "1" } } },
	});
});

test("Set over a range with a static column gives that column a series, as one Undo step", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	const dialog = await openSet(user, [0, "G1"], [2, "G2"]);
	expect(dialog).toHaveTextContent("the 6 selected cells");

	// Act
	await setTo(user, dialog, "0.7");

	// Assert
	const after = (await stored()) as { values?: unknown; series?: unknown };
	expect(plain(after.values)).toEqual({
		generators: { p_max_pu: { G1: [0.5, 0.5, 0.5] } },
	});
	const all = { "0": "0.7", "1": "0.7", "2": "0.7" };
	expect(after.series).toEqual({
		generators: { p_max_pu: { G1: all, G2: all } },
	});

	// Act
	await undo(user);

	// Assert
	expect(await stored()).toBeUndefined();
});

const arrangeNoStatic = (g1: Record<string, unknown> = {}) =>
	arrange({
		fields: {
			generators: [
				field("bus", { value_type: "string", required: true, rank: 1 }),
				field("p_max_pu", {
					group: "operation",
					unit: "p.u.",
					series: "optional",
					rank: 3,
				}),
			],
		},
		rows: {
			generators: [
				generator("G1", { bus: "Z1", ...g1 }),
				generator("G2", { bus: "Z1" }),
			],
		},
		series: { generators: { p_max_pu: { G2: 3 } } },
		timesteps: LABELS,
	});

async function openNoStatic(g1: Record<string, unknown> = {}, location = PAGE) {
	arrangeNoStatic(g1);
	await renderWithRouter({ initialLocation: location });
	await waitFor(() => expect(cell(2, "G2")).toHaveTextContent("0.8"));
}

test("Set selected cells is off over columns with no static value alone", async () => {
	// Arrange
	const user = userEvent.setup();
	await openNoStatic();
	await select(user, [0, "G1"], [1, "G1"]);

	// Act
	const menu = await rangeMenu(user, 1, "G1");

	// Assert
	expect(
		within(menu).getByRole("menuitem", { name: "Set selected cells…" }),
	).toHaveAttribute("aria-disabled", "true");
});

test("a paste past the last row writes what fits as one Undo step and says what it left out", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell(1, "G2"));

	// Act
	await user.paste("0.11\n0.12\n0.13");

	// Assert
	expect(await storedCells()).toEqual({
		generators: { p_max_pu: { G2: { "1": "0.11", "2": "0.12" } } },
	});
	expect(
		await screen.findByText("1 pasted cell past the grid's edge left out."),
	).toBeVisible();

	// Act
	await undo(user);

	// Assert
	expect(await stored()).toBeUndefined();
});

test("Revert across two columns is one Undo step", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {
			generators: { p_max_pu: { G2: { "0": "0.5" }, G3: { "1": "0.6" } } },
		},
	});
	await open();
	await select(user, [0, "G2"], [1, "G3"]);
	const menu = await rangeMenu(user, 1, "G3");
	await user.click(
		within(menu).getByRole("menuitem", { name: "Revert 2 cells" }),
	);
	expect(await stored()).toBeUndefined();

	// Act
	await undo(user);

	// Assert
	expect(await storedCells()).toEqual({
		generators: { p_max_pu: { G2: { "0": "0.5" }, G3: { "1": "0.6" } } },
	});
});

const DAYS = Array.from({ length: 48 }, (_, index) =>
	new Date(Date.UTC(2019, 0, 7) + index * 3_600_000)
		.toISOString()
		.slice(0, 16)
		.replace("T", " "),
);

test("Go to a bad cell outside the time window widens the window to show it", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: [generator("G2", { bus: "Z1" })] },
		series: { generators: { p_max_pu: { G2: 48 } } },
		timesteps: DAYS,
	});
	server.use(
		getGetNetworkSeriesMockHandler(() => ({
			version_id: "v7",
			timesteps: DAYS,
			series: { generators: { p_max_pu: { G2: DAYS.map(() => 0.2) } } },
		})),
	);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "x" } } } },
	});
	stubPlotRect(600, 280);
	await renderWithRouter({ initialLocation: PAGE });
	await waitFor(() => expect(cell(0, "G2")).toHaveTextContent("x"));
	await user.click(screen.getByRole("button", { name: /^Time window/ }));
	setWindow("2019-01-08T00:00", "2019-01-08T23:00");
	await user.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			within(screen.getByRole("grid", { name: "Values" })).queryByTestId(
				gridTestId.cell("0", "c:G2"),
			),
		).toBeNull(),
	);

	// Act
	await user.click(
		within(screen.getByRole("status", { name: /not a number/ })).getByRole(
			"button",
			{ name: "Go to" },
		),
	);

	// Assert
	await waitFor(() => expect(document.activeElement).toBe(cell(0, "G2")));
});

test("a component named timestep keeps its column apart from the timestep column", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: [generator("timestep", { bus: "Z1" })] },
		series: { generators: { p_max_pu: { timestep: 3 } } },
		timesteps: LABELS,
	});
	server.use(
		getGetNetworkSeriesMockHandler(() => ({
			version_id: "v7",
			timesteps: LABELS,
			series: { generators: { p_max_pu: { timestep: [0.2, 0.4, 0.8] } } },
		})),
	);
	await renderWithRouter({ initialLocation: PAGE });
	await waitFor(() => expect(cell(0, "timestep")).toHaveTextContent("0.2"));

	// Act
	await user.click(timestepCell(1));
	await user.keyboard("{Delete}");
	await user.paste("0.9");

	// Assert
	expect(await stored()).toBeUndefined();

	// Act
	await typeInto(user, 1, "timestep", "0.5");

	// Assert
	expect(await storedCells()).toEqual({
		generators: { p_max_pu: { timestep: { "1": "0.5" } } },
	});
});

test("Clear skips a column with no static value, and is off when none has one", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: {
			generators: [
				field("bus", { value_type: "string", required: true, rank: 1 }),
				field("p_max_pu", {
					group: "operation",
					unit: "p.u.",
					series: "optional",
					rank: 3,
				}),
			],
		},
		rows: { generators: [generator("G2", { bus: "Z1" })] },
		series: { generators: { p_max_pu: { G2: 3 } } },
		timesteps: LABELS,
	});
	await renderWithRouter({ initialLocation: PAGE });
	await waitFor(() => expect(cell(0, "G2")).toHaveTextContent("0.2"));
	await select(user, [0, "G2"], [1, "G2"]);

	// Act
	await user.keyboard("{Delete}");

	// Assert
	expect(await stored()).toBeUndefined();

	// Act
	const menu = await rangeMenu(user, 1, "G2");

	// Assert
	expect(
		within(menu).getByRole("menuitem", { name: /^Clear to the static value/ }),
	).toHaveAttribute("aria-disabled", "true");
});

test("Fill down is off over a range of static columns alone", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await select(user, [0, "G1"], [1, "G1"]);

	// Act
	const menu = await rangeMenu(user, 1, "G1");

	// Assert
	expect(
		within(menu).getByRole("menuitem", { name: /^Fill down/ }),
	).toHaveAttribute("aria-disabled", "true");
});

test("a paste the store refuses says so, not that it pasted", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v6",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
	});
	await open();
	await user.click(cell(1, "G2"));

	// Act
	await user.paste("0.11\n0.12\n0.13");

	// Assert
	expect(
		await screen.findByText(
			"The draft moved to another version, so the change was not made.",
		),
	).toBeVisible();
	expect(screen.queryByText(/^Pasted into/)).toBeNull();
});

test("Fill down from a blank top cell writes nothing below it", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: {
			generators: [
				field("bus", { value_type: "string", required: true, rank: 1 }),
				field("p_max_pu", {
					group: "operation",
					unit: "p.u.",
					series: "optional",
					rank: 3,
				}),
			],
		},
		rows: { generators: [generator("G2", { bus: "Z1" })] },
		timesteps: LABELS,
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "1": "0.4" } } } },
	});
	await renderWithRouter({ initialLocation: PAGE });
	await waitFor(() => expect(cell(1, "G2")).toHaveTextContent("0.4"));
	await select(user, [0, "G2"], [2, "G2"]);

	// Act
	await user.keyboard("{Control>}d{/Control}");

	// Assert
	expect(await storedCells()).toEqual({
		generators: { p_max_pu: { G2: { "1": "0.4" } } },
	});
});

test("a series a write starts takes the static value as the write lands, not as the editor opened", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.dblClick(cell(1, "G1"));
	const input = await screen.findByRole("textbox", {
		name: `p_max_pu of G1 at ${LABELS[1]}`,
	});
	storeElsewhere(
		{
			entries: [
				{
					op: "update",
					type: "generators",
					name: "G1",
					patch: { p_max_pu: 0.7 },
					before: { p_max_pu: 0.5 },
				},
			],
		},
		true,
	);
	await waitFor(() => expect(cell(0, "G1")).toHaveTextContent("0.7"));

	// Act
	await user.clear(input);
	await user.type(input, "0.42{Enter}");

	// Assert
	const after = (await stored()) as { values?: unknown };
	expect(plain(after.values)).toEqual({
		generators: { p_max_pu: { G1: [0.7, 0.7, 0.7] } },
	});
});

test("a paste across a static column and a held one gives the static one its series, and lands in both as one Undo step", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell(0, "G1"));

	// Act
	await user.paste("0.11\t0.21");

	// Assert
	const after = (await stored()) as { values?: unknown; series?: unknown };
	expect(plain(after.values)).toEqual({
		generators: { p_max_pu: { G1: [0.5, 0.5, 0.5] } },
	});
	expect(after.series).toEqual({
		generators: {
			p_max_pu: { G1: { "0": "0.11" }, G2: { "0": "0.21" } },
		},
	});
	await waitFor(() => expect(cell(0, "G1")).toHaveTextContent("0.11"));
	expect(cell(0, "G2")).toHaveTextContent("0.21");

	// Act
	await undo(user);

	// Assert
	expect(await stored()).toBeUndefined();
});

test("pasted cells that fall on a column with no static value are counted as left out", async () => {
	// Arrange
	const user = userEvent.setup();
	await openNoStatic();
	await user.click(cell(0, "G1"));

	// Act
	await user.paste("0.11\t0.21");

	// Assert
	expect(await storedCells()).toEqual({
		generators: { p_max_pu: { G2: { "0": "0.21" } } },
	});
	expect(
		await screen.findByText(
			"1 pasted cell on a column with no static value left out.",
		),
	).toBeVisible();
});

test("Set selected cells writes a value the opening showed, once another tab changed it", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.click(cell(1, "G2"));
	const menu = await rangeMenu(user, 1, "G2");
	await user.click(
		within(menu).getByRole("menuitem", { name: "Set selected cells…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Set selected cells",
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "1": "0.9" } } } },
		stamp: "another-tab",
	});
	const otherTab = new BroadcastChannel("conductor.drafts");
	otherTab.postMessage(KEY);
	otherTab.close();
	await waitFor(() => expect(cell(1, "G2")).toHaveTextContent("0.9"));

	// Act
	await user.type(
		within(dialog).getByRole("textbox", { name: "p_max_pu" }),
		"0.4",
	);
	await user.click(within(dialog).getByRole("button", { name: "Set" }));

	// Assert
	expect(await storedCells()).toEqual({
		generators: { p_max_pu: { G2: { "1": "0.4" } } },
	});
});

const G4 = {
	op: "create",
	type: "generators",
	name: "G4",
	id: "g4",
	body: { bus: "Z1" },
};

function storeG4(id = "g4") {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [{ ...G4, id }],
		series: {},
		values: {
			generators: { p_max_pu: { G4: new Float64Array([0.3, 0.3, 0.3]) } },
		},
	});
}

test("Set selected cells opened on a created component writes nothing once another tab replaces that create", async () => {
	// Arrange
	const user = userEvent.setup();
	storeG4();
	await open();
	await select(user, [0, "G4"], [1, "G4"]);
	const menu = await rangeMenu(user, 1, "G4");
	await user.click(
		within(menu).getByRole("menuitem", { name: "Set selected cells…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Set selected cells",
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [{ ...G4, id: "g4-again" }],
		series: {},
		values: {
			generators: { p_max_pu: { G4: new Float64Array([0.6, 0.6, 0.6]) } },
		},
		stamp: "another-tab",
	});
	const otherTab = new BroadcastChannel("conductor.drafts");
	otherTab.postMessage(KEY);
	otherTab.close();
	await waitFor(() => expect(cell(0, "G4")).toHaveTextContent("0.6"));

	// Act
	await user.type(
		within(dialog).getByRole("textbox", { name: "p_max_pu" }),
		"0.7",
	);
	await user.click(within(dialog).getByRole("button", { name: "Set" }));

	// Assert
	expect(await storedCells()).toEqual({});
});

test("a paste onto a create another tab took away says so once the draft refuses it", async () => {
	// Arrange
	const user = userEvent.setup();
	storeG4();
	await open();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		stamp: "another-tab",
	});
	await user.click(cell(0, "G4"));

	// Act
	await user.paste("0.11\n0.12\n0.13\n0.14");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(screen.queryByText(/^Pasted into/)).toBeNull();
});

test("a paste over another tab's whole series it has not heard of writes nothing, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: { p_max_pu: { G2: new Float64Array([0.9, 0.9, 0.9]) } },
		},
		stamp: "another-tab",
	});
	await user.click(cell(0, "G2"));

	// Act
	await user.paste("0.2\n0.5");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(await storedCells()).toEqual({});
});

test("Revert puts the saved values back under a whole series the draft replaces", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: { p_max_pu: { G2: new Float64Array([0.5, 0.5, 0.5]) } },
		},
	});
	await renderWithRouter({ initialLocation: PAGE });
	await waitFor(() => expect(cell(0, "G2")).toHaveTextContent("0.5"));
	await select(user, [0, "G2"], [1, "G2"]);
	const menu = await rangeMenu(user, 1, "G2");

	// Act
	await user.click(
		within(menu).getByRole("menuitem", { name: "Revert 2 cells" }),
	);

	// Assert
	const after = (await stored()) as {
		values?: Record<string, Record<string, Record<string, Float64Array>>>;
	};
	expect(Array.from(after.values?.generators?.p_max_pu?.G2 ?? [])).toEqual([
		0.2, 0.4, 0.5,
	]);
});

test("a component with no static value keeps a read-only column", async () => {
	// Arrange
	const user = userEvent.setup();
	await openNoStatic();

	// Act
	await user.dblClick(cell(1, "G1"));

	// Assert
	expect(screen.queryByRole("textbox", { name: /^p_max_pu of G1/ })).toBeNull();
	expect(screen.queryAllByTitle(/^Type or paste/)).toEqual([]);
	expect(await stored()).toBeUndefined();
});

function storeElsewhere(record: Record<string, unknown>, broadcast = false) {
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		stamp: "another-tab",
		...record,
	});
	if (!broadcast) return;
	const otherTab = new BroadcastChannel("conductor.drafts");
	otherTab.postMessage(KEY);
	otherTab.close();
}

async function openSet(
	user: ReturnType<typeof userEvent.setup>,
	from: [number, string],
	to: [number, string],
) {
	await select(user, from, to);
	const menu = await rangeMenu(user, ...to);
	await user.click(
		within(menu).getByRole("menuitem", { name: "Set selected cells…" }),
	);
	return screen.findByRole("dialog", { name: "Set selected cells" });
}

async function setTo(
	user: ReturnType<typeof userEvent.setup>,
	dialog: HTMLElement,
	text: string,
) {
	await user.type(
		within(dialog).getByRole("textbox", { name: "p_max_pu" }),
		text,
	);
	await user.click(within(dialog).getByRole("button", { name: "Set" }));
}

// A whole series read back from storage is another realm's Float64Array.
const plain = (value: unknown) =>
	value === undefined
		? undefined
		: JSON.parse(
				JSON.stringify(value, (_, each) =>
					ArrayBuffer.isView(each) ? Array.from(each as Float64Array) : each,
				),
			);

const inRange = (step: number, component: string) =>
	cell(step, component).classList.contains("data-grid-range");

test("Set selected cells writes onto a series another tab gave a static component while the dialog was open", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	const dialog = await openSet(user, [1, "G1"], [1, "G2"]);
	storeElsewhere(
		{
			values: {
				generators: { p_max_pu: { G1: new Float64Array([0.9, 0.9, 0.9]) } },
			},
		},
		true,
	);
	await waitFor(() => expect(cell(1, "G1")).toHaveTextContent("0.9"));

	// Act
	await setTo(user, dialog, "0.7");

	// Assert
	const after = (await stored()) as { values?: unknown; series?: unknown };
	expect(plain(after.values)).toEqual({
		generators: { p_max_pu: { G1: [0.9, 0.9, 0.9] } },
	});
	expect(after.series).toEqual({
		generators: { p_max_pu: { G1: { "1": "0.7" }, G2: { "1": "0.7" } } },
	});
});

test.each([true, false])(
	"Set selected cells writes nothing once another tab clears the static value it was opened over (broadcast: %s)",
	async (broadcast) => {
		// Arrange
		const user = userEvent.setup();
		await openNoStatic({ p_max_pu: 0.5 });
		const dialog = await openSet(user, [1, "G1"], [1, "G2"]);
		storeElsewhere(
			{
				entries: [
					{
						op: "update",
						type: "generators",
						name: "G1",
						patch: { p_max_pu: null },
						before: { p_max_pu: 0.5 },
					},
				],
			},
			broadcast,
		);
		if (broadcast) {
			await waitFor(() => expect(cell(1, "G1")).toHaveTextContent(/^$/));
		}

		// Act
		await setTo(user, dialog, "0.7");

		// Assert
		expect(
			await screen.findByText(
				broadcast
					? "Another tab cleared the static value this change started from, so it was not made."
					: "Another tab changed this draft, so your change was not stored.",
			),
		).toBeVisible();
		expect(((await stored()) as { series?: unknown }).series).toEqual({});
	},
);

test("Set selected cells writes nothing once another tab clears a static value and after the board remounts under an open Set dialog", async () => {
	// Arrange
	const user = userEvent.setup();
	await openNoStatic(
		{ p_max_pu: 0.5 },
		`${PAGE}&filter=${encodeURIComponent('{"bus":["Z1"]}')}`,
	);
	const dialog = await openSet(user, [1, "G1"], [1, "G2"]);
	storeElsewhere(
		{
			entries: [
				{
					op: "update",
					type: "generators",
					name: "G1",
					patch: { bus: "Z2", p_max_pu: null },
					before: { bus: "Z1", p_max_pu: 0.5 },
				},
			],
		},
		true,
	);
	await waitFor(() => expect(() => cell(1, "G1")).toThrow());

	// Act
	await setTo(user, dialog, "0.7");

	// Assert
	expect(
		await screen.findByText(
			"Another tab cleared the static value this change started from, so it was not made.",
		),
	).toBeVisible();
	expect(((await stored()) as { series?: unknown }).series).toEqual({});
});

test("Set selected cells writes nothing once another tab removes a series it was opened on", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	const dialog = await openSet(user, [1, "G2"], [1, "G3"]);
	storeElsewhere({
		seriesRemoved: { generators: { p_max_pu: { G2: true } } },
	});

	// Act
	await setTo(user, dialog, "0.5");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	const after = (await stored()) as {
		series?: unknown;
		seriesRemoved?: unknown;
	};
	expect(after.series).toEqual({});
	expect(after.seriesRemoved).toEqual({
		generators: { p_max_pu: { G2: true } },
	});
});

test.each([
	[
		"a whole series",
		{
			values: {
				generators: { p_max_pu: { G1: new Float64Array([0.9, 0.9, 0.9]) } },
			},
		},
	],
	["cells", { series: { generators: { p_max_pu: { G1: { "0": "0.9" } } } } }],
])(
	"typing into a static column over %s another tab gave the component, unheard of, writes nothing and says so",
	async (_, record) => {
		// Arrange
		const user = userEvent.setup();
		await open();
		storeElsewhere(record);

		// Act
		await typeInto(user, 1, "G1", "0.25");

		// Assert
		expect(
			await screen.findByText(
				"Another tab changed this draft, so your change was not stored.",
			),
		).toBeVisible();
		const after = (await stored()) as Record<string, unknown>;
		expect(plain(after.values)).toEqual(
			"values" in record ? plain(record.values) : undefined,
		);
		expect(after.series).toEqual("series" in record ? record.series : {});
	},
);

test("a paste over another tab's series it has not heard of writes nothing, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	storeElsewhere({
		values: {
			generators: { p_max_pu: { G2: new Float64Array([0.9, 0.9, 0.9]) } },
		},
	});
	await user.click(cell(0, "G2"));

	// Act
	await user.paste("0.2\n0.4");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(await storedCells()).toEqual({});
});

test("a paste over another tab's draft on another version says the draft moved, before this tab reads it", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	storeElsewhere({ baseVersion: "v6" });
	await user.click(cell(0, "G2"));

	// Act
	await user.paste("0.11\n0.12");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
});

const EDITED = {
	baseVersion: "v7",
	entries: [],
	series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
};

test.each<
	[string, (user: ReturnType<typeof userEvent.setup>) => Promise<void>]
>([
	["a typed cell", (user) => typeInto(user, 1, "G3", "0.5")],
	[
		"Set selected cells",
		async (user) =>
			setTo(user, await openSet(user, [1, "G3"], [1, "G3"]), "0.5"),
	],
	[
		"Clear to the static value",
		async (user) => {
			await select(user, [0, "G3"], [1, "G3"]);
			const menu = await rangeMenu(user, 1, "G3");
			await user.click(
				within(menu).getByRole("menuitem", {
					name: /^Clear to the static value/,
				}),
			);
		},
	],
	[
		"Fill down",
		async (user) => {
			await select(user, [0, "G3"], [1, "G3"]);
			const menu = await rangeMenu(user, 1, "G3");
			await user.click(
				within(menu).getByRole("menuitem", { name: /^Fill down/ }),
			);
		},
	],
	[
		"Revert",
		async (user) => {
			await user.click(cell(0, "G2"));
			const menu = await rangeMenu(user, 0, "G2");
			await user.click(
				within(menu).getByRole("menuitem", { name: "Revert 1 cell" }),
			);
		},
	],
	["Typing into a static column", (user) => typeInto(user, 1, "G1", "0.25")],
])(
	"%s another version's draft refuses says the draft moved",
	async (_, act) => {
		// Arrange
		const user = userEvent.setup();
		storeInIndexedDb("conductor", DRAFT_STORE, KEY, EDITED);
		await open();
		await waitFor(() => expect(cell(0, "G2")).toHaveTextContent("0.9"));
		storeElsewhere({ ...EDITED, baseVersion: "v6" });

		// Act
		await act(user);

		// Assert
		expect(
			await screen.findByText(
				"Another tab changed this draft, so your change was not stored.",
			),
		).toBeVisible();
	},
);

test("Set selected cells writes nothing once another tab takes back a series the draft added", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: { p_max_pu: { G1: new Float64Array([0.6, 0.6, 0.6]) } },
		},
	});
	await open();
	await waitFor(() => expect(cell(1, "G1")).toHaveTextContent("0.6"));
	const dialog = await openSet(user, [1, "G1"], [1, "G2"]);
	storeElsewhere({});

	// Act
	await setTo(user, dialog, "0.7");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	const after = (await stored()) as Record<string, unknown>;
	expect(after.series).toEqual({});
	expect(after.values).toBeUndefined();
});

test("typing into a removed column over another tab's unheard restore writes nothing and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { G3: true } } },
	});
	await renderWithRouter({ initialLocation: PAGE });
	await waitFor(() => expect(cell(2, "G2")).toHaveTextContent("0.8"));
	storeElsewhere({});

	// Act
	await typeInto(user, 1, "G3", "0.25");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	const after = (await stored()) as Record<string, unknown>;
	expect(after.values).toBeUndefined();
	expect(after.seriesRemoved).toBeUndefined();
	expect(after.series).toEqual({});
});

test("Set selected cells stays open through another tab's removal, and then writes nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	const dialog = await openSet(user, [1, "G2"], [1, "G3"]);
	storeElsewhere(
		{ seriesRemoved: { generators: { p_max_pu: { G2: true } } } },
		true,
	);
	await waitFor(() => expect(cell(1, "G2")).not.toHaveTextContent("0.4"));
	expect(dialog).toBeInTheDocument();

	// Act
	await setTo(user, dialog, "0.5");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed which components hold a series, so the change was not made.",
		),
	).toBeVisible();
	expect(await storedCells()).toEqual({});
});

test("a paste on a draft of the same version on other timesteps says the timesteps changed", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G3: { "1": "0.9" } } } },
		seriesBaseAxis: {
			count: 3,
			first: "2030-01-01 00:00",
			last: "2030-01-01 02:00",
			digest: "x",
		},
	});
	await open();
	await user.click(cell(0, "G2"));

	// Act
	await user.paste("0.11\n0.12");

	// Assert
	expect(
		await screen.findByText(
			"The draft's timesteps changed, so the change was not made.",
		),
	).toBeVisible();
	expect(inRange(1, "G2")).toBe(false);
});

test("a paste only on columns with no static value says what it left out", async () => {
	// Arrange
	const user = userEvent.setup();
	await openNoStatic();
	await user.click(cell(0, "G1"));

	// Act
	await user.paste("0.11");

	// Assert
	expect(
		await screen.findByText(
			"1 pasted cell on a column with no static value left out.",
		),
	).toBeVisible();
	expect(screen.queryByText(/^Pasted into/)).toBeNull();
});

test("a typed value lands on a component a create with no id makes", async () => {
	// Arrange
	const user = userEvent.setup();
	const { id: _, ...withoutId } = G4;
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [withoutId],
		series: {},
		values: {
			generators: { p_max_pu: { G4: new Float64Array([0.3, 0.3, 0.3]) } },
		},
	});
	await open();
	await waitFor(() => expect(cell(1, "G4")).toHaveTextContent("0.3"));

	// Act
	await typeInto(user, 1, "G4", "0.5");

	// Assert
	expect(await storedCells()).toEqual({
		generators: { p_max_pu: { G4: { "1": "0.5" } } },
	});
});

test("another tab's change under an open editor does not commit the editor's text", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await user.dblClick(cell(1, "G2"));
	const input = await screen.findByRole("textbox", {
		name: `p_max_pu of G2 at ${LABELS[1]}`,
	});
	await user.clear(input);
	await user.type(input, "0.5");

	// Act
	storeElsewhere(
		{
			series: {
				generators: { p_max_pu: { G2: { "1": "0.9" }, G3: { "2": "0.95" } } },
			},
		},
		true,
	);
	await waitFor(() => expect(cell(2, "G3")).toHaveTextContent("0.95"));

	// Assert
	expect(input).toBeInTheDocument();
	expect(await storedCells()).toEqual({
		generators: { p_max_pu: { G2: { "1": "0.9" }, G3: { "2": "0.95" } } },
	});
});

const ADDED = {
	baseVersion: "v7",
	entries: [],
	series: {},
	values: {
		generators: { p_max_pu: { G1: new Float64Array([0.6, 0.6, 0.6]) } },
	},
};

test.each<
	[string, (user: ReturnType<typeof userEvent.setup>) => Promise<void>]
>([
	[
		"a paste",
		async (user) => {
			await user.click(cell(0, "G1"));
			await user.paste("0.11\n0.12");
		},
	],
	["a typed value", (user) => typeInto(user, 1, "G1", "0.5")],
])(
	"%s writes nothing once another tab takes back the series the draft added",
	async (_, act) => {
		// Arrange
		const user = userEvent.setup();
		storeInIndexedDb("conductor", DRAFT_STORE, KEY, ADDED);
		await open();
		await waitFor(() => expect(cell(1, "G1")).toHaveTextContent("0.6"));
		storeElsewhere({});

		// Act
		await act(user);

		// Assert
		expect(
			await screen.findByText(
				"Another tab changed this draft, so your change was not stored.",
			),
		).toBeVisible();
		const after = (await stored()) as Record<string, unknown>;
		expect(after.series).toEqual({});
		expect(after.values).toBeUndefined();
	},
);

test.each([
	[
		"renames",
		{
			entries: [
				{ op: "create", type: "generators", name: "G5", body: { bus: "Z1" } },
			],
			values: {
				generators: { p_max_pu: { G5: new Float64Array([0.3, 0.3, 0.3]) } },
			},
		},
	],
	["discards", {}],
])(
	"a typed value on a create with no id another tab %s writes nothing",
	async (_, theirs) => {
		// Arrange
		const user = userEvent.setup();
		const { id: _id, ...withoutId } = G4;
		storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
			baseVersion: "v7",
			entries: [withoutId],
			series: {},
			values: {
				generators: { p_max_pu: { G4: new Float64Array([0.3, 0.3, 0.3]) } },
			},
		});
		await open();
		await waitFor(() => expect(cell(1, "G4")).toHaveTextContent("0.3"));
		storeElsewhere(theirs);

		// Act
		await typeInto(user, 1, "G4", "0.5");

		// Assert
		expect(
			await screen.findByText(
				"Another tab changed this draft, so your change was not stored.",
			),
		).toBeVisible();
		expect(await storedCells()).toEqual({});
	},
);

test("Set selected cells writes under the new name of a create another tab renames while it is open", async () => {
	// Arrange
	const user = userEvent.setup();
	storeG4();
	await open();
	const dialog = await openSet(user, [1, "G3"], [1, "G4"]);
	storeElsewhere(
		{
			entries: [{ ...G4, name: "G4b" }],
			values: {
				generators: { p_max_pu: { G4b: new Float64Array([0.3, 0.3, 0.3]) } },
			},
		},
		true,
	);
	await screen.findByRole("columnheader", { name: /G4b/, hidden: true });

	// Act
	await setTo(user, dialog, "0.7");

	// Assert
	expect(await storedCells()).toEqual({
		generators: { p_max_pu: { G3: { "1": "0.7" }, G4b: { "1": "0.7" } } },
	});
});

test("Set selected cells under the series filter stays open when another tab's removal takes a column off the page", async () => {
	// Arrange
	const user = userEvent.setup();
	await open(`${PAGE}&series=with`);
	const dialog = await openSet(user, [1, "G2"], [1, "G3"]);
	storeElsewhere(
		{ seriesRemoved: { generators: { p_max_pu: { G2: true } } } },
		true,
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("columnheader", { name: /^G2/, hidden: true }),
		).toBeNull(),
	);
	expect(dialog).toBeInTheDocument();

	// Act
	await setTo(user, dialog, "0.5");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed which components hold a series, so the change was not made.",
		),
	).toBeVisible();
	expect(await storedCells()).toEqual({});
});

test("a series another tab brings back waits for its values rather than showing its static value", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { G2: true } } },
	});
	server.use(
		getGetNetworkSeriesMockHandler(async ({ request }) => {
			const url = new URL(request.url);
			if (url.searchParams.getAll("component").includes("G2"))
				await delay("infinite");
			return answer(url);
		}),
	);
	await renderWithRouter({ initialLocation: PAGE });
	await screen.findAllByTitle("Type or paste to give G2 a series.");

	// Act
	storeElsewhere({}, true);

	// Assert
	expect(await screen.findByText("2 series")).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByRole("grid", { name: "Values" })).toBeNull(),
	);
	expect(screen.queryAllByTitle(/^Type or paste/)).toEqual([]);
});

test("the problems banner shows when the only cells that are not numbers are in other series", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { marginal_cost: { G2: { "0": "x" } } } },
	});

	// Act
	await open();

	// Assert
	expect(await screen.findByText("1 cell is not a number")).toBeVisible();
	expect(
		screen.getByText(/1 cell in other series of the draft\./),
	).toBeVisible();
});

test("Fill down copies a top cell typed empty", async () => {
	// Arrange
	const user = userEvent.setup();
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "" } } } },
	});
	await open();
	await select(user, [0, "G2"], [1, "G2"]);
	const menu = await rangeMenu(user, 1, "G2");

	// Act
	await user.click(within(menu).getByRole("menuitem", { name: /^Fill down/ }));

	// Assert
	await waitFor(async () =>
		expect(await storedCells()).toEqual({
			generators: { p_max_pu: { G2: { "0": "", "1": "" } } },
		}),
	);
});

test("Set selected cells opened before the page moved to another version writes nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	const { queryClient } = await renderWithRouter({ initialLocation: PAGE });
	await waitFor(() => expect(cell(2, "G3")).toHaveTextContent("0.6"));
	const dialog = await openSet(user, [1, "G2"], [1, "G3"]);
	let moved = false;
	server.use(
		getListComponentsMockHandler(() => ({
			version_id: "v8",
			items: [
				generator("G1", { bus: "Z1", p_max_pu: 0.5 }),
				generator("G2", { bus: "Z1" }),
				generator("G3", { bus: "Z2", p_max_pu: 0.4 }),
			],
			total: 3,
			limit: null,
			offset: 0,
		})),
		getGetNetworkSeriesIndexMockHandler(() => ({
			version_id: "v8",
			series: { generators: { p_max_pu: { G2: 3, G3: 3 } } },
		})),
		getGetNetworkSeriesMockHandler(({ request }) => {
			const url = new URL(request.url);
			if (url.searchParams.get("version") === "v8") moved = true;
			return answer(url);
		}),
	);
	await act(async () => queryClient.invalidateQueries());
	await waitFor(() => expect(moved).toBe(true));
	await waitFor(() => expect(cell(2, "G3")).toHaveTextContent("0.6"));
	expect(dialog).toBeInTheDocument();

	// Act
	await setTo(user, dialog, "0.5");

	// Assert
	expect(
		await screen.findByText(
			"The draft moved to another version, so the change was not made.",
		),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
});

test("a paste over another tab's change to the static value it has not heard of writes nothing, and says so", async () => {
	// Arrange
	const user = userEvent.setup();
	const cells = { generators: { p_max_pu: { G1: { "0": "0.9" } } } };
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: cells,
	});
	await open();
	await waitFor(() => expect(cell(1, "G1")).toHaveTextContent("0.5"));
	storeElsewhere({
		entries: [
			{
				op: "update",
				type: "generators",
				name: "G1",
				patch: { p_max_pu: 0.7 },
				before: { p_max_pu: 0.5 },
			},
		],
		series: cells,
	});
	await user.click(cell(1, "G1"));

	// Act
	await user.paste("0.5");

	// Assert
	expect(
		await screen.findByText(
			"Another tab changed this draft, so your change was not stored.",
		),
	).toBeVisible();
	expect(await storedCells()).toEqual(cells);
});

test("a whole series the draft puts in place shows each step it changes as an edit", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: { p_max_pu: { G2: new Float64Array([0.2, 0.5, 0.8]) } },
		},
	});

	// Act
	await renderWithRouter({ initialLocation: PAGE });
	await waitFor(() => expect(cell(1, "G2")).toHaveTextContent("0.5"));

	// Assert
	expect(
		within(cell(1, "G2")).getByText("Edited in your draft"),
	).toBeInTheDocument();
	expect(cell(1, "G2")).toHaveClass("bg-warning/15");
	expect(within(cell(0, "G2")).queryByText("Edited in your draft")).toBeNull();
});

test("a draft on another version leaves the saved values, though its axis is the page's", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v6",
		entries: [],
		series: { generators: { p_max_pu: { G2: { "0": "0.9" } } } },
		seriesBaseAxis: axisFingerprint(LABELS),
	});

	// Act
	await open();

	// Assert
	expect(cell(0, "G2")).toHaveTextContent("0.2");
});

test("the page edits nothing while the network has moved past the version it shows", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [
				generator("G1", { bus: "Z1", p_max_pu: 0.5 }),
				generator("G2", { bus: "Z1" }),
				generator("G3", { bus: "Z2", p_max_pu: 0.4 }),
			],
		},
		series: { generators: { p_max_pu: { G2: 3, G3: 3 } } },
		timesteps: LABELS,
		currentVersion: "v8",
	});

	// Act
	await open();

	// Assert
	expect(screen.queryAllByTitle(/^Type or paste/)).toEqual([]);
});

test("a cell editor opened before the page moved to another version commits nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	const { queryClient } = await renderWithRouter({ initialLocation: PAGE });
	await waitFor(() => expect(cell(2, "G3")).toHaveTextContent("0.6"));
	await user.dblClick(cell(1, "G2"));
	const input = await screen.findByRole("textbox", {
		name: `p_max_pu of G2 at ${LABELS[1]}`,
	});
	await user.clear(input);
	await user.type(input, "0.5");
	let moved = false;
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [
				generator("G1", { bus: "Z1", p_max_pu: 0.5 }),
				generator("G2", { bus: "Z1" }),
				generator("G3", { bus: "Z2", p_max_pu: 0.4 }),
			],
		},
		series: { generators: { p_max_pu: { G2: 3, G3: 3 } } },
		timesteps: LABELS,
		currentVersion: "v8",
	});
	server.use(
		getListComponentsMockHandler(() => ({
			version_id: "v8",
			items: [
				generator("G1", { bus: "Z1", p_max_pu: 0.5 }),
				generator("G2", { bus: "Z1" }),
				generator("G3", { bus: "Z2", p_max_pu: 0.4 }),
			],
			total: 3,
			limit: null,
			offset: 0,
		})),
		getGetNetworkSeriesIndexMockHandler(() => ({
			version_id: "v8",
			series: { generators: { p_max_pu: { G2: 3, G3: 3 } } },
		})),
		getGetNetworkSeriesMockHandler(({ request }) => {
			const url = new URL(request.url);
			if (url.searchParams.get("version") === "v8") moved = true;
			return answer(url);
		}),
	);
	await act(async () => queryClient.invalidateQueries());
	await waitFor(() => expect(moved).toBe(true));

	// Act
	if (input.isConnected) await user.keyboard("{Enter}");

	// Assert
	expect(
		await screen.findByText(
			"The draft moved to another version, so the change was not made.",
		),
	).toBeVisible();
	expect(await stored()).toBeUndefined();
});
