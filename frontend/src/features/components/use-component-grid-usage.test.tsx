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
import { startUserpilot } from "@/test/usage-events";

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("carrier", { value_type: "string", rank: 2 }),
	field("p_nom", { group: "capacity", default: 0, rank: 3 }),
];

const generator = (name: string, carrier: string, p_nom: number) =>
	({
		component_type: "Generator",
		name,
		bus: "Z1",
		carrier,
		p_nom,
	}) as ComponentBody;

const ROWS = [
	generator("G1", "gas", 100),
	generator("G2", "wind", 0),
	generator("G3", "wind", 50),
];

beforeEach(() => {
	localStorage.clear();
	arrange({ fields: { generators: FIELDS }, rows: { generators: ROWS } });
});

async function open() {
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("G1", "name"));
}

async function openFilter(column: string) {
	await userEvent.click(
		screen.getByRole("button", { name: new RegExp(`^Filter ${column}\\b`) }),
	);
	return within(
		await screen.findByRole("dialog", { name: `Filter ${column}` }),
	);
}

// Past the settle time, after which a burst of events is sent.
const SETTLED = { timeout: 3000 };

const filtered = (track: ReturnType<typeof startUserpilot>) =>
	track.mock.calls.filter(([event]) => event === "grid_filtered");

test("a value ticked off a column's checklist is sent once, as a filter by value, with the rows it leaves", async () => {
	// Arrange
	const track = startUserpilot();
	await open();
	const popover = await openFilter("carrier");

	// Act
	await userEvent.click(popover.getByRole("checkbox", { name: /^wind/ }));
	await userEvent.click(popover.getByRole("checkbox", { name: /^gas/ }));
	await userEvent.click(popover.getByRole("checkbox", { name: /^gas/ }));

	// Assert
	await waitFor(() =>
		expect(filtered(track)).toEqual([
			[
				"grid_filtered",
				{
					grid: "components",
					kind: "values",
					filters: 1,
					rows_shown: 1,
					cleared: "no",
				},
			],
		]),
	);
});

test("a number filter is sent as one, and removing its chip as cleared", async () => {
	// Arrange
	const track = startUserpilot();
	await open();
	const popover = await openFilter("p_nom");
	await userEvent.click(popover.getByRole("button", { name: "Not zero" }));
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(filtered(track)).toHaveLength(1));

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Remove the p_nom filter" }),
	);

	// Assert
	await waitFor(() =>
		expect(filtered(track)).toEqual([
			[
				"grid_filtered",
				{
					grid: "components",
					kind: "number",
					filters: 1,
					rows_shown: 2,
					cleared: "no",
				},
			],
			[
				"grid_filtered",
				{
					grid: "components",
					kind: "number",
					filters: 0,
					rows_shown: 3,
					cleared: "yes",
				},
			],
		]),
	);
});

test("typing in Filter rows is sent once, as a search counted beside the column filters", async () => {
	// Arrange
	const track = startUserpilot();
	await open();
	const popover = await openFilter("carrier");
	await userEvent.click(popover.getByRole("checkbox", { name: /^gas/ }));
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(filtered(track)).toHaveLength(1));

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"G3",
	);

	// Assert
	await waitFor(() =>
		expect(filtered(track).at(-1)).toEqual([
			"grid_filtered",
			{
				grid: "components",
				kind: "search",
				filters: 2,
				rows_shown: 1,
				cleared: "no",
			},
		]),
	);
	expect(filtered(track)).toHaveLength(2);
});

test("a header click on the grid is sent as a sort", async () => {
	// Arrange
	const track = startUserpilot();
	await open();
	const header = screen.getByRole("columnheader", { name: /^carrier/ });

	// Act
	await userEvent.click(within(header).getByText("carrier"));

	// Assert
	await waitFor(() =>
		expect(track).toHaveBeenCalledWith("grid_sorted", {
			grid: "components",
			direction: "asc",
		}),
	);
});

test("a search the page clears to show a new row is not sent as the person's", async () => {
	// Arrange
	const track = startUserpilot();
	await open();
	const search = screen.getByRole("searchbox", { name: "Filter rows" });
	await userEvent.type(search, "G3");
	await waitFor(() => expect(filtered(track)).toHaveLength(1));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add generator" }));

	// Assert
	await waitFor(() => expect(search).toHaveValue(""));
	await waitFor(
		() =>
			expect(
				track.mock.calls.filter(([event]) => event === "components_added"),
			).toHaveLength(1),
		SETTLED,
	);
	await new Promise((resolve) => setTimeout(resolve, SETTLED.timeout));
	expect(filtered(track)).toHaveLength(1);
});
