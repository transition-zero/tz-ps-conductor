import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { delay, HttpResponse } from "msw";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	onTestFinished,
	test,
	vi,
} from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { useTypeList } from "@/features/components/use-type-list";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
import { arrange, field, NETWORK, PYPSA } from "@/test/components";
import { captureDownloads } from "@/test/download";
import { storeInIndexedDb } from "@/test/indexed-db";
import {
	act,
	cleanup,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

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
	{
		...field("marginal_cost", {
			group: "costs",
			unit: "currency/MWh",
			default: 0,
			rank: 5,
			series: "optional",
		}),
		description: "Marginal cost of production of 1 MWh.",
	},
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
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	return rendered;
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

test("columns follow the type's ranks under a band for each group, each headed by its attribute alone", async () => {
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
	).toHaveTextContent(/^marginal_cost$/);
});

test("a header's ⓘ opens its field's help, with the unit, on click, without sorting", async () => {
	// Arrange
	await open();
	const header = await screen.findByRole("columnheader", {
		name: /^marginal_cost/,
	});

	// Act
	await userEvent.click(
		within(header).getByRole("button", { name: "About Marginal cost" }),
	);

	// Assert
	const help = await screen.findByRole("dialog", { name: "Marginal cost" });
	expect(help).toHaveTextContent("Marginal cost of production of 1 MWh.");
	expect(within(help).getByText("currency/MWh")).toBeVisible();
	expect(within(help).getByText("marginal_cost")).toBeVisible();
	expect(header).toHaveAttribute("aria-sort", "none");
});

test("a header's ⓘ is reached with Tab, after its filter, and opened with Enter, without sorting", async () => {
	// Arrange
	await open();
	const header = await screen.findByRole("columnheader", {
		name: /^marginal_cost/,
	});
	act(() => header.focus());

	// Act
	await userEvent.keyboard("{Tab}{Tab}");

	// Assert
	const about = within(header).getByRole("button", {
		name: "About Marginal cost",
	});
	expect(about).toHaveFocus();

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Marginal cost" }),
	).toBeVisible();
	expect(header).toHaveAttribute("aria-sort", "none");
});

test("Shift+Tab from a header's ⓘ returns to its filter, then its header, and Tab goes on to the next header", async () => {
	// Arrange
	await open();
	const header = await screen.findByRole("columnheader", {
		name: /^marginal_cost/,
	});
	const about = within(header).getByRole("button", {
		name: "About Marginal cost",
	});
	act(() => header.focus());
	await userEvent.keyboard("{Tab}{Tab}");
	expect(about).toHaveFocus();

	// Act
	await userEvent.keyboard("{Shift>}{Tab}{/Shift}");

	// Assert
	expect(
		within(header).getByRole("button", { name: "Filter marginal_cost" }),
	).toHaveFocus();

	// Act
	await userEvent.keyboard("{Shift>}{Tab}{/Shift}");

	// Assert
	expect(header).toHaveFocus();

	// Act
	await userEvent.keyboard("{Tab}{Tab}{Tab}");

	// Assert
	expect(
		screen.getByRole("columnheader", { name: /^efficiency/ }),
	).toHaveFocus();
});

test("a unit with no description still has its ⓘ", async () => {
	// Act
	await open();

	// Assert
	const header = await screen.findByRole("columnheader", { name: /^p_nom\b/ });
	await userEvent.click(
		within(header).getByRole("button", { name: "About P nom" }),
	);
	expect(
		within(await screen.findByRole("dialog", { name: "P nom" })).getByText(
			"MW",
		),
	).toBeVisible();
});

test("a column fitted to its content is never narrower than its header", async () => {
	// Act
	await open();

	// Assert
	const header = await screen.findByRole("columnheader", {
		name: /^p_nom_extendable/,
	});
	await waitFor(() =>
		expect(Number.parseFloat(header.style.width)).toBeGreaterThanOrEqual(150),
	);
});

test("a cell shows its value and an unset field its default, a true/false one as a tick box", async () => {
	// Act
	await open();

	// Assert
	expect(cell("Z1 gas", "p_nom")).toHaveTextContent("1,600");
	expect(cell("Z1 gas", "efficiency")).toHaveTextContent("0.5");
	expect(cell("Z2 gas", "efficiency")).toHaveTextContent("1");
	expect(
		within(cell("Z1 gas", "p_nom_extendable")).getByRole("checkbox"),
	).not.toBeChecked();
	expect(cell("Z1 gas", "carrier")).toHaveTextContent("gas");
	expect(within(cell("Z2 gas", "efficiency")).getByText("1")).toHaveClass(
		"text-foreground-faint",
		"italic",
	);
});

test("when a newer version's series fail to read, the card says so and Columns and Export wait", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesIndexMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (version === "v8") {
				throw HttpResponse.json(
					{ title: "Unavailable", status: 503, detail: "No series." },
					{ status: 503 },
				);
			}
			return { version_id: version ?? "v7", series: SERIES };
		}),
	);
	const { queryClient } = await open();
	server.use(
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

	// Assert
	expect(await screen.findByText("No series.")).toBeVisible();
	expect(screen.getByRole("button", { name: /^Columns/ })).toBeDisabled();
	expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
});

test("a series of one step and a curve of one point read in the singular", async () => {
	// Arrange
	arrange({
		fields: { generators: GENERATOR_FIELDS },
		rows: {
			generators: [generator("Z3 wind", { marginal_cost: { "0": 1 } })],
		},
		series: { generators: { p_max_pu: { "Z3 wind": 1 } } },
	});

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	await screen.findByTestId(gridTestId.cell("Z3 wind", "name"));
	expect(cell("Z3 wind", "p_max_pu")).toHaveTextContent(/^1 step$/);
	expect(cell("Z3 wind", "marginal_cost")).toHaveTextContent(
		/^Curve · 1 point$/,
	);
});

test("a text field holding NaN shows NaN, while a number's NaN default is a dash", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				field("carrier", { value_type: "string", rank: 1 }),
				field("p_nom_max", { group: "capacity", default: "NaN", rank: 2 }),
			],
		},
		rows: { generators: [generator("A", { carrier: "NaN" })] },
	});

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	await screen.findByTestId(gridTestId.cell("A", "name"));
	expect(cell("A", "carrier")).toHaveTextContent(/^NaN$/);
	expect(cell("A", "p_nom_max")).toHaveTextContent(/^—$/);
	expect(within(cell("A", "p_nom_max")).getByText("—")).toHaveClass(
		"text-foreground-faint",
	);
});

test("while a new version's rows and series are read, the grid keeps the last pair and its sort", async () => {
	// Arrange
	let release = () => {};
	let asked = false;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetNetworkSeriesIndexMockHandler(async ({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			if (version === "v8") {
				asked = true;
				await held;
			}
			return {
				version_id: version ?? "v7",
				series: version === "v8" ? {} : SERIES,
			};
		}),
	);
	const { queryClient } = await open();
	const header = await screen.findByRole("columnheader", {
		name: /^p_nom\b/,
	});
	await userEvent.click(within(header).getByText("p_nom"));
	await waitFor(() => expect(shownNames()[0]).toBe("1e3"));
	server.use(
		getListComponentsMockHandler({
			version_id: "v8",
			items: GENERATORS.slice(0, 2),
			total: 2,
			limit: null,
			offset: 0,
		}),
	);

	// Act
	await act(async () => queryClient.invalidateQueries());
	await waitFor(() => expect(asked).toBe(true));

	// Assert
	expect(screen.getByRole("region", { name: "Generators" })).toHaveAttribute(
		"aria-busy",
		"false",
	);
	expect(shownNames()).toHaveLength(5);
	expect(cell("Z3 wind", "p_max_pu")).toHaveTextContent("24 steps");

	// Act
	release();

	// Assert
	await waitFor(() => expect(shownNames()).toEqual(["Z1 gas", "Z2 gas"]));
	expect(header.getAttribute("aria-sort")).toBe("ascending");
}, 15_000);

test("a field with no default reads as a dash, and sorts as no value", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				field("p_nom_max", { group: "capacity", default: "NaN", rank: 1 }),
			],
		},
		rows: {
			generators: [
				generator("A", { p_nom_max: 3 }),
				generator("B"),
				generator("C", { p_nom_max: 1 }),
			],
		},
	});
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("B", "name"));
	expect(cell("B", "p_nom_max")).toHaveTextContent("—");

	// Act
	const header = await screen.findByRole("columnheader", {
		name: /^p_nom_max/,
	});
	await userEvent.click(within(header).getByText("p_nom_max"));

	// Assert
	await waitFor(() => expect(shownNames()).toEqual(["B", "C", "A"]));
});

test("an unbounded value sorts above every number, not as no value", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				field("p_nom_max", { group: "capacity", default: "NaN", rank: 1 }),
			],
		},
		rows: {
			generators: [
				generator("A", { p_nom_max: 3 }),
				generator("B", { p_nom_max: "Infinity" }),
				generator("C", { p_nom_max: 1 }),
				generator("D", { p_nom_max: "-Infinity" }),
			],
		},
	});
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("B", "name"));

	// Act
	const header = await screen.findByRole("columnheader", {
		name: /^p_nom_max/,
	});
	await userEvent.click(within(header).getByText("p_nom_max"));

	// Assert
	await waitFor(() => expect(shownNames()).toEqual(["D", "C", "A", "B"]));
});

test("an unbounded number reads ∞ in its cell, and a text field's Infinity stays as typed", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				field("p_nom_max", { group: "capacity", default: "Infinity", rank: 1 }),
				field("carrier", { value_type: "string", rank: 2 }),
			],
		},
		rows: {
			generators: [
				generator("A", { p_nom_max: "Infinity", carrier: "Infinity" }),
				generator("B", { p_nom_max: "-Infinity" }),
				generator("C", {}),
			],
		},
	});

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("A", "name"));

	// Assert
	expect(cell("A", "p_nom_max")).toHaveTextContent(/^∞$/);
	expect(cell("B", "p_nom_max")).toHaveTextContent(/^-∞$/);
	expect(cell("C", "p_nom_max")).toHaveTextContent(/^∞$/);
	expect(cell("A", "carrier")).toHaveTextContent(/^Infinity$/);
});

test("Filter rows finds an unbounded number by Infinity, inf or ∞", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				field("p_nom_max", { group: "capacity", default: 0, rank: 1 }),
			],
		},
		rows: {
			generators: [
				generator("Z1 gas", { p_nom_max: "Infinity" }),
				generator("Z2 gas", { p_nom_max: 5 }),
			],
		},
	});
	await open();
	const box = screen.getByRole("searchbox", { name: "Filter rows" });

	for (const typed of ["Infinity", "inf", "∞"]) {
		// Act
		await userEvent.clear(box);
		await userEvent.type(box, typed);

		// Assert
		await waitFor(() => expect(shownNames()).toEqual(["Z1 gas"]));
	}
});

test("a drafted unbounded number's tooltip reads its saved value as ∞", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				field("p_nom_max", { group: "capacity", default: 0, rank: 1 }),
			],
		},
		rows: { generators: [generator("Z1 gas", { p_nom_max: "Infinity" })] },
	});
	await open();
	await userEvent.dblClick(cell("Z1 gas", "p_nom_max"));
	const input = await screen.findByRole("textbox", {
		name: "P nom max of Z1 gas",
	});

	// Act
	await userEvent.clear(input);
	await userEvent.type(input, "5{Enter}");

	// Assert
	expect(
		await within(cell("Z1 gas", "p_nom_max")).findByTitle(
			"Draft · saved value ∞",
		),
	).toBeVisible();
});

test("a curve sorts as no value, leaving the numbers around it in order", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				field("marginal_cost", { group: "costs", default: 0, rank: 1 }),
			],
		},
		rows: {
			generators: [
				generator("A", { marginal_cost: 3 }),
				generator("B", { marginal_cost: { "0": 1 } }),
				generator("C", { marginal_cost: 1 }),
			],
		},
	});
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("B", "name"));

	// Act
	const header = await screen.findByRole("columnheader", {
		name: /^marginal_cost/,
	});
	await userEvent.click(within(header).getByText("marginal_cost"));

	// Assert
	await waitFor(() => expect(shownNames()).toEqual(["B", "C", "A"]));
	expect(cell("B", "marginal_cost")).toHaveTextContent(/^Curve · 1 point$/);
});

test("a text field set to an empty string reads as a dash", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [field("carrier", { value_type: "string", rank: 1 })],
		},
		rows: { generators: [generator("A", { carrier: "" })] },
	});

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	await screen.findByTestId(gridTestId.cell("A", "name"));
	expect(cell("A", "carrier")).toHaveTextContent(/^—$/);
});

test("a committable row shows the type's unit-commitment inputs by default", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				field("committable", { value_type: "bool", default: false, rank: 1 }),
				field("min_up_time", {
					group: "unit_commitment",
					value_type: "int",
					default: 0,
				}),
			],
		},
		rows: { generators: [generator("A", { committable: true })] },
	});

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	await screen.findByTestId(gridTestId.cell("A", "name"));
	expect(leafColumns()).toContain("min_up_time");
});

test("a small number keeps its digits, and minus zero reads as zero", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [field("efficiency", { group: "operation", rank: 1 })],
		},
		rows: {
			generators: [
				generator("A", { efficiency: 0.00001 }),
				generator("B", { efficiency: 1.2345678 }),
				generator("C", { efficiency: -0 }),
			],
		},
	});

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	await screen.findByTestId(gridTestId.cell("A", "name"));
	expect(cell("A", "efficiency")).toHaveTextContent(/^0\.00001$/);
	expect(cell("B", "efficiency")).toHaveTextContent(/^1\.234568$/);
	expect(cell("C", "efficiency")).toHaveTextContent(/^0$/);
});

test("a component named for an Object property reads its own value, not a series", async () => {
	// Arrange
	arrange({
		fields: { generators: GENERATOR_FIELDS },
		rows: { generators: [...GENERATORS, generator("constructor")] },
		series: SERIES,
	});

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	await screen.findByTestId(gridTestId.cell("constructor", "name"));
	expect(
		within(cell("constructor", "p_max_pu")).getByText("1", { exact: true }),
	).toBeVisible();
	expect(cell("constructor", "p_max_pu")).not.toHaveTextContent("Series");
	expect(cell("Z3 wind", "p_max_pu")).toHaveTextContent("24 steps");
});

test("the series shown are those of the version the rows were read at", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler({
			version_id: "v8",
			items: GENERATORS,
			total: GENERATORS.length,
			limit: null,
			offset: 0,
		}),
		getGetNetworkSeriesIndexMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			return {
				version_id: version ?? "v7",
				series: version === "v8" ? SERIES : {},
			};
		}),
	);

	// Act
	await open();

	// Assert
	await waitFor(() =>
		expect(cell("Z3 wind", "p_max_pu")).toHaveTextContent("24 steps"),
	);
});

test("a header names its field in a tooltip, and name's header shows no lock", async () => {
	// Act
	await open();

	// Assert
	const header = await screen.findByRole("columnheader", {
		name: /^marginal_cost/,
	});
	expect(within(header).getByTitle("Marginal cost")).toBeVisible();
	const name = screen.getByRole("columnheader", { name: /^name/ });
	expect(within(name).queryByRole("img")).toBeNull();
});

test("groups follow the design's order whatever their fields' ranks", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				field("efficiency", { group: "operation", rank: 1 }),
				field("bus", { value_type: "string", rank: 2 }),
			],
		},
		rows: { generators: GENERATORS },
	});

	// Act
	await open();

	// Assert
	expect(bands()).toEqual(["Identity", "Basics", "Operation"]);
	expect(leafColumns()).toEqual(["name", "bus", "efficiency"]);
});

test("a cell that holds a series reads its steps on a chip and opens no editor", async () => {
	// Arrange
	await open();
	const held = cell("Z3 wind", "p_max_pu");

	// Act
	await userEvent.dblClick(held);

	// Assert
	expect(
		within(held).getByRole("button", { name: "Series · 24 steps" }),
	).toBeVisible();
	expect(within(held).queryByRole("link")).toBeNull();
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

test("Filter rows matches a number as typed, without the grouping it shows", async () => {
	// Arrange
	await open();
	expect(cell("Z1 gas", "p_nom")).toHaveTextContent("1,600");

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"1600",
	);

	// Assert
	await waitFor(() => expect(shownNames()).toEqual(["Z1 gas", "Z2 gas"]));
});

test("Filter rows matches a default as it reads, and not a series' hidden value", async () => {
	// Arrange
	arrange({
		fields: { generators: GENERATOR_FIELDS },
		rows: {
			generators: GENERATORS.map((row) =>
				row.name === "Z3 wind" ? { ...row, p_max_pu: 0.123 } : row,
			),
		},
		series: SERIES,
	});
	await open();
	const box = screen.getByRole("searchbox", { name: "Filter rows" });

	// Act
	await userEvent.type(box, "False");

	// Assert
	await waitFor(() => expect(shownNames()).toHaveLength(5));

	// Act
	await userEvent.clear(box);
	await userEvent.type(box, "0.123");

	// Assert
	await waitFor(() => expect(shownNames()).toEqual([]));
});

test("a click on a column's header sorts the rows by it", async () => {
	// Arrange
	await open();

	// Act
	const header = await screen.findByRole("columnheader", {
		name: /^p_nom\b/,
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
		await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));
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

	test("Name sits under Basics, ticked and required, outside the totals", async () => {
		// Arrange
		await open();

		// Act
		const columns = await openColumns();

		// Assert
		const basics = within(columns.getByRole("group", { name: "Basics" }));
		const name = basics.getByRole("checkbox", { name: "Show Name (required)" });
		expect(name).toHaveAttribute("aria-checked", "true");
		expect(name).toHaveAttribute("aria-disabled", "true");
		expect(basics.getByText("2 of 2")).toBeVisible();
		expect(columns.getByText("7 of 8 shown")).toBeVisible();
	});

	test("a type with no Basics fields still lists Name under Basics, with no box for the group", async () => {
		// Arrange
		arrange({
			fields: {
				global_constraints: [
					field("constant", { group: "constraint", rank: 1 }),
				],
			},
			rows: {
				global_constraints: [
					{ component_type: "GlobalConstraint", name: "co2", constant: 1 },
				],
			},
		});
		await renderWithRouter({
			initialLocation: `${NETWORK}/components/global_constraints`,
		});
		await screen.findByTestId(gridTestId.cell("co2", "name"));

		// Act
		const columns = await openColumns();

		// Assert
		const basics = within(columns.getByRole("group", { name: "Basics" }));
		expect(
			basics.getByRole("checkbox", { name: "Show Name (required)" }),
		).toBeVisible();
		expect(
			basics.queryByRole("checkbox", { name: "Show all Basics columns" }),
		).toBeNull();
	});

	test("The Default view goes back to the type's defaults", async () => {
		// Arrange
		await open();
		const columns = await openColumns();
		await userEvent.click(
			columns.getByRole("checkbox", { name: "Show Carrier" }),
		);
		await waitFor(() => expect(leafColumns()).not.toContain("carrier"));

		// Act
		await userEvent.click(columns.getByRole("button", { name: /^View/ }));
		await userEvent.click(
			within(await screen.findByRole("menu")).getByRole("menuitemcheckbox", {
				name: /^Default/,
			}),
		);

		// Assert
		await waitFor(() => expect(leafColumns()).toContain("carrier"));
		expect(
			Object.keys(localStorage).filter((key) =>
				key.startsWith("conductor.columns."),
			),
		).toEqual([]);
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

	test("Reset column widths fits a column that was hidden when it is shown again", async () => {
		// Arrange
		await open();
		await screen.findByRole("columnheader", { name: /^carrier/ });
		const header = () => screen.getByRole("columnheader", { name: /^carrier/ });
		const fitted = header().style.width;
		const handle = header().querySelector(".ag-header-cell-resize");
		if (!(handle instanceof HTMLElement)) throw new Error("no resize handle");
		fireEvent.mouseDown(handle, { button: 0, clientX: 100, clientY: 10 });
		fireEvent.mouseMove(document, { button: 0, clientX: 400, clientY: 10 });
		fireEvent.mouseMove(document, { button: 0, clientX: 420, clientY: 10 });
		fireEvent.mouseUp(document, { button: 0, clientX: 420, clientY: 10 });
		await waitFor(() => expect(header().style.width).not.toBe(fitted));
		const columns = await openColumns();
		await userEvent.click(
			columns.getByRole("checkbox", { name: "Show Carrier" }),
		);
		await waitFor(() => expect(leafColumns()).not.toContain("carrier"));

		// Act
		await userEvent.click(
			columns.getByRole("button", { name: "Reset column widths" }),
		);
		await userEvent.click(
			columns.getByRole("checkbox", { name: "Show Carrier" }),
		);

		// Assert
		await waitFor(() => expect(header().style.width).toBe(fitted));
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

	test("a JSON array among several names is one literal name", async () => {
		// Arrange
		arrange({
			fields: { generators: GENERATOR_FIELDS },
			rows: {
				generators: [
					generator('["wind"]'),
					generator("wind"),
					generator("solar"),
				],
			},
		});

		// Act
		await renderWithRouter({
			initialLocation: `${NETWORK}/components/generators?only=%5B%22wind%22%5D&only=solar`,
		});

		// Assert
		await screen.findByTestId(gridTestId.cell("solar", "name"));
		expect(shownNames()).toEqual(['["wind"]', "solar"]);
	});

	test("a name given twice counts once", async () => {
		// Act
		await open(`${NETWORK}/components/generators?only=Z1%20gas&only=Z1%20gas`);

		// Assert
		expect(screen.getByText("Only 1 generators")).toBeVisible();
	});

	test("names that match no row show the no-match message, not an empty type", async () => {
		// Act
		await renderWithRouter({
			initialLocation: `${NETWORK}/components/generators?only=Z9`,
		});

		// Assert
		expect(
			await screen.findByText("No generators match these filters", {
				ignore: "[role=status]",
			}),
		).toBeVisible();
		expect(screen.queryByText("No generators in this network")).toBeNull();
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
		await screen.findByTestId(gridTestId.cell(name, "name"));
		expect(shownNames()).toEqual([name]);
		expect(screen.getByText("Only 1 generators")).toBeVisible();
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

describe("under a base path", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	test("two names still show those two rows", async () => {
		// Arrange
		vi.stubEnv("BASE_URL", "/tz-ps-conductor/");

		// Act
		await renderWithRouter({
			initialLocation: `/tz-ps-conductor${NETWORK}/components/generators?only=Z1%20gas&only=Z3%20wind`,
		});

		// Assert
		await screen.findByTestId(gridTestId.cell("Z3 wind", "name"));
		expect(shownNames()).toEqual(["Z1 gas", "Z3 wind"]);
		expect(screen.getByText("Only 2 generators")).toBeVisible();
	});

	test("a typed 1e3 is read back as the router rewrote it, 1000", async () => {
		// Arrange
		vi.stubEnv("BASE_URL", "/tz-ps-conductor/");

		// Act
		const { router } = await renderWithRouter({
			initialLocation: `/tz-ps-conductor${NETWORK}/components/generators?only=1e3`,
		});

		// Assert
		expect(
			await screen.findByText("No generators match these filters", {
				ignore: "[role=status]",
			}),
		).toBeVisible();
		expect(router.history.location.search).toBe("?only=1000");
	});
});

test("the folded filter filters the rows, says so on its button, and Escape clears before it closes", async () => {
	// Arrange
	await open();
	await userEvent.click(
		screen.getByRole("button", { name: "Show the filter" }),
	);
	const popout = within(
		await screen.findByRole("dialog", { name: "Filter rows" }),
	);

	// Act
	await userEvent.type(
		popout.getByRole("searchbox", { name: "Filter rows" }),
		"wind",
	);
	await waitFor(() => expect(shownNames()).toEqual(["Z3 wind"]));
	const filtered = screen.getByRole("button", {
		name: "Show the filter, rows filtered",
	});
	await userEvent.keyboard("{Escape}");
	const clearedOpen = screen.queryByRole("dialog", { name: "Filter rows" });
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(filtered).toBeVisible();
	expect(clearedOpen).not.toBeNull();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Filter rows" })).toBeNull(),
	);
	expect(screen.getByRole("searchbox", { name: "Filter rows" })).toHaveValue(
		"",
	);
	expect(shownNames()).toHaveLength(GENERATORS.length);
});

test("a new type opens with an empty filter and every row", async () => {
	// Arrange
	arrange({
		fields: {
			generators: GENERATOR_FIELDS,
			loads: [field("p_set", { rank: 1 })],
		},
		rows: {
			generators: GENERATORS,
			loads: [
				{ component_type: "Load", name: "L1", p_set: 1 },
				{ component_type: "Load", name: "L2", p_set: 2 },
			],
		},
	});
	await open();
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"wind",
	);
	await waitFor(() => expect(shownNames()).toEqual(["Z3 wind"]));

	// Act
	await userEvent.click(
		within(
			screen.getByRole("navigation", { name: "Component types" }),
		).getByRole("link", { name: /^Loads/ }),
	);

	// Assert
	await screen.findByTestId(gridTestId.cell("L1", "name"));
	expect(screen.getByRole("searchbox", { name: "Filter rows" })).toHaveValue(
		"",
	);
	expect(shownNames()).toEqual(["L1", "L2"]);
});

describe("the type switcher", () => {
	test("on a wide window is a menu while the list shows, as it is once the list is hidden", async () => {
		// Arrange
		const real = window.matchMedia;
		vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
			...real(query),
			matches: query === "(min-width: 64rem)",
		}));
		onTestFinished(() => {
			vi.mocked(window.matchMedia).mockRestore();
			useTypeList.setState({ hidden: false });
		});
		await open();
		const title = () => within(screen.getByRole("heading", { level: 1 }));
		const shown = title().getByRole("button", { name: /^Generators/ });

		// Act
		await userEvent.click(
			screen.getByRole("button", { name: "Hide components list" }),
		);

		// Assert
		expect(shown).toBeVisible();
		expect(title().getByRole("button", { name: /^Generators/ })).toBeVisible();
	});

	test("shows each type's edits in the draft, as the list does", async () => {
		// Arrange
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
			baseVersion: "v7",
			entries: [
				{ op: "create", type: "generators", name: "G9", id: "g9", body: {} },
			],
			series: {},
		});
		await open();

		// Act
		await userEvent.click(screen.getByRole("button", { name: /^Generators/ }));

		// Assert
		const menu = within(await screen.findByRole("menu"));
		expect(
			menu.getByRole("menuitem", { name: /^Generators/ }),
		).toHaveTextContent("1 edited in your draft");
		expect(
			menu.getByRole("menuitem", { name: /^Loads/ }),
		).not.toHaveTextContent("edited in your draft");
	});

	test("lists the types with their counts and opens the one picked", async () => {
		// Arrange
		const { router } = await open();

		// Act
		await userEvent.click(screen.getByRole("button", { name: /^Generators/ }));
		const menu = within(await screen.findByRole("menu"));
		expect(menu.getByRole("menuitem", { name: /^Generators/ })).toHaveAttribute(
			"aria-current",
			"page",
		);
		await userEvent.click(menu.getByRole("menuitem", { name: /^Loads\s*20/ }));

		// Assert
		await waitFor(() =>
			expect(router.state.location.pathname).toBe(
				`${NETWORK}/components/loads`,
			),
		);
	});

	test("Show advanced types in the switcher reveals the same types as the list", async () => {
		// Arrange
		await open();
		await userEvent.click(screen.getByRole("button", { name: /^Generators/ }));
		const menu = within(await screen.findByRole("menu"));
		expect(menu.queryByRole("menuitem", { name: /^Line types/ })).toBeNull();

		// Act
		await userEvent.click(
			menu.getByRole("menuitem", { name: "Show advanced types" }),
		);

		// Assert
		expect(
			await menu.findByRole("menuitem", { name: /^Line types/ }),
		).toBeVisible();
		expect(
			menu.getByRole("menuitem", { name: "Hide advanced types" }),
		).toBeVisible();
	});

	test("on an earlier version, its items open that version's types", async () => {
		// Arrange
		await renderWithRouter({
			initialLocation: `${NETWORK}/versions/v3/components/generators`,
		});
		await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));

		// Act
		await userEvent.click(screen.getByRole("button", { name: /^Generators/ }));

		// Assert
		const menu = within(await screen.findByRole("menu"));
		expect(menu.getByRole("menuitem", { name: /^Loads/ })).toHaveAttribute(
			"href",
			`${NETWORK}/versions/v3/components/loads`,
		);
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
			screen.getByRole("menuitem", { name: /^CSV \(shown columns\)\s*8$/ }),
		);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(await screen.findByText("Exported 3 rows as CSV")).toBeVisible();
		expect(screen.getByText("Filtered view: 3 of 5 generators")).toBeVisible();
		expect(downloads[0]?.fileName).toBe("generators-filtered.csv");
		expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
			'"name","bus","carrier","p_nom","p_nom_extendable","marginal_cost","efficiency","p_max_pu"',
			'"Z1 gas","Z1","gas","1600","","","0.5",""',
			'"Z2 gas","Z2","gas","1600","","60","",""',
			'"Z3 wind","Z3","wind","900","","","","series · 24"',
		]);
	});

	test("CSV sends results_exported for the grid, tabled by the type, once", async () => {
		// Arrange
		const track = startUserpilot();
		await open();

		// Act
		await exportAs(/^CSV \(shown columns\)\s*8$/);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
		expect(track.mock.calls).toEqual([
			["results_exported", { what: "grid", table: "generator" }],
		]);
	});

	test("a filter that hides no row still counts the view as filtered", async () => {
		// Arrange
		await open();
		await userEvent.type(
			screen.getByRole("searchbox", { name: "Filter rows" }),
			"False",
		);

		// Act
		await userEvent.click(screen.getByRole("button", { name: "Export" }));

		// Assert
		expect(await screen.findByText("Filtered: 5 of 5 rows")).toBeVisible();
		await userEvent.click(
			screen.getByRole("menuitem", { name: /^CSV \(shown columns\)\s*8$/ }),
		);
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(downloads[0]?.fileName).toBe("generators-filtered.csv");
	});

	test("Export counts one row in the singular", async () => {
		// Arrange
		arrange({
			fields: { generators: GENERATOR_FIELDS },
			rows: { generators: [generator("Z1 gas")] },
		});
		await open();

		// Act
		await userEvent.click(screen.getByRole("button", { name: "Export" }));

		// Assert
		expect(await screen.findByText("All 1 row")).toBeVisible();
	});

	test("a filter counts the rows it keeps of the type's one row in the singular", async () => {
		// Arrange
		arrange({
			fields: { generators: GENERATOR_FIELDS },
			rows: { generators: [generator("Z1 gas")] },
		});
		await open();
		await userEvent.type(
			screen.getByRole("searchbox", { name: "Filter rows" }),
			"gas",
		);

		// Act
		await userEvent.click(screen.getByRole("button", { name: "Export" }));

		// Assert
		expect(await screen.findByText("Filtered: 1 of 1 row")).toBeVisible();
	});

	test("a curve exports as the label the import skips", async () => {
		// Arrange
		arrange({
			fields: { generators: GENERATOR_FIELDS },
			rows: {
				generators: [
					generator("Z1 gas", { marginal_cost: { "0": 10, "50": 20 } }),
				],
			},
		});
		await open();

		// Act
		await exportAs(/^CSV \(shown columns\)/);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect((await downloads[0]?.text)?.split(/\r?\n/)[1]).toContain(
			'"curve · 2 points"',
		);
	});

	test("an unbounded number still exports as Infinity", async () => {
		// Arrange
		arrange({
			fields: {
				generators: [
					field("p_nom_max", {
						group: "capacity",
						default: "Infinity",
						rank: 1,
					}),
				],
			},
			rows: {
				generators: [
					generator("A", { p_nom_max: "Infinity" }),
					generator("B", { p_nom_max: "-Infinity" }),
				],
			},
		});
		await renderWithRouter({
			initialLocation: `${NETWORK}/components/generators`,
		});
		await screen.findByTestId(gridTestId.cell("A", "name"));

		// Act
		await exportAs(/^CSV \(shown columns\)/);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		const lines = (await downloads[0]?.text)?.split(/\r?\n/) ?? [];
		expect(lines.slice(0, 3)).toEqual([
			'"name","p_nom_max"',
			'"A","Infinity"',
			'"B","\'-Infinity"',
		]);
	});

	test("CSV of all columns adds the hidden ones", async () => {
		// Arrange
		await open();

		// Act
		await exportAs(/^CSV \(all columns\)\s*9$/);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(downloads[0]?.fileName).toBe("generators.csv");
		expect((await downloads[0]?.text)?.split(/\r?\n/)[0]).toBe(
			'"name","bus","carrier","p_nom","p_nom_extendable","p_nom_max","marginal_cost","efficiency","p_max_pu"',
		);
	});
});

test("an empty type on the latest version draws its columns and Add a row, with no message", async () => {
	// Arrange
	arrange({
		fields: { stores: [field("e_nom", { group: "capacity", rank: 1 })] },
		rows: {},
	});

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/components/stores` });

	// Assert
	expect(
		await screen.findByRole("columnheader", { name: "e_nom" }),
	).toBeVisible();
	expect(screen.getByRole("button", { name: "Add a store" })).toBeVisible();
	expect(screen.queryByText("No stores in this network")).toBeNull();
	expect(screen.queryByText("About Store.")).toBeNull();
});

test("an empty type on an earlier version gives only its description", async () => {
	// Arrange
	arrange({
		fields: { stores: [field("e_nom", { group: "capacity", rank: 1 })] },
		rows: {},
		versionRows: {},
	});

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3/components/stores`,
	});

	// Assert
	expect(await screen.findByText("About Store.")).toBeVisible();
	expect(screen.queryByRole("button", { name: /^Add an? / })).toBeNull();
	expect(screen.queryByText("No stores in this network")).toBeNull();
});

test("an empty type on an earlier version with no description says nothing", async () => {
	// Arrange
	arrange({
		types: PYPSA.map((each) =>
			each.url_token === "stores" ? { ...each, description: "" } : each,
		),
		fields: { stores: [field("e_nom", { group: "capacity", rank: 1 })] },
		rows: {},
		versionRows: {},
	});

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/versions/v3/components/stores`,
	});

	// Assert
	expect(
		await screen.findByRole("grid", { name: /Stores/ }),
	).toBeInTheDocument();
	expect(screen.queryByText("No rows to show")).toBeNull();
});

test("Full view takes the page over, and Escape leaves it", async () => {
	// Arrange
	await open();
	expect(
		screen.queryByRole("dialog", { name: "Generators, full view" }),
	).toBeNull();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));

	// Assert
	expect(
		screen.getByRole("dialog", { name: "Generators, full view" }),
	).toBeVisible();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(
		screen.queryByRole("dialog", { name: "Generators, full view" }),
	).toBeNull();
	expect(screen.getByRole("button", { name: "Full view" })).toHaveFocus();
});

test("Full view fills the window under the map's bar, naming Components, and Exit full view hands focus back", async () => {
	// Arrange
	await open();
	const trigger = screen.getByRole("button", { name: "Full view" });

	// Act
	await userEvent.click(trigger);

	// Assert
	const full = screen.getByRole("dialog", { name: "Generators, full view" });
	expect(within(full).getByRole("link", { name: "Conductor" })).toBeVisible();
	expect(within(full).getByText("Components")).toBeVisible();
	expect(full).toHaveFocus();
	expect(screen.queryByRole("button", { name: "Full view" })).toBeNull();

	// Act
	await userEvent.click(
		within(full).getByRole("button", { name: "Exit full view" }),
	);

	// Assert
	expect(
		screen.queryByRole("dialog", { name: "Generators, full view" }),
	).toBeNull();
	expect(screen.getByRole("button", { name: "Full view" })).toHaveFocus();
});

test("Escape leaves Full view from a cell of the grid", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	const [cell] = screen.getAllByRole("gridcell");
	if (cell === undefined) throw new Error("the grid drew no cells");
	await userEvent.click(cell);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(
		screen.queryByRole("dialog", { name: "Generators, full view" }),
	).toBeNull();
});

test("in Full view, Escape in Filter rows first clears the filter, then leaves Full view", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	const filter = screen.getByRole("searchbox", { name: "Filter rows" });
	await userEvent.type(filter, "zzz");
	const full = () =>
		screen.queryByRole("dialog", { name: "Generators, full view" });

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(filter).toHaveValue("");
	await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
	expect(full()).toBeVisible();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(full()).toBeNull());
});

test("while the rows load, Columns and Export wait", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler(async () => {
			await delay("infinite");
			throw new Error("never answered");
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	expect(
		await screen.findByRole("button", { name: /^Columns/ }),
	).toBeDisabled();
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
		const boxes = screen.queryAllByRole("checkbox");
		expect(boxes).not.toHaveLength(0);
		for (const box of boxes)
			expect(box).toHaveAttribute("aria-readonly", "true");
		await waitFor(() => expect(downloads).toHaveLength(1));
	});
});

test.each([
	[
		`${NETWORK}/components/generators`,
		`${NETWORK}/components/generators/series`,
	],
	[
		`${NETWORK}/versions/v3/components/generators`,
		`${NETWORK}/versions/v3/components/generators/series`,
	],
])(
	"a header's series badge on %s opens that attribute's series page",
	async (path, page) => {
		// Arrange
		const user = userEvent.setup();
		server.use(
			getGetNetworkSeriesMockHandler(({ request }) => ({
				version_id: new URL(request.url).searchParams.get("version") ?? "v7",
				timesteps: [],
				series: {},
			})),
		);
		const { router } = await open(path);

		// Act
		await user.click(await screen.findByRole("link", { name: "1 series" }));

		// Assert
		await waitFor(() => expect(router.state.location.pathname).toBe(page));
		expect(router.state.location.search).toEqual({ attribute: "p_max_pu" });
	},
);
