import { getListComponentsQueryKey } from "@tz-ps-conductor/sdk/generated/components/components";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	ComponentOutputs,
	DerivedValueResults,
	FieldDescription,
	FrameworkMeasures,
	MeasureQuery,
	RunMeasures,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkDerivedValueResultsMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getQueryRunMeasuresMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse } from "msw";
import {
	afterEach,
	beforeEach,
	expect,
	onTestFinished,
	test,
	vi,
} from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { useSavedViews } from "@/features/components/use-saved-views";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
import { arrange, field, NETWORK, PYPSA } from "@/test/components";
import { storeInIndexedDb } from "@/test/indexed-db";
import { mapHandlers, networkMap } from "@/test/network-map";
import {
	act,
	cleanup,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("carrier", { value_type: "string", rank: 2 }),
	field("p_nom", { group: "capacity", default: 0, rank: 3 }),
	field("marginal_cost", { group: "costs", default: 0, rank: 4 }),
	field("efficiency", { group: "operation", default: 1 }),
	field("min_up_time", { group: "unit_commitment", default: 0 }),
	field("p_max_pu", { group: "operation", default: 1, series: "optional" }),
	field("p_nom_opt", {
		group: "capacity",
		default: 0,
		rank: 1,
		pairedInput: "p_nom",
	}),
	field("p", { group: "operation", pairedInput: null }),
];

const generator = (name: string, body: Record<string, unknown> = {}) =>
	({
		component_type: "Generator",
		name,
		bus: "Z1",
		carrier: "gas",
		p_nom: 100,
		...body,
	}) as ComponentBody;

const ROWS = [generator("G1", { efficiency: 0.5 }), generator("G2")];

const SOLVED: ComponentOutputs = {
	status: "succeeded",
	values: { G1: { p_nom_opt: 120 }, G2: { p_nom_opt: 100 } },
	series: { G1: { p: 24 } },
};

const NOT_SOLVED: ComponentOutputs = {
	status: "not_run",
	values: {},
	series: {},
};

const MEASURES: FrameworkMeasures = {
	measures: [
		{
			name: "curtailment",
			arguments: [],
			description: "",
			unit: "MWh",
			dimensions: ["components"],
			component_types: ["Generator"],
		},
	],
	built_ins: [],
};

const runMeasures = (names: readonly string[]): RunMeasures => ({
	run_id: "run-1",
	timesteps: [],
	group_by: ["component_type", "component"],
	measures: names.map((name) => ({
		name,
		unit: "MWh",
		dimensions: ["components"],
		rows: [
			{
				group: { component_type: "Generator", component: "G1" },
				total: 5,
				values: null,
			},
			{
				group: { component_type: "Generator", component: "G2" },
				total: 7,
				values: null,
			},
		],
	})),
	measures_computing: [],
	measures_unavailable: [],
});

const WIND_SHARE: DerivedValueResults = {
	version_id: "v7",
	authoring_run_id: "run-1",
	timesteps: [],
	derived_values: [
		{
			name: "wind_share",
			expression: "x",
			unit: "%",
			description: "",
			value: {
				dimensions: ["components"],
				rows: [
					{
						component_type: "Generator",
						component: "G1",
						total: 0.6,
						values: null,
					},
					{
						component_type: "Generator",
						component: "G2",
						total: 0.4,
						values: null,
					},
				],
			},
			problem: null,
		},
	],
	measures_computing: [],
	measures_unavailable: [],
	is_live: false,
};

function arrangeNetwork(outputs: ComponentOutputs) {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		outputs: { generators: outputs },
		measures: MEASURES,
		derivedValues: [{ name: "wind_share", expression: "x", unit: "%" }],
		resultsRunId: "run-1",
	});
	server.use(
		...mapHandlers(({ request }) => ({
			...networkMap({
				buses: [{ name: "Z1", x: 10, y: 54 }],
				generators: [
					{ name: "G1", bus: "Z1", carrier: "gas", p_nom: 100 },
					{ name: "G2", bus: "Z1", carrier: "gas", p_nom: 100 },
				],
			}),
			version_id: new URL(request.url).searchParams.get("version") ?? "v7",
		})),
		getGetNetworkDerivedValueResultsMockHandler(WIND_SHARE),
		getQueryRunMeasuresMockHandler(async ({ request }) => {
			const body = (await request.json()) as MeasureQuery;
			return runMeasures(body.measures ?? []);
		}),
	);
}

afterEach(() => {
	vi.useRealTimers();
});

beforeEach(() => {
	localStorage.clear();
	arrangeNetwork(SOLVED);
});

const table = () => screen.getByRole("region", { name: "Component table" });

async function showGenerators(scope: HTMLElement = document.body) {
	await userEvent.click(within(scope).getByRole("button", { name: "Split" }));
	await userEvent.click(
		within(
			within(scope).getByRole("group", { name: "Component types" }),
		).getByRole("button", { name: /^Generators/ }),
	);
}

async function openTable(path = `${NETWORK}/map`) {
	const rendered = await renderWithRouter({ initialLocation: path });
	await screen.findByTestId("map");
	await showGenerators();
	await within(table()).findByTestId(gridTestId.cell("G1", "name"));
	return rendered;
}

async function openFullTable() {
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);
	const full = screen.getByRole("dialog", { name: "Map, full view" });
	await showGenerators(full);
	await within(full).findByTestId(gridTestId.cell("G1", "name"));
	return full;
}

async function openGrid() {
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("G1", "name"));
}

function leafColumns(within: HTMLElement = document.body) {
	return [...within.querySelectorAll('[role="columnheader"]')]
		.map((header) => header.getAttribute("col-id") ?? "")
		.filter(
			(id) =>
				id !== "" &&
				!id.startsWith("group:") &&
				!id.includes("ag-Grid-SelectionColumn"),
		);
}

const viewButton = (scope: HTMLElement = document.body) =>
	within(scope).getByRole("button", { name: /^Columns/ });

// jsdom gives every element an empty rect, so the resize handle's hit area takes each
// press in the split view; a menu that opens on press is opened by the keyboard.
async function openColumns(scope?: HTMLElement) {
	if (screen.queryByRole("dialog", { name: "Columns" }) === null) {
		viewButton(scope).focus();
		await userEvent.keyboard("{Enter}");
	}
	return within(await screen.findByRole("dialog", { name: "Columns" }));
}

async function openMenu(scope?: HTMLElement) {
	const columns = await openColumns(scope);
	columns.getByRole("button", { name: /^View/ }).focus();
	await userEvent.keyboard("{Enter}");
	return within(await screen.findByRole("menu"));
}

async function pick(view: RegExp, scope?: HTMLElement) {
	const menu = await openMenu(scope);
	await userEvent.click(menu.getByRole("menuitemcheckbox", { name: view }));
}

async function customise(scope?: HTMLElement) {
	await userEvent.click(
		(await openColumns(scope)).getByRole("checkbox", {
			name: "Show Min up time",
		}),
	);
}

async function saveCurrent(scope?: HTMLElement) {
	await userEvent.click(
		(await openColumns(scope)).getByRole("button", {
			name: "Save current columns as a view…",
		}),
	);
}

test.each([
	["Essential", /^Essential/],
	["Unit Commitment", /^Unit Commitment/],
	["Modified", /^Modified/],
	["Results", /^Results/],
	["Default", /^Default/],
])(
	"%s picked in the Map table shows the Components grid's columns for it, and is the grid's view",
	async (view, entry) => {
		// Arrange
		await openTable();
		if (view === "Default") await pick(/^Essential/, table());

		// Act
		await pick(entry, table());

		// Assert
		await waitFor(() =>
			expect(viewButton(table())).toHaveAccessibleName(`Columns: ${view}`),
		);
		const onMap = leafColumns(table());
		cleanup();
		await openGrid();
		await waitFor(() =>
			expect(viewButton()).toHaveAccessibleName(`Columns: ${view}`),
		);
		expect(leafColumns()).toEqual(onMap);
	},
);

test("after a solve, Results in the Map table shows each row's outputs", async () => {
	// Arrange
	await openTable();

	// Act
	await pick(/^Results/, table());

	// Assert
	const cell = (row: string) =>
		within(table()).getByTestId(gridTestId.cell(row, "p_nom_opt"));
	await waitFor(() => expect(cell("G1")).toHaveTextContent("120"));
	expect(cell("G2")).toHaveTextContent("100");
	expect(cell("G1")).toHaveClass("data-grid-output");
	expect(
		within(table()).getByTestId(gridTestId.cell("G1", "name")),
	).not.toHaveClass("data-grid-output");
});

test("after a solve, the Map table offers no statistic: no view, no column, no chooser group", async () => {
	// Arrange
	await openTable();

	// Act
	const menu = await openMenu(table());

	// Assert
	expect(
		menu.queryByRole("menuitemcheckbox", { name: /^Statistics/ }),
	).toBeNull();
	expect(leafColumns(table()).filter((id) => id.includes(":"))).toEqual([]);
	const columns = within(screen.getByRole("dialog", { name: "Columns" }));
	expect(columns.queryByText("Statistics")).toBeNull();
	expect(columns.queryByText("Your measures")).toBeNull();
});

test("a view picked on the Components grid is the Map table's view", async () => {
	// Arrange
	await openGrid();
	await pick(/^Results/);
	await waitFor(() =>
		expect(viewButton()).toHaveAccessibleName("Columns: Results"),
	);
	const onGrid = leafColumns();
	cleanup();

	// Act
	await openTable();

	// Assert
	await waitFor(() =>
		expect(viewButton(table())).toHaveAccessibleName("Columns: Results"),
	);
	expect(leafColumns(table())).toEqual(onGrid);
});

test("before a solve, Results in the Map table cannot be picked, and says a solve shows it", async () => {
	// Arrange
	arrangeNetwork(NOT_SOLVED);
	await openTable();

	// Act
	const menu = await openMenu(table());

	// Assert
	const item = menu.getByRole("menuitemcheckbox", { name: "Results" });
	expect(item).toHaveAttribute("aria-disabled", "true");
	expect(item).toHaveAccessibleDescription("Solve the network to see results.");
	expect(
		menu.queryByRole("menuitemcheckbox", { name: /^Statistics/ }),
	).toBeNull();
});

test("a view saved in the Map table is picked there again, and offered on the Components grid", async () => {
	// Arrange
	await openTable();
	await pick(/^Results/, table());
	await waitFor(() =>
		expect(viewButton(table())).toHaveAccessibleName("Columns: Results"),
	);
	await customise(table());
	const saved = leafColumns(table());
	await saveCurrent(table());
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save view" }),
	);
	await userEvent.type(dialog.getByRole("textbox", { name: "Name" }), "Mine");
	await userEvent.click(dialog.getByRole("button", { name: "Save" }));
	await pick(/^Essential/, table());

	// Act
	await pick(/^Mine/, table());

	// Assert
	await waitFor(() => expect(leafColumns(table())).toEqual(saved));
	cleanup();
	await openGrid();
	await pick(/^Essential/);
	await pick(/^Mine/);
	await waitFor(() => expect(leafColumns()).toEqual(saved));
});

test("in the Map's Full view the View menu opens inside it, and a saved view's toast is drawn inside it", async () => {
	// Arrange
	const full = await openFullTable();
	await customise(full);
	const menu = await openMenu(full);
	expect(full).toContainElement(
		menu.getByRole("menuitemcheckbox", { name: /^Default/ }),
	);
	await userEvent.keyboard("{Escape}");
	await saveCurrent(full);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save view" }),
	);
	await userEvent.type(dialog.getByRole("textbox", { name: "Name" }), "Mine");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save" }));

	// Assert
	expect(
		await within(full).findByRole("dialog", { name: "Saved view Mine" }),
	).toBeVisible();
});

test("Escape in the View menu in the Map's Full view closes the menu and keeps Full view", async () => {
	// Arrange
	const full = await openFullTable();
	await openMenu(full);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	await act(async () => new Promise((done) => setTimeout(done, 10)));
	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBeVisible();
});

test("Escape in the Save view dialog in the Map's Full view closes the dialog and keeps Full view", async () => {
	// Arrange
	const full = await openFullTable();
	await customise(full);
	await saveCurrent(full);
	const dialog = await screen.findByRole("dialog", { name: "Save view" });
	await userEvent.type(
		within(dialog).getByRole("textbox", { name: "Name" }),
		"Mine",
	);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Save view" })).toBeNull(),
	);
	await act(async () => new Promise((done) => setTimeout(done, 10)));
	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBeVisible();
});

async function saveAndDelete(scope: HTMLElement) {
	await customise(scope);
	await saveCurrent(scope);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save view" }),
	);
	await userEvent.type(dialog.getByRole("textbox", { name: "Name" }), "Mine");
	await userEvent.click(dialog.getByRole("button", { name: "Save" }));
	await screen.findByRole("dialog", { name: "Saved view Mine" });
	const menu = await openMenu(scope);
	await userEvent.click(menu.getByRole("menuitem", { name: "Delete Mine" }));
	return screen.findByRole("dialog", { name: "Deleted view Mine" });
}

test.each([
	["Split", false],
	["Full view", true],
])(
	"Undo after a saved view is deleted in the Map table, in %s, brings it back",
	async (_, inFull) => {
		// Arrange
		const scope = inFull ? await openFullTable() : (await openTable(), table());
		const deleted = await saveAndDelete(scope);
		if (inFull) expect(scope).toContainElement(deleted);
		const before = await openMenu(scope);
		expect(
			before.queryByRole("menuitemcheckbox", { name: /^Mine/ }),
		).toBeNull();
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

		// Act
		await userEvent.click(
			within(deleted).getByRole("button", { name: "Undo" }),
		);

		// Assert
		const menu = await openMenu(scope);
		expect(
			menu.getByRole("menuitemcheckbox", { name: /^Mine/ }),
		).toBeInTheDocument();
	},
);

test("with a series only the draft adds, Modified picked in the Map table is the grid's Modified, with the same columns", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: { p_max_pu: { G2: new Float64Array(24).fill(0.5) } },
		},
	});
	await openTable();

	// Act
	await pick(/^Modified/, table());

	// Assert
	await waitFor(() =>
		expect(viewButton(table())).toHaveAccessibleName("Columns: Modified"),
	);
	const onMap = leafColumns(table());
	expect(onMap).toContain("p_max_pu");
	cleanup();
	await openGrid();
	await waitFor(() =>
		expect(viewButton()).toHaveAccessibleName("Columns: Modified"),
	);
	expect(leafColumns()).toEqual(onMap);
});

test("on an earlier version, the View menu waits for the framework's types", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	server.use(
		getListFrameworkComponentTypesMockHandler(async () => {
			await held;
			return { items: PYPSA };
		}),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v6/map`,
	});
	await screen.findByTestId("map");

	// Act
	await showGenerators();
	await waitFor(() =>
		expect(
			queryClient
				.getQueriesData({
					queryKey: getListComponentsQueryKey("gb", "zonal", "generators"),
				})
				.some(([, data]) => data !== undefined),
		).toBe(true),
	);
	await act(async () => new Promise((done) => setTimeout(done, 50)));

	// Assert
	const columns = await openColumns(table());
	expect(columns.getByRole("button", { name: /^View/ })).toBeDisabled();
	await act(async () => release());
	await waitFor(() =>
		expect(columns.getByRole("button", { name: /^View/ })).toBeEnabled(),
	);
});

test("on an earlier version, a saved view that names statistics is kept until the framework's types are read, then rewritten", async () => {
	// Arrange
	const toNode = (type: string) => ({
		kind: "component" as const,
		component_types: [type],
		type_from_field: null,
		component_type: null,
		strength: null,
		also_catalogue: false,
	});
	arrange({
		fields: {
			generators: FIELDS.map((each) =>
				each.name === "bus" || each.name === "carrier"
					? {
							...each,
							references: toNode(each.name === "bus" ? "Bus" : "Carrier"),
						}
					: each,
			),
		},
		rows: { generators: ROWS },
		outputs: { generators: SOLVED },
		resultsRunId: "run-1",
	});
	localStorage.setItem(
		"conductor:column-views",
		JSON.stringify({
			state: {
				views: {
					"pypsa:generators": [
						{ name: "Stats", columns: ["measure:supply", "carrier"] },
					],
				},
			},
			version: 1,
		}),
	);
	await useSavedViews.persist.rehydrate();
	const stored = () =>
		JSON.parse(localStorage.getItem("conductor:column-views") ?? "{}").state
			?.views["pypsa:generators"];
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	server.use(
		getListFrameworkComponentTypesMockHandler(async () => {
			await held;
			return { items: PYPSA };
		}),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v6/map`,
	});
	await screen.findByTestId("map");
	await showGenerators();
	await waitFor(() =>
		expect(
			queryClient
				.getQueriesData({
					queryKey: getListComponentsQueryKey("gb", "zonal", "generators"),
				})
				.some(([, data]) => data !== undefined),
		).toBe(true),
	);
	await act(async () => new Promise((done) => setTimeout(done, 50)));

	// Assert
	expect(stored()).toEqual([
		{ name: "Stats", columns: ["measure:supply", "carrier"] },
	]);

	// Act
	await act(async () => release());

	// Assert
	await waitFor(() =>
		expect(stored()).toEqual([{ name: "Stats", columns: ["carrier"] }]),
	);
});

test("on an earlier version, a stored choice of identity columns and statistics shows the defaults while the framework's types are read", async () => {
	// Arrange
	localStorage.setItem(
		"conductor.columns.pypsa/generators",
		JSON.stringify(["bus", "measure:supply"]),
	);
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	server.use(
		getListFrameworkComponentTypesMockHandler(async () => {
			await held;
			return { items: PYPSA };
		}),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v6/map` });
	await screen.findByTestId("map");

	// Act
	await showGenerators();

	// Assert
	await within(table()).findByTestId(gridTestId.cell("G1", "name"));
	expect(leafColumns(table())).toContain("p_nom");
	await act(async () => release());
	await waitFor(() =>
		expect(viewButton(table())).toHaveAccessibleName("Columns: Default"),
	);
});

test("on an earlier version, a failed read of the framework's types leaves the rows and disables the View menu, saying why", async () => {
	// Arrange
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			throw HttpResponse.json(
				{ type: "about:blank", title: "Down", status: 503 },
				{ status: 503 },
			);
		}),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v6/map` });
	await screen.findByTestId("map");

	// Act
	await showGenerators();

	// Assert
	await within(table()).findByTestId(gridTestId.cell("G1", "name"));
	const view = await (await openColumns(table())).findByRole("button", {
		name: /^View/,
		description: "Couldn't read the component types.",
	});
	expect(view).toHaveAttribute("aria-disabled", "true");
	view.focus();
	expect(view).toHaveFocus();
	await userEvent.hover(view);
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot='tooltip-content']"),
		).toHaveTextContent("Couldn't read the component types."),
	);
	await userEvent.keyboard("{Enter}");
	expect(screen.queryByRole("menu")).toBeNull();
});

test("on an earlier version whose types cannot be read, Default columns still undoes a column choice", async () => {
	// Arrange
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			throw HttpResponse.json(
				{ type: "about:blank", title: "Down", status: 503 },
				{ status: 503 },
			);
		}),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v6/map` });
	await screen.findByTestId("map");
	await showGenerators();
	await within(table()).findByTestId(gridTestId.cell("G1", "name"));
	const before = leafColumns(table());
	const columns = await openColumns(table());
	const unticked = columns
		.getAllByRole("checkbox", { checked: false })
		.find((each) => !each.hasAttribute("disabled"));
	if (unticked === undefined) throw new Error("No column to tick");
	await userEvent.click(unticked);
	await waitFor(() => expect(leafColumns(table())).not.toEqual(before));

	// Act
	await userEvent.click(
		columns.getByRole("button", { name: "Default columns" }),
	);

	// Assert
	await waitFor(() => expect(leafColumns(table())).toEqual(before));
});
test("on an earlier version whose types are still loading, Default columns undoes a column choice", async () => {
	// Arrange
	server.use(
		getListFrameworkComponentTypesMockHandler(() => new Promise(() => {})),
	);
	await renderWithRouter({ initialLocation: `${NETWORK}/versions/v6/map` });
	await screen.findByTestId("map");
	await showGenerators();
	await within(table()).findByTestId(gridTestId.cell("G1", "name"));
	const before = leafColumns(table());
	const columns = await openColumns(table());
	const unticked = columns
		.getAllByRole("checkbox", { checked: false })
		.find((each) => !each.hasAttribute("disabled"));
	if (unticked === undefined) throw new Error("No column to tick");
	await userEvent.click(unticked);
	await waitFor(() => expect(leafColumns(table())).not.toEqual(before));

	// Act
	await userEvent.click(
		columns.getByRole("button", { name: "Default columns" }),
	);

	// Assert
	await waitFor(() => expect(leafColumns(table())).toEqual(before));
});

test("a failed re-read of the rows keeps the Map table's rows", async () => {
	// Arrange
	const { queryClient } = await openTable();
	server.use(
		getListComponentsMockHandler(async () => {
			await delay(1);
			throw HttpResponse.json(
				{ type: "about:blank", title: "Down", status: 503 },
				{ status: 503 },
			);
		}),
	);

	// Act
	await act(async () =>
		queryClient.refetchQueries({
			queryKey: getListComponentsQueryKey("gb", "zonal", "generators"),
		}),
	);

	// Assert
	await act(async () => new Promise((done) => setTimeout(done, 50)));
	expect(
		within(table()).getByTestId(gridTestId.cell("G1", "name")),
	).toBeInTheDocument();
});

test("the Map table reads no measures and no custom statistics", async () => {
	// Arrange
	const asked: string[] = [];
	const listen = ({ request }: { request: Request }) => {
		const url = new URL(request.url);
		if (
			url.pathname.endsWith("/frameworks/pypsa/measures") ||
			url.pathname.endsWith("/measures:query") ||
			url.pathname.endsWith("/results/derived-values")
		)
			asked.push(`${request.method} ${url.pathname}${url.search}`);
	};
	server.events.on("request:start", listen);
	onTestFinished(() => server.events.removeListener("request:start", listen));
	await openTable();

	// Act
	await pick(/^Results/, table());
	await waitFor(() =>
		expect(
			within(table()).getByTestId(gridTestId.cell("G1", "p_nom_opt")),
		).toHaveTextContent("120"),
	);

	// Assert
	expect(asked).toEqual([]);
});

test("on an earlier version, a re-read of the rows that is not found keeps the Map table's rows", async () => {
	// Arrange
	const { queryClient } = await openTable(`${NETWORK}/versions/v6/map`);
	server.use(
		getListComponentsMockHandler(() => {
			throw HttpResponse.json(
				{ type: "about:blank", title: "Not found", status: 404 },
				{ status: 404 },
			);
		}),
	);

	// Act
	await act(async () =>
		queryClient.refetchQueries({
			queryKey: getListComponentsQueryKey("gb", "zonal", "generators"),
		}),
	);

	// Assert
	await act(async () => new Promise((done) => setTimeout(done, 50)));
	expect(
		within(table()).getByTestId(gridTestId.cell("G1", "name")),
	).toBeInTheDocument();
});
