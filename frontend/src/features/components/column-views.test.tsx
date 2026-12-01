import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { arrange, field, NETWORK } from "@/test/components";
import {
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

const CHOICE = "conductor.columns.pypsa/generators";

const ESSENTIAL = [
	"name",
	"bus",
	"carrier",
	"p_nom",
	"p_nom_extendable",
	"marginal_cost",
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

async function pick(view: RegExp) {
	await userEvent.click(viewButton());
	await userEvent.click(
		await screen.findByRole("menuitemradio", { name: view }),
	);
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

test("the menu counts each view's columns and checks the one in use", async () => {
	// Arrange
	await open();
	await pick(/^Essential/);

	// Act
	await userEvent.click(viewButton());

	// Assert
	const menu = within(await screen.findByRole("menu"));
	const essential = menu.getByRole("menuitemradio", { name: /^Essential/ });
	const modified = menu.getByRole("menuitemradio", { name: /^Modified/ });
	expect(essential).toHaveTextContent(/5$/);
	expect(modified).toHaveTextContent(/6$/);
	expect(
		menu.getByRole("menuitemradio", { name: /^Default columns/ }),
	).toHaveTextContent(/7$/);
	expect(essential).toHaveAttribute("aria-checked", "true");
	expect(modified).toHaveAttribute("aria-checked", "false");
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
	await userEvent.click(viewButton());
	const menu = within(await screen.findByRole("menu"));
	for (const item of menu.getAllByRole("menuitemradio")) {
		expect(item).toHaveAttribute("aria-checked", "false");
	}
});

test("Default columns in the menu forgets the choice and shows the defaults", async () => {
	// Arrange
	await open();
	await pick(/^Essential/);
	await waitFor(() => expect(leafColumns()).toEqual(ESSENTIAL));

	// Act
	await pick(/^Default columns/);

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("efficiency"));
	expect(viewButton()).toHaveAccessibleName("View: Default columns");
	expect(localStorage.getItem(CHOICE)).toBeNull();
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
