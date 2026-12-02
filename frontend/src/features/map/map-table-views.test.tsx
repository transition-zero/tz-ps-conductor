import type {
	ComponentBody,
	ComponentOutputs,
	FieldDescription,
	FrameworkMeasures,
	MeasureQuery,
	RunMeasures,
} from "@tz-ps-conductor/sdk/generated/model";
import { getQueryRunMeasuresMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { arrange, field, NETWORK } from "@/test/components";
import { mapHandlers, networkMap } from "@/test/network-map";
import {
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
		],
	})),
	measures_computing: [],
	measures_unavailable: [],
});

function arrangeNetwork(outputs: ComponentOutputs) {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		outputs: { generators: outputs },
		measures: MEASURES,
		resultsRunId: "run-1",
	});
	server.use(
		...mapHandlers({
			...networkMap({
				buses: [{ name: "Z1", x: 10, y: 54 }],
				generators: [
					{ name: "G1", bus: "Z1", carrier: "gas", p_nom: 100 },
					{ name: "G2", bus: "Z1", carrier: "gas", p_nom: 100 },
				],
			}),
			version_id: "v7",
		}),
		getQueryRunMeasuresMockHandler(async ({ request }) => {
			const body = (await request.json()) as MeasureQuery;
			return runMeasures(body.measures ?? []);
		}),
	);
}

beforeEach(() => {
	localStorage.clear();
	arrangeNetwork(SOLVED);
});

const table = () => screen.getByRole("region", { name: "Component table" });

async function openTable() {
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await screen.findByTestId("map");
	await userEvent.click(screen.getByRole("button", { name: "Split" }));
	await userEvent.click(
		within(screen.getByRole("group", { name: "Component types" })).getByRole(
			"button",
			{ name: /^Generators/ },
		),
	);
	await within(table()).findByTestId(gridTestId.cell("G1", "name"));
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
	within(scope).getByRole("button", { name: /^View: / });

// jsdom gives every element an empty rect, so the resize handle's hit area takes each
// press in the split view; a menu that opens on press is opened by the keyboard.
async function openMenu(scope?: HTMLElement) {
	viewButton(scope).focus();
	await userEvent.keyboard("{Enter}");
	return within(await screen.findByRole("menu"));
}

async function pick(view: RegExp, scope?: HTMLElement) {
	const menu = await openMenu(scope);
	await userEvent.click(menu.getByRole("menuitemcheckbox", { name: view }));
}

test.each([
	["Essential", /^Essential/],
	["Unit Commitment", /^Unit Commitment/],
	["Modified", /^Modified/],
	["Results", /^Results/],
	["Statistics", /^Statistics/],
	["Default columns", /^Default columns/],
])(
	"%s picked in the Map table shows the Components grid's columns for it, and is the grid's view",
	async (view, entry) => {
		// Arrange
		await openTable();
		if (view === "Default columns") await pick(/^Essential/, table());

		// Act
		await pick(entry, table());

		// Assert
		await waitFor(() =>
			expect(viewButton(table())).toHaveAccessibleName(`View: ${view}`),
		);
		const onMap = leafColumns(table());
		cleanup();
		await openGrid();
		await waitFor(() =>
			expect(viewButton()).toHaveAccessibleName(`View: ${view}`),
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
	await waitFor(() =>
		expect(
			within(table()).getByTestId(gridTestId.cell("G1", "p_nom_opt")),
		).toHaveTextContent("120"),
	);
});

test("a view picked on the Components grid is the Map table's view", async () => {
	// Arrange
	await openGrid();
	await pick(/^Results/);
	await waitFor(() =>
		expect(viewButton()).toHaveAccessibleName("View: Results"),
	);
	const onGrid = leafColumns();
	cleanup();

	// Act
	await openTable();

	// Assert
	await waitFor(() =>
		expect(viewButton(table())).toHaveAccessibleName("View: Results"),
	);
	expect(leafColumns(table())).toEqual(onGrid);
});

test("before a solve, Results and Statistics in the Map table cannot be picked, and say a solve shows them", async () => {
	// Arrange
	arrangeNetwork(NOT_SOLVED);
	await openTable();

	// Act
	const menu = await openMenu(table());

	// Assert
	for (const view of ["Results", "Statistics"]) {
		const item = menu.getByRole("menuitemcheckbox", { name: view });
		expect(item).toHaveAttribute("aria-disabled", "true");
		expect(item).toHaveAccessibleDescription(
			"Solve the network to see results.",
		);
	}
});

test("a view saved in the Map table is picked there again, and offered on the Components grid", async () => {
	// Arrange
	await openTable();
	await pick(/^Results/, table());
	await waitFor(() =>
		expect(viewButton(table())).toHaveAccessibleName("View: Results"),
	);
	const saved = leafColumns(table());
	await userEvent.click(
		(await openMenu(table())).getByRole("menuitem", { name: "Save view…" }),
	);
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
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });
	await userEvent.click(
		await screen.findByRole("button", { name: "Full view" }),
	);
	const full = screen.getByRole("dialog", { name: "Map, full view" });
	await userEvent.click(within(full).getByRole("button", { name: "Split" }));
	await userEvent.click(
		within(
			within(full).getByRole("group", { name: "Component types" }),
		).getByRole("button", { name: /^Generators/ }),
	);
	await within(full).findByTestId(gridTestId.cell("G1", "name"));
	const menu = await openMenu(full);
	expect(full).toContainElement(
		menu.getByRole("menuitem", { name: "Save view…" }),
	);
	await userEvent.click(menu.getByRole("menuitem", { name: "Save view…" }));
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
