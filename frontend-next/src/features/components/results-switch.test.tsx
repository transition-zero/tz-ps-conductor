import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	ComponentOutputs,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkSeriesIndexMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { delay } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { arrange, field, NETWORK, type } from "@/test/components";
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
	await screen.findByTestId(gridTestId.cell("Z1 wind", "name"));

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
	await screen.findByTestId(gridTestId.cell("Z1 wind", "name"));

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

test("an output whose label no input holds shows with its family's base, after the family; one whose input member is held shows with that member", async () => {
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
// follow every bus under Results.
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

test("a Link's outputs follow its buses under Results, its expanded outputs hidden until chosen", async () => {
	// Arrange
	arrangeLink();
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
	await userEvent.click(screen.getByRole("button", { name: "Columns" }));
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

test("a column choice made with Results off leaves the outputs to their defaults, so one whose input it shows appears", async () => {
	// Arrange
	await openTechNodes({
		row: {
			"flow_cap_max[carriers=power]": 100,
			"flow_cap_max[carriers=heat]": null,
		},
		values: {
			"flow_cap[carriers=power]": 120,
			"flow_cap[carriers=heat]": 30,
		},
	});
	const results = screen.getByRole("switch", { name: "Results" });
	await userEvent.click(results);
	await userEvent.click(screen.getByRole("button", { name: "Columns" }));
	const columns = within(
		await screen.findByRole("dialog", { name: "Columns" }),
	);

	// Act
	await userEvent.click(
		columns.getByRole("checkbox", {
			name: "Show Flow cap max [carriers=heat]",
		}),
	);
	await userEvent.keyboard("{Escape}");
	await userEvent.click(results);

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toEqual([
			"name",
			"node",
			"flow_cap_max[carriers=heat]",
			"flow_cap[carriers=heat]",
			"flow_cap_max[carriers=power]",
			"flow_cap[carriers=power]",
		]),
	);
});

test("a column choice with no outputs shows the outputs of the inputs it chose, not of the default ones", async () => {
	// Arrange
	localStorage.setItem(
		"conductor.columns.calliope/tech_nodes",
		JSON.stringify(["node", "flow_cap_max[carriers=heat]"]),
	);

	// Act
	await openTechNodes({
		row: {
			"flow_cap_max[carriers=power]": 100,
			"flow_cap_max[carriers=heat]": null,
		},
		values: {
			"flow_cap[carriers=power]": 120,
			"flow_cap[carriers=heat]": 30,
		},
	});

	// Assert
	expect(leafColumns()).toEqual([
		"name",
		"node",
		"flow_cap_max[carriers=heat]",
		"flow_cap[carriers=heat]",
	]);
});

test("while the rows load, the Results switch waits", async () => {
	// Arrange
	arrange({ fields: { generators: FIELDS }, rows: { generators: ROWS } });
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
		await screen.findByRole("switch", { name: "Results" }),
	).toHaveAttribute("aria-disabled", "true");
});

const LINK_CHOICE = "conductor.columns.pypsa/links";

test("frontend/'s old solved-grid choice keeps an expanded output member while the series index is slow", async () => {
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

test("frontend/'s old solved-grid choice stays while the version holds no outputs", async () => {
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

test("frontend/'s old solved-grid choice adds the outputs it names to the type's choice", async () => {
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
	expect(screen.getByRole("switch", { name: "Results" })).toBeChecked();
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

test("frontend/'s old solved-grid choice stays where the merged choice cannot be saved", async () => {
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

test("turning Results off leaves the outputs out of the all-columns CSV", async () => {
	// Arrange
	await open(SOLVED);
	const allColumns = async () => {
		await userEvent.click(screen.getByRole("button", { name: "Export" }));
		const item = await screen.findByRole("menuitem", {
			name: /^CSV \(all columns\)/,
		});
		const count = item.textContent?.replace("CSV (all columns)", "");
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		return count;
	};
	expect(await allColumns()).toBe("7");

	// Act
	await userEvent.click(screen.getByRole("switch", { name: "Results" }));

	// Assert
	await waitFor(() => expect(leafColumns()).not.toContain("p_nom_opt"));
	expect(await allColumns()).toBe("5");
	await userEvent.click(screen.getByRole("button", { name: "Export" }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /^CSV \(all columns\)/ }),
	);
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect((await downloads[0]?.text)?.split(/\r?\n/)[0]).toBe(
		'"name","bus","p_nom","p_nom_max","p_max_pu"',
	);
});

test("an outputs mark left without a column choice does not count, so an input ticked with Results off brings its output", async () => {
	// Arrange
	localStorage.setItem("conductor.columns.calliope/tech_nodes#outputs", "true");
	await openTechNodes({
		row: {
			"flow_cap_max[carriers=power]": 100,
			"flow_cap_max[carriers=heat]": null,
		},
		values: {
			"flow_cap[carriers=power]": 120,
			"flow_cap[carriers=heat]": 30,
		},
	});
	const results = screen.getByRole("switch", { name: "Results" });
	await userEvent.click(results);
	await userEvent.click(screen.getByRole("button", { name: "Columns" }));
	const columns = within(
		await screen.findByRole("dialog", { name: "Columns" }),
	);

	// Act
	await userEvent.click(
		columns.getByRole("checkbox", {
			name: "Show Flow cap max [carriers=heat]",
		}),
	);
	await userEvent.keyboard("{Escape}");
	await userEvent.click(results);

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toContain("flow_cap[carriers=heat]"),
	);
	expect(leafColumns()).toEqual([
		"name",
		"node",
		"flow_cap_max[carriers=heat]",
		"flow_cap[carriers=heat]",
		"flow_cap_max[carriers=power]",
		"flow_cap[carriers=power]",
	]);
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
