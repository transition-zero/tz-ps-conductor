import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { arrange, field, NETWORK } from "@/test/components";
import { mapHandlers, networkMap } from "@/test/network-map";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("carrier", { value_type: "string", rank: 2 }),
	field("p_nom", { group: "capacity", default: 0, rank: 3 }),
];

const generator = (name: string) =>
	({
		component_type: "Generator",
		name,
		bus: "Z1",
		carrier: "gas",
		p_nom: 100,
	}) as ComponentBody;

// Past the settle time, after which a burst of edits is sent.
const SETTLED = { timeout: 3000 };

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: [generator("G1"), generator("G2")] },
	});
	server.use(
		...mapHandlers(() =>
			networkMap({
				buses: [{ name: "Z1", x: 10, y: 54 }],
				generators: [
					{ name: "G1", bus: "Z1", carrier: "gas", p_nom: 100 },
					{ name: "G2", bus: "Z1", carrier: "gas", p_nom: 100 },
				],
			}),
		),
	);
});

const table = () =>
	within(screen.getByRole("region", { name: "Component table" }));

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
	await table().findByTestId(gridTestId.cell("G1", "name"));
}

test.each([
	["Add button", "Add generator", "toolbar"],
	["row under the table", "Add a generator", "footer"],
])(
	"a row added from the table's %s is sent from the map table",
	async (_, button, from) => {
		// Arrange
		const track = startUserpilot();
		await openTable();

		// Act
		await userEvent.click(table().getByRole("button", { name: button }));

		// Assert
		await waitFor(
			() =>
				expect(track).toHaveBeenCalledWith("components_added", {
					via: "row",
					grid: "map_table",
					from,
					component_type: "generators",
					count: 1,
				}),
			SETTLED,
		);
	},
);

test("Open in Components sends component_type_opened from the map table", async () => {
	// Arrange
	const track = startUserpilot();
	await openTable();

	// Act
	await userEvent.click(
		table().getByRole("link", { name: "Open in Components" }),
	);

	// Assert
	expect(track).toHaveBeenCalledWith("component_type_opened", {
		component_type: "generators",
		advanced: "no",
		via: "map_table",
	});
});

test("a cell typed in the table is sent from the map table", async () => {
	// Arrange
	const track = startUserpilot();
	await openTable();
	await userEvent.dblClick(table().getByTestId(gridTestId.cell("G1", "p_nom")));
	const input = await screen.findByRole("textbox", { name: "P nom of G1" });
	await userEvent.clear(input);

	// Act
	await userEvent.type(input, "150{Enter}");

	// Assert
	await waitFor(
		() =>
			expect(track).toHaveBeenCalledWith("components_edited", {
				via: "grid_cell",
				grid: "map_table",
				component_type: "generators",
				cells: 1,
			}),
		SETTLED,
	);
});

test("the inspector sends panel_toggled as it opens and closes, and its Apply is sent from it", async () => {
	// Arrange
	const track = startUserpilot();
	await openTable();
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: table().getByTestId(gridTestId.cell("G1", "name")),
	});
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Edit…",
		}),
	);
	const aside = within(await screen.findByRole("complementary"));
	const power = await aside.findByRole("textbox", { name: /^p_nom$/ });
	await userEvent.clear(power);
	await userEvent.type(power, "150");

	// Act
	await userEvent.click(aside.getByRole("button", { name: "Apply to draft" }));
	await waitFor(
		() =>
			expect(track).toHaveBeenCalledWith("components_edited", {
				via: "inspector",
				grid: "map_table",
				component_type: "generators",
				cells: 1,
			}),
		SETTLED,
	);
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(
			track.mock.calls.filter(
				([name, properties]) =>
					name === "panel_toggled" && properties.panel === "inspector",
			),
		).toEqual([
			["panel_toggled", { panel: "inspector", open: "yes" }],
			["panel_toggled", { panel: "inspector", open: "no" }],
		]),
	);
});
