import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { delay, http } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { arrange, field, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import {
	cleanup,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const GENERATOR_FIELDS: FieldDescription[] = [
	field("efficiency", { group: "operation", default: 1 }),
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("p_nom_max", { group: "capacity", unit: "MW" }),
	field("carrier", { value_type: "string", rank: 2 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
	field("p_nom_extendable", {
		group: "capacity",
		value_type: "bool",
		default: false,
		rank: 4,
	}),
	field("marginal_cost", {
		group: "costs",
		unit: "currency/MWh",
		default: 0,
		rank: 5,
		series: "optional",
	}),
	field("p_max_pu", { group: "operation", default: 1, series: "optional" }),
];

function generator(name: string, body: Record<string, unknown> = {}) {
	return {
		component_type: "Generator",
		name,
		bus: name.split(" ")[0],
		carrier: "gas",
		p_nom: 1600,
		...body,
	} as ComponentBody;
}

const GENERATORS = [
	generator("Z1 gas", { efficiency: 0.5 }),
	generator("Z2 gas", { marginal_cost: 60 }),
	generator("Z3 wind", { carrier: "wind", p_nom: 900 }),
	generator("1e3", { p_nom: 5 }),
	generator("true", { p_nom: 7 }),
];

const SERIES = { generators: { p_max_pu: { "Z3 wind": 24 } } };

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: GENERATOR_FIELDS },
		rows: { generators: GENERATORS },
		series: SERIES,
	});
});

async function open(path = `${NETWORK}/components/generators`) {
	const rendered = await renderWithRouter({ initialLocation: path });
	await screen.findByTestId(
		gridTestId.cell("Z1 gas", "name"),
		{},
		{ timeout: 5000 },
	);
	return rendered;
}

function leafColumns() {
	return screen
		.getAllByRole("columnheader")
		.map((header) => header.getAttribute("col-id") ?? "")
		.filter((id) => !id.startsWith("group:"));
}

function bands() {
	return screen
		.getAllByRole("columnheader")
		.filter((header) => header.getAttribute("col-id")?.startsWith("group:"))
		.map((header) => header.textContent?.trim());
}

// In the order the grid shows them, which a sort changes without moving the rows' DOM.
function shownNames() {
	const at = (cell: HTMLElement) =>
		Number(cell.closest("[role=row]")?.getAttribute("aria-rowindex"));
	return screen
		.queryAllByRole("gridcell")
		.filter((cell) => cell.getAttribute("col-id") === "name")
		.sort((a, b) => at(a) - at(b))
		.map((cell) => cell.textContent);
}

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

test("columns follow the type's ranks under a band for each group, each headed by its attribute and unit", async () => {
	// Act
	await open();

	// Assert
	expect(leafColumns()).toEqual([
		"name",
		"bus",
		"carrier",
		"p_nom",
		"p_nom_extendable",
		"marginal_cost",
		"efficiency",
		"p_max_pu",
	]);
	expect(bands()).toEqual([
		"Identity",
		"Basics",
		"Capacity",
		"Costs",
		"Operation",
	]);
	expect(
		await screen.findByRole("columnheader", { name: /^marginal_cost/ }),
	).toHaveTextContent("marginal_costcurrency/MWh");
});

test("a cell shows its value, an unset field its default, and a field with no default a dash", async () => {
	// Act
	await open();

	// Assert
	expect(cell("Z1 gas", "p_nom")).toHaveTextContent("1,600");
	expect(cell("Z1 gas", "efficiency")).toHaveTextContent("0.5");
	expect(cell("Z2 gas", "efficiency")).toHaveTextContent("1");
	expect(cell("Z1 gas", "p_nom_extendable")).toHaveTextContent("False");
	expect(cell("Z1 gas", "carrier")).toHaveTextContent("gas");
});

test("a cell that holds a series reads its steps and does nothing when opened", async () => {
	// Arrange
	await open();
	const held = cell("Z3 wind", "p_max_pu");

	// Act
	await userEvent.dblClick(held);

	// Assert
	expect(held).toHaveTextContent("Series · 24 steps");
	expect(within(held).queryByRole("link")).toBeNull();
	expect(within(held).queryByRole("button")).toBeNull();
	expect(screen.queryByRole("textbox", { name: /p_max_pu/ })).toBeNull();
});

test("Filter rows keeps the rows whose text holds it", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"wind",
	);

	// Assert
	await waitFor(() => expect(shownNames()).toEqual(["Z3 wind"]));
});

test("a click on a column's header sorts the rows by it", async () => {
	// Arrange
	await open();

	// Act
	const header = await screen.findByRole("columnheader", {
		name: /^p_nom\s*MW/,
	});
	await userEvent.click(within(header).getByText("p_nom"));

	// Assert
	await waitFor(() =>
		expect(shownNames()).toEqual([
			"1e3",
			"true",
			"Z3 wind",
			"Z1 gas",
			"Z2 gas",
		]),
	);
});

describe("Columns", () => {
	async function openColumns() {
		await userEvent.click(screen.getByRole("button", { name: "Columns" }));
		return within(await screen.findByRole("dialog", { name: "Columns" }));
	}

	test("lists the type's fields by group, and a tick shows a column that was hidden", async () => {
		// Arrange
		await open();
		const columns = await openColumns();

		// Act
		await userEvent.click(
			columns.getByRole("checkbox", { name: "Show P nom max" }),
		);

		// Assert
		expect(
			columns
				.getAllByRole("group")
				.map((group) => group.getAttribute("aria-label")),
		).toEqual(["Basics", "Capacity", "Costs", "Operation"]);
		expect(columns.getByText("8 of 8 shown")).toBeVisible();
		await waitFor(() => expect(leafColumns()).toContain("p_nom_max"));
	});

	test("a required field cannot be hidden, and an untick hides another", async () => {
		// Arrange
		await open();
		const columns = await openColumns();

		// Act
		await userEvent.click(
			columns.getByRole("checkbox", { name: "Show Carrier" }),
		);

		// Assert
		expect(
			columns.getByRole("checkbox", { name: "Show Bus (required)" }),
		).toHaveAttribute("aria-disabled", "true");
		await waitFor(() => expect(leafColumns()).not.toContain("carrier"));
	});

	test("a group's box shows or hides the whole group", async () => {
		// Arrange
		await open();
		const columns = await openColumns();

		// Act
		await userEvent.click(
			columns.getByRole("checkbox", { name: "Show all Operation columns" }),
		);

		// Assert
		await waitFor(() => expect(leafColumns()).not.toContain("efficiency"));
		expect(leafColumns()).not.toContain("p_max_pu");
	});

	test("the choice is kept for the type when the page opens again", async () => {
		// Arrange
		await open();
		const columns = await openColumns();
		await userEvent.click(
			columns.getByRole("checkbox", { name: "Show Carrier" }),
		);
		cleanup();

		// Act
		await open();

		// Assert
		expect(leafColumns()).not.toContain("carrier");
	});

	test("search narrows the list to the fields whose name or label holds it", async () => {
		// Arrange
		await open();
		const columns = await openColumns();

		// Act
		await userEvent.type(
			columns.getByRole("searchbox", { name: "Search columns" }),
			"nom",
		);

		// Assert
		expect(
			columns
				.getAllByRole("checkbox")
				.map((box) => box.getAttribute("aria-label")),
		).toEqual([
			"Show all Capacity columns",
			"Show P nom max",
			"Show P nom",
			"Show P nom extendable",
		]);
	});
});

describe("?only=", () => {
	test("two names show those two rows under a chip that names how many", async () => {
		// Act
		await open(`${NETWORK}/components/generators?only=Z1%20gas&only=Z3%20wind`);

		// Assert
		await waitFor(() => expect(shownNames()).toEqual(["Z1 gas", "Z3 wind"]));
		expect(screen.getByText("Only 2 generators")).toBeVisible();
	});

	test.each([
		["1e3", "1e3"],
		["true", "true"],
		["%221e3%22", "1e3"],
	])("a hand-typed ?only=%s keeps %s as written", async (written, name) => {
		// Act
		await renderWithRouter({
			initialLocation: `${NETWORK}/components/generators?only=${written}`,
		});

		// Assert
		await screen.findByTestId(
			gridTestId.cell(name, "name"),
			{},
			{ timeout: 5000 },
		);
		expect(shownNames()).toEqual([name]);
		expect(screen.getByText("Only 1 generator")).toBeVisible();
	});

	test("✕ drops the names from the URL and shows every row", async () => {
		// Arrange
		const { router } = await open(
			`${NETWORK}/components/generators?only=Z1%20gas&x=1`,
		);

		// Act
		await userEvent.click(
			screen.getByRole("button", { name: "Show every row" }),
		);

		// Assert
		await waitFor(() => expect(shownNames()).toHaveLength(5));
		expect(router.state.location.search).toEqual({ x: 1 });
		expect(screen.queryByText(/^Only/)).toBeNull();
	});
});

describe("Export", () => {
	const downloads = captureDownloads();

	async function exportAs(item: RegExp) {
		await userEvent.click(screen.getByRole("button", { name: "Export" }));
		await userEvent.click(await screen.findByRole("menuitem", { name: item }));
	}

	test("CSV of the shown columns holds the filtered rows, unset fields empty and a series as its label", async () => {
		// Arrange
		await open();
		await userEvent.type(
			screen.getByRole("searchbox", { name: "Filter rows" }),
			"Z",
		);
		await waitFor(() => expect(shownNames()).toHaveLength(3));

		// Act
		await userEvent.click(screen.getByRole("button", { name: "Export" }));
		expect(await screen.findByText("Filtered: 3 of 5 rows")).toBeVisible();
		await userEvent.click(
			screen.getByRole("menuitem", { name: /^CSV \(shown columns\)/ }),
		);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(downloads[0]?.fileName).toBe("generators-filtered.csv");
		expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
			'"name","bus","carrier","p_nom","p_nom_extendable","marginal_cost","efficiency","p_max_pu"',
			'"Z1 gas","Z1","gas","1600","","","0.5",""',
			'"Z2 gas","Z2","gas","1600","","60","",""',
			'"Z3 wind","Z3","wind","900","","","","series · 24"',
		]);
	});

	test("CSV of all columns adds the hidden ones", async () => {
		// Arrange
		await open();

		// Act
		await exportAs(/^CSV \(all columns\)\s*8$/);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(downloads[0]?.fileName).toBe("generators.csv");
		expect((await downloads[0]?.text)?.split(/\r?\n/)[0]).toBe(
			'"name","bus","carrier","p_nom","p_nom_extendable","p_nom_max","marginal_cost","efficiency","p_max_pu"',
		);
	});
});

test("an empty type draws its columns, says it holds none, and gives its description", async () => {
	// Arrange
	arrange({
		fields: { stores: [field("e_nom", { group: "capacity", rank: 1 })] },
		rows: {},
	});

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/components/stores` });

	// Assert
	expect(await screen.findByText("No stores in this network")).toBeVisible();
	expect(screen.getByText("About Store.")).toBeVisible();
	expect(
		await screen.findByRole("columnheader", { name: "e_nom" }),
	).toBeVisible();
});

test("while the rows load, Columns and Export wait", async () => {
	// Arrange
	server.use(
		http.get("*/projects/:project/networks/:name/components/:type", () =>
			delay("infinite"),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	expect(await screen.findByRole("button", { name: "Columns" })).toBeDisabled();
	expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
});

describe("an earlier version", () => {
	const downloads = captureDownloads();

	test("shows that version's rows read-only, and Export still works", async () => {
		// Arrange
		arrange({
			fields: { generators: GENERATOR_FIELDS },
			rows: { generators: GENERATORS },
			versionRows: { generators: [generator("Z1 gas", { p_nom: 10 })] },
		});
		await renderWithRouter({
			initialLocation: `${NETWORK}/versions/v3/components/generators`,
		});
		await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));

		// Act
		await userEvent.click(screen.getByRole("button", { name: "Export" }));
		await userEvent.click(
			await screen.findByRole("menuitem", { name: /^CSV \(shown columns\)/ }),
		);

		// Assert
		expect(shownNames()).toEqual(["Z1 gas"]);
		expect(cell("Z1 gas", "p_nom")).toHaveTextContent("10");
		expect(screen.queryByRole("button", { name: /^Add/ })).toBeNull();
		expect(screen.queryByRole("checkbox")).toBeNull();
		await waitFor(() => expect(downloads).toHaveLength(1));
	});
});
