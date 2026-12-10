import type {
	ComponentBody,
	ComponentOutputs,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkSeriesIndexMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { delay, http } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { arrange, field, NETWORK, type } from "@/test/components";
import { captureDownloads } from "@/test/download";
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

function bands() {
	return screen
		.getAllByRole("columnheader")
		.filter((header) => header.getAttribute("col-id")?.startsWith("group:"))
		.map((header) => header.textContent?.trim());
}

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

async function show(token: string, row: string) {
	await renderWithRouter({ initialLocation: `${NETWORK}/components/${token}` });
	await screen.findByTestId(gridTestId.cell(row, "name"));
}

async function open(outputs?: ComponentOutputs) {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		...(outputs && { outputs: { generators: outputs } }),
	});
	await show("generators", "Z1 wind");
}

const labelled = (family: string) => `^${family}\\[[^\\[\\]]+\\](?![\\s\\S])`;

// A Calliope TechNode whose flow_cap_max inputs and flow_cap outputs are held per
// carrier, none of its outputs ranked.
async function openTechNodes({
	inputRank = null,
	row,
	values,
	description = "",
}: {
	inputRank?: number | null;
	row: Record<string, number | null>;
	values: Record<string, number>;
	description?: string;
}) {
	arrange({
		framework: "calliope",
		types: [type("tech_nodes", "TechNode", ["technologies", 20], 30, "always")],
		counts: { tech_nodes: 1 },
		fields: {
			tech_nodes: [
				field("node", { value_type: "string", required: true }),
				{
					...field("flow_cap_max", {
						group: "capacity",
						unit: "kW",
						rank: inputRank,
					}),
					description,
				},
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
				pattern: labelled(name),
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
					...row,
				} as ComponentBody,
			],
		},
		outputs: {
			tech_nodes: {
				status: "succeeded",
				values: { "ccgt@region1": values },
				series: {},
			},
		},
	});
	await show("tech_nodes", "ccgt@region1");
}

const downloads = captureDownloads();

beforeEach(() => {
	localStorage.clear();
});

function choose(type: string, columns: string[], framework = "pypsa") {
	localStorage.setItem(
		`conductor.columns.${framework}/${type}`,
		JSON.stringify(columns),
	);
}

test("on a solved version an output shown beside the inputs sits beside the input it pairs with", async () => {
	// Arrange
	choose(
		"generators",
		FIELDS.map((each) => each.name),
	);

	// Act
	await open(SOLVED);

	// Assert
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
	expect(cell("Z1 wind", "p")).toHaveTextContent("24 steps");
});

test("an output cell carries the output fill and an input cell and a header do not", async () => {
	// Arrange
	// Act
	await open(SOLVED);

	// Assert
	expect(cell("Z1 wind", "p_nom_opt")).toHaveClass("data-grid-output");
	expect(cell("Z1 wind", "p")).toHaveClass("data-grid-output");
	expect(cell("Z1 wind", "p_nom")).not.toHaveClass("data-grid-output");
	expect(cell("Z1 wind", "name")).not.toHaveClass("data-grid-output");
	for (const header of screen.getAllByRole("columnheader")) {
		expect(header).not.toHaveClass("data-grid-output");
	}
});

test("an output held for a label sits beside the input held for the same label", async () => {
	// Arrange
	choose(
		"tech_nodes",
		[
			"flow_cap_max[carriers=power]",
			"flow_cap_max[carriers=heat]",
			"flow_cap[carriers=power]",
		],
		"calliope",
	);

	// Act
	await openTechNodes({
		row: {
			"flow_cap_max[carriers=power]": 100,
			"flow_cap_max[carriers=heat]": 50,
		},
		values: { "flow_cap[carriers=power]": 120 },
	});

	// Assert
	expect(leafColumns()).toEqual([
		"name",
		"node",
		"flow_cap_max[carriers=heat]",
		"flow_cap_max[carriers=power]",
		"flow_cap[carriers=power]",
	]);
});

test("an output whose label no input holds sits after its family's base input's family", async () => {
	// Arrange
	choose(
		"tech_nodes",
		[
			"flow_cap_max",
			"flow_cap_max[carriers=gas]",
			"flow_cap",
			"flow_cap[carriers=power]",
		],
		"calliope",
	);

	// Act
	await openTechNodes({
		inputRank: 1,
		row: {
			"flow_cap_max[carriers=gas]": 40,
			"flow_cap_max[carriers=heat]": null,
		},
		values: {
			flow_cap: 10,
			"flow_cap[carriers=heat]": 20,
			"flow_cap[carriers=power]": 30,
		},
	});

	// Assert
	expect(leafColumns()).toEqual([
		"name",
		"node",
		"flow_cap_max",
		"flow_cap",
		"flow_cap_max[carriers=gas]",
		"flow_cap[carriers=power]",
	]);
});

test("an output family's member sits straight after the input family's member of the same number", async () => {
	// Arrange
	arrange({
		types: [type("valves", "Valve", ["branches", 20], 30, "always")],
		counts: { valves: 1 },
		fields: {
			valves: [
				field("inlet0", { value_type: "string" }),
				field("inlet1", { value_type: "string" }),
				field("flow0", { unit: "MW", pairedInput: "inlet0" }),
				field("flow1", { unit: "MW", pairedInput: "inlet1" }),
			],
		},
		families: {
			valves: [
				{
					name: "inlet",
					base: "inlet1",
					input: true,
					pattern: "^inlet(?:[2-9]|[1-9]\\d+)$",
					members: "ports",
					references: null,
				},
				{
					name: "flow",
					base: "flow1",
					input: false,
					pattern: "^flow(?:[2-9]|[1-9]\\d+)$",
					members: "ports",
					references: null,
				},
			],
		},
		rows: {
			valves: [
				{
					component_type: "Valve",
					name: "V1",
					inlet0: "A",
					inlet1: "B",
					inlet2: "C",
					inlet3: "D",
				} as ComponentBody,
			],
		},
		outputs: {
			valves: {
				status: "succeeded",
				values: { V1: { flow0: 1, flow1: 2, flow2: 3, flow3: 4 } },
				series: {},
			},
		},
	});

	choose(
		"valves",
		["inlet0", "inlet1", "inlet2", "inlet3"].flatMap((inlet) => [
			inlet,
			inlet.replace("inlet", "flow"),
		]),
	);

	// Act
	await show("valves", "V1");

	// Assert
	expect(leafColumns()).toEqual([
		"name",
		"inlet0",
		"flow0",
		"inlet1",
		"flow1",
		"inlet2",
		"flow2",
		"inlet3",
		"flow3",
	]);
});

// Shaped as the PyPSA registry holds a Link: its outputs pair with no bus, so they
// follow every bus.
function arrangeLink({ solved = true } = {}) {
	arrange({
		types: [type("links", "Link", ["branches", 20], 30, "always")],
		counts: { links: 1 },
		fields: {
			links: [
				field("bus0", { value_type: "string", required: true, rank: 1 }),
				field("bus1", { value_type: "string", required: true, rank: 2 }),
				field("p0", {
					group: "results",
					unit: "MW",
					rank: 1,
					pairedInput: null,
				}),
				field("p1", {
					group: "results",
					unit: "MW",
					rank: 2,
					pairedInput: null,
				}),
			],
		},
		families: {
			links: [
				{
					name: "bus",
					base: "bus1",
					input: true,
					pattern: "^bus(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
					members: "bus2, bus3, …",
					references: null,
				},
				{
					name: "p",
					base: "p1",
					input: false,
					pattern: "^p(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
					members: "p2, p3, …",
					references: null,
				},
			],
		},
		rows: {
			links: [
				{
					component_type: "Link",
					name: "Z1 to Z2",
					bus0: "Z1",
					bus1: "Z2",
					bus2: "Z3",
					bus3: "Z4",
				} as ComponentBody,
			],
		},
		...(solved && {
			outputs: {
				links: {
					status: "succeeded",
					values: { "Z1 to Z2": { p0: 1, p1: 2, p2: 3, p3: 4 } },
					series: {},
				},
			},
		}),
	});
}

test("a Link's outputs follow its buses, its expanded outputs listed in Columns", async () => {
	// Arrange
	arrangeLink();
	choose("links", ["bus0", "bus1", "bus2", "bus3", "p0", "p1"]);
	await show("links", "Z1 to Z2");
	expect(leafColumns()).toEqual([
		"name",
		"bus0",
		"bus1",
		"bus2",
		"bus3",
		"p0",
		"p1",
	]);
	expect(bands()).toEqual(["Identity", "Basics", "Results"]);
	await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));
	const columns = within(
		await screen.findByRole("dialog", { name: "Columns" }),
	);

	// Act
	await userEvent.click(columns.getByRole("checkbox", { name: "Show P2" }));

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("p2"));
	expect(leafColumns()).toEqual([
		"name",
		"bus0",
		"bus1",
		"bus2",
		"bus3",
		"p0",
		"p1",
		"p2",
	]);
	expect(bands()).toEqual(["Identity", "Basics", "Results"]);
	expect(cell("Z1 to Z2", "p2")).toHaveTextContent("3");
	await userEvent.click(columns.getByRole("checkbox", { name: "Show P3" }));
	await waitFor(() => expect(leafColumns().at(-1)).toBe("p3"));
	expect(leafColumns().slice(-4)).toEqual(["p0", "p1", "p2", "p3"]);
});

const LINK_CHOICE = "conductor.columns.pypsa/links";

test("the old app's solved-grid choice keeps an expanded output member while the series index is slow", async () => {
	// Arrange
	arrangeLink();
	server.use(
		getGetNetworkSeriesIndexMockHandler(async () => {
			await delay(300);
			return { version_id: "v7", series: {} };
		}),
	);
	localStorage.setItem(LINK_CHOICE, JSON.stringify(["bus0", "bus1"]));
	localStorage.setItem(
		`${LINK_CHOICE}#solved`,
		JSON.stringify(["bus0", "bus1", "p0", "p2"]),
	);

	// Act
	await show("links", "Z1 to Z2");

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("p2"));
	expect(JSON.parse(localStorage.getItem(LINK_CHOICE) ?? "")).toEqual([
		"bus0",
		"bus1",
		"p0",
		"p2",
	]);
	expect(localStorage.getItem(`${LINK_CHOICE}#solved`)).toBeNull();
});

test("the old app's solved-grid choice keeps an expanded output member when the type's description answers after the rows", async () => {
	// Arrange
	arrangeLink();
	const answered: string[] = [];
	let release = () => {};
	const held = new Promise<void>((done) => {
		release = done;
	});
	server.use(
		http.get("*/projects/:project/networks/:name/components/:type", () => {
			answered.push("rows");
		}),
		http.get("*/projects/:project/networks/:name/series\\:index", () => {
			answered.push("series");
		}),
		http.get("*/frameworks/:framework/component-types/:type", async () => {
			await held;
			answered.push("description");
		}),
	);
	localStorage.setItem(LINK_CHOICE, JSON.stringify(["bus0", "bus1"]));
	localStorage.setItem(
		`${LINK_CHOICE}#solved`,
		JSON.stringify(["bus0", "bus1", "p0", "p2"]),
	);
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/links`,
	});
	await screen.findByRole("button", { name: /^Columns/ });
	await waitFor(() => expect(answered).toEqual(["rows", "series"]));
	await act(async () => new Promise((done) => setTimeout(done, 50)));

	// Act
	release();

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("p2"));
	expect(answered).toEqual(["rows", "series", "description"]);
	expect(JSON.parse(localStorage.getItem(LINK_CHOICE) ?? "")).toEqual([
		"bus0",
		"bus1",
		"p0",
		"p2",
	]);
	expect(localStorage.getItem(`${LINK_CHOICE}#solved`)).toBeNull();
});

test("the old app's solved-grid choice stays while the version holds no outputs", async () => {
	// Arrange
	arrangeLink({ solved: false });
	localStorage.setItem(LINK_CHOICE, JSON.stringify(["bus0", "bus1"]));
	localStorage.setItem(
		`${LINK_CHOICE}#solved`,
		JSON.stringify(["bus0", "bus1", "p0", "p2"]),
	);

	// Act
	await show("links", "Z1 to Z2");

	// Assert
	expect(JSON.parse(localStorage.getItem(LINK_CHOICE) ?? "")).toEqual([
		"bus0",
		"bus1",
	]);
	expect(localStorage.getItem(`${LINK_CHOICE}#solved`)).not.toBeNull();
});

test("the old app's solved-grid choice adds the outputs it names to the type's choice", async () => {
	// Arrange
	localStorage.setItem(
		"conductor.columns.pypsa/generators",
		JSON.stringify(["bus", "p_nom"]),
	);
	localStorage.setItem(
		"conductor.columns.pypsa/generators#solved",
		JSON.stringify(["bus", "p_max_pu", "p"]),
	);

	// Act
	await open(SOLVED);

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toEqual(["name", "bus", "p_nom", "p"]),
	);
	expect(
		JSON.parse(
			localStorage.getItem("conductor.columns.pypsa/generators") ?? "",
		),
	).toEqual(["bus", "p_nom", "p"]);
	expect(
		localStorage.getItem("conductor.columns.pypsa/generators#solved"),
	).toBeNull();
});

test("the old app's solved-grid choice stays where the merged choice cannot be saved", async () => {
	// Arrange
	localStorage.setItem(
		"conductor.columns.pypsa/generators",
		JSON.stringify(["bus", "p_nom"]),
	);
	localStorage.setItem(
		"conductor.columns.pypsa/generators#solved",
		JSON.stringify(["bus", "p"]),
	);
	const setItem = vi
		.spyOn(Storage.prototype, "setItem")
		.mockImplementation(() => {
			throw new DOMException("Full", "QuotaExceededError");
		});

	try {
		// Act
		await open(SOLVED);

		// Assert
		await waitFor(() =>
			expect(leafColumns()).toEqual(["name", "bus", "p_nom", "p"]),
		);
		expect(
			localStorage.getItem("conductor.columns.pypsa/generators#solved"),
		).not.toBeNull();
	} finally {
		setItem.mockRestore();
	}
});

test("a version no solve wrote leaves the outputs out of the all-columns CSV", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Export" }));

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /^CSV \(all columns\)5$/ }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect((await downloads[0]?.text)?.split(/\r?\n/)[0]).toBe(
		'"name","bus","p_nom","p_nom_max","p_max_pu"',
	);
});

test("a dimensioned member's help card holds its family's description and unit", async () => {
	// Arrange
	await openTechNodes({
		inputRank: 1,
		row: { "flow_cap_max[carriers=gas]": 40 },
		values: {},
		description: "Maximum flow capacity.",
	});

	// Act
	await userEvent.click(
		await screen.findByRole("button", {
			name: "About Flow cap max [carriers=gas]",
		}),
	);

	// Assert
	const card = await screen.findByRole("dialog", {
		name: "Flow cap max [carriers=gas]",
	});
	expect(within(card).getByText("Maximum flow capacity.")).toBeVisible();
	expect(within(card).getByText(/kW/)).toBeVisible();
});
