import type {
	ComponentBody,
	ComponentOutputs,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { removeSeries } from "@/features/drafts/series-draft";
import { updateSeries } from "@/features/drafts/store";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { arrange, field, NETWORK } from "@/test/components";
import {
	act,
	cleanup,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("carrier", { value_type: "string", rank: 2 }),
	field("p_nom", { group: "capacity", default: 0, rank: 3 }),
	field("p_nom_extendable", {
		group: "capacity",
		value_type: "bool",
		default: false,
		rank: 4,
	}),
	field("p_nom_max", { group: "capacity" }),
	field("marginal_cost", {
		group: "costs",
		default: 0,
		rank: 5,
		series: "optional",
	}),
	field("efficiency", { group: "operation", default: 1 }),
	field("p_max_pu", { group: "operation", default: 1, series: "optional" }),
];

const WITH_OUTPUT: FieldDescription[] = [
	...FIELDS,
	field("p_nom_opt", {
		group: "capacity",
		default: 0,
		rank: 1,
		pairedInput: "p_nom",
	}),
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

const ROWS = [
	generator("G1", { efficiency: 0.5 }),
	generator("G2", { marginal_cost: 60 }),
	generator("G3"),
];

const SERIES = { generators: { p_max_pu: { G3: 24 } } };

const SOLVED: ComponentOutputs = {
	status: "succeeded",
	values: { G1: { p_nom_opt: 120 }, G2: { p_nom_opt: 100 } },
	series: {},
};

const CHOICE = "conductor.columns.pypsa/generators";
const LEGACY = `${CHOICE}#solved`;

const ESSENTIAL = [
	"name",
	"bus",
	"carrier",
	"p_nom",
	"p_nom_extendable",
	"marginal_cost",
];

const DEFAULTS = [
	"name",
	"bus",
	"carrier",
	"p_nom",
	"p_nom_extendable",
	"marginal_cost",
	"efficiency",
	"p_max_pu",
];

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		series: SERIES,
	});
});

async function open() {
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("G1", "name"));
}

function arrangeSolved() {
	arrange({
		fields: { generators: WITH_OUTPUT },
		rows: { generators: ROWS },
		series: SERIES,
		outputs: { generators: SOLVED },
	});
}

function leafColumns() {
	return screen
		.getAllByRole("columnheader")
		.map((header) => header.getAttribute("col-id") ?? "")
		.filter(
			(id) =>
				!id.startsWith("group:") && !id.includes("ag-Grid-SelectionColumn"),
		);
}

const viewButton = () => screen.getByRole("button", { name: /^View: / });

async function openMenu() {
	await userEvent.click(viewButton());
	return within(await screen.findByRole("menu"));
}

async function pick(view: RegExp) {
	const menu = await openMenu();
	await userEvent.click(menu.getByRole("menuitemcheckbox", { name: view }));
}

test("a grid with no column choice reads Default columns", async () => {
	// Act
	await open();

	// Assert
	expect(viewButton()).toHaveAccessibleName("View: Default columns");
});

test("a grid with no column choice reads Default columns where Essential shows the same", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: [generator("G1", { marginal_cost: 60 })] },
	});

	// Act
	await open();

	// Assert
	await waitFor(() => expect(leafColumns()).toEqual(ESSENTIAL));
	expect(viewButton()).toHaveAccessibleName("View: Default columns");
});

test("Essential shows Name and the required and ranked fields", async () => {
	// Arrange
	await open();

	// Act
	await pick(/^Essential/);

	// Assert
	await waitFor(() => expect(leafColumns()).toEqual(ESSENTIAL));
	expect(viewButton()).toHaveAccessibleName("View: Essential");
});

test("Modified shows Name and the fields a row sets or a series holds", async () => {
	// Arrange
	await open();

	// Act
	await pick(/^Modified/);

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toEqual([
			"name",
			"bus",
			"carrier",
			"p_nom",
			"marginal_cost",
			"efficiency",
			"p_max_pu",
		]),
	);
	expect(viewButton()).toHaveAccessibleName("View: Modified");
});

test("Modified keeps a required field that no row sets", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [...FIELDS, field("control", { required: true })],
		},
		rows: { generators: ROWS },
		series: SERIES,
	});
	await open();

	// Act
	await pick(/^Modified/);

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("control"));
	expect(leafColumns()).not.toContain("p_nom_extendable");
	expect(viewButton()).toHaveAccessibleName("View: Modified");
});

test("Modified leaves out an attribute whose last series the draft removes", async () => {
	// Arrange
	await open();
	act(() => {
		updateSeries(
			"gb",
			"zonal",
			"v7",
			{ type: "generators", attribute: "p_max_pu", component: "G3" },
			(part, at) => removeSeries(part, at, true),
		);
	});

	// Act
	await pick(/^Modified/);

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("efficiency"));
	expect(leafColumns()).not.toContain("p_max_pu");
});

test("the menu names each view with the columns it shows, Name among them, and checks the one in use", async () => {
	// Arrange
	await open();
	await pick(/^Essential/);

	// Act
	const menu = await openMenu();

	// Assert
	const essential = menu.getByRole("menuitemcheckbox", {
		name: "Essential, 6 columns",
	});
	const modified = menu.getByRole("menuitemcheckbox", {
		name: "Modified, 7 columns",
	});
	expect(
		menu.getByRole("menuitemcheckbox", { name: "Default columns, 8 columns" }),
	).toHaveAttribute("aria-checked", "false");
	expect(essential).toHaveAttribute("aria-checked", "true");
	expect(modified).toHaveAttribute("aria-checked", "false");
	expect(screen.getByRole("group", { name: "View" })).toBeVisible();
});

test("views that show the same columns are all checked, and the trigger names the first", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [
				generator("G1", { p_nom_extendable: true, marginal_cost: 60 }),
			],
		},
	});
	await open();

	// Act
	await pick(/^Modified/);

	// Assert
	expect(viewButton()).toHaveAccessibleName("View: Essential");
	const menu = await openMenu();
	for (const view of [/^Essential/, /^Modified/, /^Default columns/]) {
		expect(menu.getByRole("menuitemcheckbox", { name: view })).toHaveAttribute(
			"aria-checked",
			"true",
		);
	}
});

test("ticking a column after a view reads Custom, and no view is checked", async () => {
	// Arrange
	await open();
	await pick(/^Essential/);
	await userEvent.click(screen.getByRole("button", { name: "Columns" }));
	const columns = within(
		await screen.findByRole("dialog", { name: "Columns" }),
	);

	// Act
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show P nom max" }),
	);

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("p_nom_max"));
	expect(viewButton()).toHaveAccessibleName("View: Custom");
	await userEvent.keyboard("{Escape}");
	const menu = await openMenu();
	for (const item of menu.getAllByRole("menuitemcheckbox")) {
		expect(item).toHaveAttribute("aria-checked", "false");
	}
});

test("a column revealed beside the defaults reads Custom", async () => {
	// Arrange
	await open();

	// Act
	act(() =>
		useSaveVersion.getState().goTo({
			project: "gb",
			name: "zonal",
			type: "generators",
			key: "G1",
			field: "p_nom_max",
		}),
	);

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("p_nom_max"));
	expect(viewButton()).toHaveAccessibleName("View: Custom");
});

test("Default columns in the menu forgets the choice and shows the defaults", async () => {
	// Arrange
	await open();
	await pick(/^Essential/);
	await waitFor(() => expect(leafColumns()).toEqual(ESSENTIAL));
	expect(localStorage.getItem(CHOICE)).not.toBeNull();

	// Act
	await pick(/^Default columns/);

	// Assert
	await waitFor(() => expect(leafColumns()).toEqual(DEFAULTS));
	expect(viewButton()).toHaveAccessibleName("View: Default columns");
	expect(localStorage.getItem(CHOICE)).toBeNull();
});

test("Default columns also forgets a choice the old app kept for a solved grid", async () => {
	// Arrange
	localStorage.setItem(CHOICE, JSON.stringify(["p_nom_max"]));
	localStorage.setItem(LEGACY, JSON.stringify(["efficiency"]));
	await open();
	await waitFor(() => expect(leafColumns()).toContain("p_nom_max"));

	// Act
	await pick(/^Default columns/);

	// Assert
	expect(localStorage.getItem(LEGACY)).toBeNull();
	cleanup();
	await open();
	await waitFor(() => expect(leafColumns()).toEqual(DEFAULTS));
	expect(viewButton()).toHaveAccessibleName("View: Default columns");
});

test("a column set stored before views reads as the view it matches", async () => {
	// Arrange
	localStorage.setItem(
		CHOICE,
		JSON.stringify(["marginal_cost", "p_nom", "carrier", "p_nom_extendable"]),
	);

	// Act
	await open();

	// Assert
	await waitFor(() => expect(leafColumns()).toEqual(ESSENTIAL));
	expect(viewButton()).toHaveAccessibleName("View: Essential");
});

test("a column set the old app kept for a solved grid loads, and reads as the view it matches", async () => {
	// Arrange
	localStorage.setItem(
		LEGACY,
		JSON.stringify(["marginal_cost", "p_nom", "carrier", "p_nom_extendable"]),
	);

	// Act
	await open();

	// Assert
	await waitFor(() => expect(leafColumns()).toEqual(ESSENTIAL));
	expect(viewButton()).toHaveAccessibleName("View: Essential");
});

test("a column set stored before views that matches none loads as Custom", async () => {
	// Arrange
	localStorage.setItem(CHOICE, JSON.stringify(["p_nom_max", "efficiency"]));

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toEqual(["name", "bus", "p_nom_max", "efficiency"]),
	);
	expect(viewButton()).toHaveAccessibleName("View: Custom");
});

test("on a solved version a view keeps the outputs shown, through Results off and on", async () => {
	// Arrange
	arrangeSolved();
	await open();
	await waitFor(() => expect(leafColumns()).toContain("p_nom_opt"));

	// Act
	await pick(/^Essential/);

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toEqual([
			...ESSENTIAL.slice(0, 4),
			"p_nom_opt",
			...ESSENTIAL.slice(4),
		]),
	);
	expect(viewButton()).toHaveAccessibleName("View: Essential");
	const results = screen.getByRole("switch", { name: "Results" });
	await userEvent.click(results);
	await waitFor(() => expect(leafColumns()).toEqual(ESSENTIAL));
	await userEvent.click(results);
	await waitFor(() => expect(leafColumns()).toContain("p_nom_opt"));
});

test("on a solved version a stored Essential choice reads Essential beside its outputs", async () => {
	// Arrange
	arrangeSolved();
	localStorage.setItem(
		CHOICE,
		JSON.stringify(["marginal_cost", "p_nom", "carrier", "p_nom_extendable"]),
	);

	// Act
	await open();

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("p_nom_opt"));
	expect(viewButton()).toHaveAccessibleName("View: Essential");
});

test("in Full view the View menu opens inside it", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	const full = screen.getByRole("dialog", { name: "Generators, full view" });

	// Act
	await userEvent.click(within(full).getByRole("button", { name: /^View: / }));

	// Assert
	expect(await within(full).findByRole("menu")).toBeVisible();
});
