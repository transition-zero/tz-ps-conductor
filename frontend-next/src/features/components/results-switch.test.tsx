import type {
	ComponentBody,
	ComponentOutputs,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { delay, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { arrange, field, NETWORK, type } from "@/test/components";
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
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 2 }),
	field("p_nom_opt", {
		group: "capacity",
		unit: "MW",
		default: 0,
		rank: 1,
		pairedInput: "p_nom",
	}),
	field("p_nom_max", { group: "capacity", unit: "MW", rank: 3 }),
	field("p_max_pu", { group: "operation", default: 1, rank: 4 }),
	field("p", {
		group: "operation",
		unit: "MW",
		rank: 2,
		pairedInput: null,
	}),
];

const ROWS = [
	{ component_type: "Generator", name: "Z1 wind", bus: "Z1", p_nom: 1200 },
	{ component_type: "Generator", name: "Z1 gas", bus: "Z1", p_nom: 850 },
] as ComponentBody[];

const SOLVED: ComponentOutputs = {
	status: "succeeded",
	values: { "Z1 wind": { p_nom_opt: 1842.6 }, "Z1 gas": { p_nom_opt: 850 } },
	series: { "Z1 wind": { p: 24 }, "Z1 gas": { p: 24 } },
};

function leafColumns() {
	return screen
		.getAllByRole("columnheader")
		.map((header) => header.getAttribute("col-id") ?? "")
		.filter(
			(id) =>
				!id.startsWith("group:") && !id.includes("ag-Grid-SelectionColumn"),
		);
}

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

async function open(outputs?: ComponentOutputs) {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		...(outputs && { outputs: { generators: outputs } }),
	});
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(
		gridTestId.cell("Z1 wind", "name"),
		{},
		{ timeout: 5000 },
	);
}

beforeEach(() => {
	localStorage.clear();
});

test("a solved version shows each output beside the input it pairs with, under Results on", async () => {
	// Act
	await open(SOLVED);

	// Assert
	expect(screen.getByRole("switch", { name: "Results" })).toBeChecked();
	expect(leafColumns()).toEqual([
		"name",
		"bus",
		"p_nom",
		"p_nom_opt",
		"p_nom_max",
		"p_max_pu",
		"p",
	]);
	expect(cell("Z1 wind", "p_nom_opt")).toHaveTextContent("1,842.6");
	expect(cell("Z1 wind", "p")).toHaveTextContent("Series · 24 steps");
});

test("turning Results off hides the outputs", async () => {
	// Arrange
	await open(SOLVED);

	// Act
	await userEvent.click(screen.getByRole("switch", { name: "Results" }));

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toEqual([
			"name",
			"bus",
			"p_nom",
			"p_nom_max",
			"p_max_pu",
		]),
	);
});

test("a version no solve wrote starts with Results off, and on shows its outputs empty", async () => {
	// Arrange
	await open();
	const results = screen.getByRole("switch", { name: "Results" });
	expect(results).not.toBeChecked();
	expect(leafColumns()).not.toContain("p_nom_opt");

	// Act
	await userEvent.click(results);

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("p_nom_opt"));
	expect(cell("Z1 wind", "p_nom_opt")).toHaveTextContent("—");
});

test("a type with no output fields has no Results switch", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS.filter((each) => !each.is_output) },
		rows: { generators: ROWS },
	});

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(
		gridTestId.cell("Z1 wind", "name"),
		{},
		{ timeout: 5000 },
	);

	// Assert
	expect(screen.queryByRole("switch", { name: "Results" })).toBeNull();
});

test("Columns lists the outputs only while Results is on, and a choice made without them keeps them", async () => {
	// Arrange
	await open(SOLVED);
	await userEvent.click(screen.getByRole("switch", { name: "Results" }));
	await userEvent.click(screen.getByRole("button", { name: "Columns" }));
	const columns = within(
		await screen.findByRole("dialog", { name: "Columns" }),
	);
	expect(
		columns.queryByRole("checkbox", { name: "Show P nom opt" }),
	).toBeNull();

	// Act
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show P nom max" }),
	);
	await userEvent.keyboard("{Escape}");
	await userEvent.click(screen.getByRole("switch", { name: "Results" }));

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("p_nom_opt"));
	expect(leafColumns()).not.toContain("p_nom_max");
});

test("a type that ranks none of its outputs shows each one whose input shows", async () => {
	// Arrange
	const unranked = FIELDS.map((each) =>
		each.is_output ? { ...each, default_rank: null } : each,
	);
	arrange({
		framework: "calliope",
		fields: { generators: unranked },
		rows: { generators: ROWS },
		outputs: { generators: SOLVED },
	});

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(
		gridTestId.cell("Z1 wind", "name"),
		{},
		{ timeout: 5000 },
	);

	// Assert
	expect(leafColumns()).toContain("p_nom_opt");
	expect(leafColumns()).not.toContain("p");
});

test("a column choice kept from before the type had outputs still shows its ranked outputs", async () => {
	// Arrange
	localStorage.setItem(
		"conductor.columns.pypsa/generators",
		JSON.stringify(["bus", "p_nom"]),
	);

	// Act
	await open(SOLVED);

	// Assert
	expect(leafColumns()).toEqual(["name", "bus", "p_nom", "p_nom_opt", "p"]);
});

test("unticking every output with Results on keeps them hidden when the page opens again", async () => {
	// Arrange
	await open(SOLVED);
	await userEvent.click(screen.getByRole("button", { name: "Columns" }));
	const columns = within(
		await screen.findByRole("dialog", { name: "Columns" }),
	);
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show P nom opt" }),
	);
	await userEvent.click(columns.getByRole("checkbox", { name: "Show P" }));
	cleanup();

	// Act
	await open(SOLVED);

	// Assert
	expect(leafColumns()).toEqual([
		"name",
		"bus",
		"p_nom",
		"p_nom_max",
		"p_max_pu",
	]);
});

test("an output held for a label sits beside, and shows with, the input held for the same label", async () => {
	// Arrange
	const pattern = (family: string) => `^${family}\\[[^\\[\\]]+\\](?![\\s\\S])`;
	arrange({
		framework: "calliope",
		types: [type("tech_nodes", "TechNode", ["technologies", 20], 30, "always")],
		counts: { tech_nodes: 1 },
		fields: {
			tech_nodes: [
				field("node", { value_type: "string", required: true }),
				field("flow_cap_max", { group: "capacity", unit: "kW" }),
				field("flow_cap", {
					group: "capacity",
					unit: "kW",
					pairedInput: "flow_cap_max",
				}),
			],
		},
		families: {
			tech_nodes: ["flow_cap_max", "flow_cap"].map((name) => ({
				name,
				base: name,
				input: name === "flow_cap_max",
				pattern: pattern(name),
				members: "carriers",
				references: null,
			})),
		},
		rows: {
			tech_nodes: [
				{
					component_type: "TechNode",
					name: "ccgt@region1",
					node: "region1",
					"flow_cap_max[carriers=power]": 100,
					"flow_cap_max[carriers=heat]": 50,
				} as ComponentBody,
			],
		},
		outputs: {
			tech_nodes: {
				status: "succeeded",
				values: { "ccgt@region1": { "flow_cap[carriers=power]": 120 } },
				series: {},
			},
		},
	});

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/tech_nodes`,
	});
	await screen.findByTestId(
		gridTestId.cell("ccgt@region1", "name"),
		{},
		{ timeout: 5000 },
	);

	// Assert
	expect(leafColumns()).toEqual([
		"name",
		"node",
		"flow_cap_max[carriers=heat]",
		"flow_cap_max[carriers=power]",
		"flow_cap[carriers=power]",
	]);
});

test("while the rows load, the Results switch waits", async () => {
	// Arrange
	arrange({ fields: { generators: FIELDS }, rows: { generators: ROWS } });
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
	expect(
		await screen.findByRole("switch", { name: "Results" }),
	).toHaveAttribute("aria-disabled", "true");
});

test("a column choice that names an output was made with them in view, so an output it leaves out stays hidden", async () => {
	// Arrange
	localStorage.setItem(
		"conductor.columns.pypsa/generators",
		JSON.stringify(["bus", "p_nom", "p_nom_opt"]),
	);

	// Act
	await open(SOLVED);

	// Assert
	expect(leafColumns()).toEqual(["name", "bus", "p_nom", "p_nom_opt"]);
});
