import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { arrange, field, NETWORK } from "@/test/components";
import { findCellOf } from "@/test/grid-rows";
import { named, rightClick } from "@/test/maplibre";
import { mapHandlers, networkMap } from "@/test/network-map";
import {
	act,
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
];

const generator = (name: string, carrier: string, bus: string) =>
	({
		component_type: "Generator",
		name,
		bus,
		carrier,
		p_nom: 100,
	}) as ComponentBody;

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [generator("G1", "gas", "Z1"), generator("G2", "wind", "Z2")],
		},
	});
	server.use(
		...mapHandlers(() =>
			networkMap({
				buses: [
					{ name: "Z1", x: 10, y: 54 },
					{ name: "Z2", x: 11, y: 55 },
				],
				generators: [
					{ name: "G1", bus: "Z1", carrier: "gas", p_nom: 100 },
					{ name: "G2", bus: "Z2", carrier: "wind", p_nom: 100 },
				],
			}),
		),
	);
});

const table = () => screen.getByRole("region", { name: "Component table" });

function shownNames() {
	const at = (cell: HTMLElement) =>
		Number(cell.closest("[role=row]")?.getAttribute("aria-rowindex"));
	return within(table())
		.queryAllByRole("gridcell")
		.filter((cell) => cell.getAttribute("col-id") === "name")
		.sort((a, b) => at(a) - at(b))
		.map((cell) => cell.textContent);
}

const shows = (...names: string[]) =>
	waitFor(() => expect(shownNames()).toEqual(names));

async function openTable() {
	const rendered = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await screen.findByTestId("map");
	await userEvent.click(screen.getByRole("button", { name: "Split" }));
	await userEvent.click(
		within(screen.getByRole("group", { name: "Component types" })).getByRole(
			"button",
			{ name: /^Generators/ },
		),
	);
	await shows("G1", "G2");
	return rendered;
}

async function hideWind() {
	await userEvent.click(
		await within(table()).findByRole("button", {
			name: /^Filter carrier\b/,
		}),
	);
	const popover = within(
		await screen.findByRole("dialog", { name: "Filter carrier" }),
	);
	await userEvent.click(popover.getByRole("checkbox", { name: /^wind/ }));
	await userEvent.keyboard("{Escape}");
}

test("unticking a value in a Map table header hides its rows behind a chip, and removing the chip shows them", async () => {
	// Arrange
	await openTable();

	// Act
	await hideWind();

	// Assert
	await shows("G1");
	const chips = within(table()).getByRole("list", { name: "Column filters" });
	expect(chips).toHaveTextContent("carrier");

	// Act
	await userEvent.click(
		within(table()).getByRole("button", { name: "Remove the carrier filter" }),
	);

	// Assert
	await shows("G1", "G2");
});

test("selecting a component the Map table's filters hide clears them and shows its row", async () => {
	// Arrange
	const { router } = await openTable();
	await hideWind();
	await shows("G1");

	// Act
	act(() => router.history.push(`${NETWORK}/map?selected=generators/G2`));

	// Assert
	await shows("G1", "G2");
	expect(
		within(table()).queryByRole("list", { name: "Column filters" }),
	).toBeNull();
	await waitFor(() =>
		expect(
			within(table())
				.getByTestId(gridTestId.cell("G2", "name"))
				.closest("[role=row]"),
		).toHaveAttribute("aria-selected", "true"),
	);
});

test("a type the map picks drops the Map table's column filters", async () => {
	// Arrange
	const { router } = await openTable();
	await hideWind();
	await shows("G1");

	// Act
	act(() => router.history.push(`${NETWORK}/map?selected=buses/Z1`));
	await waitFor(() =>
		expect(
			within(screen.getByRole("group", { name: "Component types" })).getByRole(
				"button",
				{ name: /^Buses/ },
			),
		).toHaveAttribute("aria-pressed", "true"),
	);
	act(() => router.history.push(`${NETWORK}/map?selected=generators/G1`));

	// Assert
	await shows("G1", "G2");
	expect(
		within(table()).queryByRole("list", { name: "Column filters" }),
	).toBeNull();
});

test("a value unticked under a bus filter stays hidden alone once the bus filter goes", async () => {
	// Arrange
	await openTable();
	rightClick("buses", named("buses", "Z2"));
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Show in table",
		}),
	);
	await userEvent.click(
		within(screen.getByRole("group", { name: "Component types" })).getByRole(
			"button",
			{ name: /^Generators/ },
		),
	);
	await shows("G2");
	await hideWind();
	await shows();

	// Act
	await userEvent.click(
		within(table()).getByRole("button", { name: "Clear filter" }),
	);

	// Assert
	await shows("G1");
});

test("Open in Components carries the Map table's column filters", async () => {
	// Arrange
	const { router } = await openTable();
	await hideWind();
	await shows("G1");

	// Act
	await userEvent.click(
		within(table()).getByRole("link", { name: "Open in Components" }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			`${NETWORK}/components/generators`,
		),
	);
	const grid = await screen.findByRole("grid", { name: "Generators" });
	await within(grid).findByTestId(gridTestId.cell("G1", "name"));
	expect(within(grid).queryByTestId(gridTestId.cell("G2", "name"))).toBeNull();
	expect(
		screen.getByRole("list", { name: "Column filters" }),
	).toHaveTextContent("carrier");
});

test("switching the Map table's type drops its column filters", async () => {
	// Arrange
	await openTable();
	await hideWind();
	await shows("G1");
	const types = within(screen.getByRole("group", { name: "Component types" }));

	// Act
	await userEvent.click(types.getByRole("button", { name: /^Buses/ }));
	await userEvent.click(types.getByRole("button", { name: /^Generators/ }));

	// Assert
	await shows("G1", "G2");
});

test("the Map table's name column filters from its header", async () => {
	// Arrange
	await openTable();
	await userEvent.click(
		await within(table()).findByRole("button", { name: /^Filter name\b/ }),
	);
	const popover = within(
		await screen.findByRole("dialog", { name: "Filter name" }),
	);

	// Act
	await userEvent.click(popover.getByRole("checkbox", { name: /^G2/ }));

	// Assert
	await shows("G1");
});

test("reopening the Map table on its own type keeps its column filters", async () => {
	// Arrange
	await openTable();
	await hideWind();
	await shows("G1");
	await userEvent.click(
		within(table()).getByRole("button", { name: "Close table" }),
	);

	// Act
	await userEvent.click(
		within(screen.getByRole("group", { name: "Component types" })).getByRole(
			"button",
			{ name: /^Generators/ },
		),
	);

	// Assert
	await shows("G1");
});

test("coming back to the Map drops the table's column filters", async () => {
	// Arrange
	const { router } = await openTable();
	await hideWind();
	await shows("G1");
	act(() => router.history.push(`${NETWORK}/components/generators`));
	await waitFor(() => expect(screen.queryByTestId("map")).toBeNull());

	// Act
	act(() => router.history.push(`${NETWORK}/map?selected=generators/G1`));

	// Assert
	await screen.findByTestId("map");
	await shows("G1", "G2");
});

test("when the Map table's filters hide every row, it says which and Clear filters brings the rows back with focus", async () => {
	// Arrange
	await openTable();
	await userEvent.click(
		await within(table()).findByRole("button", { name: /^Filter name\b/ }),
	);
	const popover = within(
		await screen.findByRole("dialog", { name: "Filter name" }),
	);
	await userEvent.click(popover.getByRole("checkbox", { name: /^Select all/ }));
	await userEvent.keyboard("{Escape}");
	await shows();
	expect(
		within(table()).getByText("No generators match these filters"),
	).toBeVisible();

	// Act
	await userEvent.click(
		within(table()).getByRole("button", { name: "Clear filters" }),
	);

	// Assert
	await shows("G1", "G2");
	await waitFor(() =>
		expect(
			table().querySelector("[role=grid]")?.contains(document.activeElement),
		).toBe(true),
	);
});

test("a row added under a column filter that hides it clears the filters and takes focus", async () => {
	// Arrange
	await openTable();
	await userEvent.click(
		await within(table()).findByRole("button", { name: /^Filter p_nom\b/ }),
	);
	const popover = within(
		await screen.findByRole("dialog", { name: "Filter p_nom" }),
	);
	await userEvent.click(popover.getByRole("button", { name: "Not zero" }));
	await userEvent.keyboard("{Escape}");
	await shows("G1", "G2");

	// Act
	await userEvent.click(
		within(table()).getByRole("button", { name: "Add a generator" }),
	);

	// Assert
	await waitFor(async () =>
		expect(await findCellOf("New generator 1", "name")).toHaveFocus(),
	);
	expect(
		within(table()).queryByRole("list", { name: "Column filters" }),
	).toBeNull();
});
