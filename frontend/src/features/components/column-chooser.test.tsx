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
	field("p_nom_max", { group: "capacity" }),
	field("efficiency", { group: "operation", default: 1 }),
];

const ROWS = [
	{
		component_type: "Generator",
		name: "G1",
		bus: "Z1",
		carrier: "gas",
		p_nom: 100,
		efficiency: 0.5,
	},
] as ComponentBody[];

beforeEach(() => {
	localStorage.clear();
	arrange({ fields: { generators: FIELDS }, rows: { generators: ROWS } });
});

async function openColumns() {
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("G1", "name"));
	await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));
	return within(await screen.findByRole("dialog", { name: "Columns" }));
}

const picks = (track: ReturnType<typeof startUserpilot>) =>
	track.mock.calls.filter(([event]) => event === "column_picked");

test("the one column ticked while the menu is open is sent, by name, once it closes", async () => {
	// Arrange
	const track = startUserpilot();
	const columns = await openColumns();
	const box = columns.getByRole("checkbox", { name: "Show P nom max" });
	expect(box).not.toBeChecked();

	// Act
	await userEvent.click(box);
	expect(picks(track)).toEqual([]);
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(picks(track)).toEqual([
			[
				"column_picked",
				{
					grid: "components",
					component_type: "generators",
					shown: 1,
					hidden: 0,
					column: "p_nom_max",
				},
			],
		]),
	);
});

test("several columns ticked are counted, naming none, and one ticked back counts as none", async () => {
	// Arrange
	const track = startUserpilot();
	const columns = await openColumns();
	const box = (name: string) =>
		columns.getByRole("checkbox", { name: `Show ${name}` });
	expect(box("Efficiency")).toBeChecked();
	expect(box("Carrier")).toBeChecked();

	// Act
	await userEvent.click(box("P nom max"));
	await userEvent.click(box("Efficiency"));
	await userEvent.click(box("Carrier"));
	await userEvent.click(box("Carrier"));
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(picks(track)).toEqual([
			[
				"column_picked",
				{
					grid: "components",
					component_type: "generators",
					shown: 1,
					hidden: 1,
				},
			],
		]),
	);
});

test("closing the menu with nothing ticked sends nothing", async () => {
	// Arrange
	const track = startUserpilot();
	await openColumns();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Columns" })).toBeNull(),
	);
	expect(picks(track)).toEqual([]);
});

test("Reset column widths is sent as a reset", async () => {
	// Arrange
	const track = startUserpilot();
	const columns = await openColumns();

	// Act
	await userEvent.click(
		columns.getByRole("button", { name: "Reset column widths" }),
	);

	// Assert
	await waitFor(() =>
		expect(track).toHaveBeenCalledWith("column_resized", {
			grid: "components",
			how: "reset_widths",
		}),
	);
});

test("a column whose name is not a plain token is still sent, without its name", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("cap[region=north]", { group: "capacity" }),
			],
		},
		rows: { generators: ROWS },
	});
	const track = startUserpilot();
	const columns = await openColumns();

	// Act
	await userEvent.click(columns.getByRole("checkbox", { name: /^Show Cap/ }));
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(picks(track)).toEqual([
			[
				"column_picked",
				{
					grid: "components",
					component_type: "generators",
					shown: 1,
					hidden: 0,
				},
			],
		]),
	);
});
