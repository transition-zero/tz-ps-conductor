import { getEditComponentsWithJsonMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	ComponentOutputs,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkSeriesMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkComponentTypeMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
import { arrange, CALLIOPE, field, NETWORK } from "@/test/components";
import { storeInIndexedDb } from "@/test/indexed-db";
import {
	act,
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

const WITH_OUTPUT: FieldDescription[] = [
	...FIELDS,
	field("p_nom_opt", {
		group: "capacity",
		default: 0,
		rank: 1,
		pairedInput: "p_nom",
	}),
	field("p", { group: "operation", pairedInput: null }),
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

const SOLVED: ComponentOutputs = {
	status: "succeeded",
	values: { G1: { p_nom_opt: 120 }, G2: { p_nom_opt: 100 } },
	series: { G1: { p: 24 } },
};

const CHOICE = "conductor.columns.pypsa/generators";
const LEGACY = `${CHOICE}#solved`;

const ESSENTIAL = [
	"name",
	"bus",
	"carrier",
	"p_nom",
	"p_nom_extendable",
	"marginal_cost",
];

const DEFAULTS = [
	"name",
	"bus",
	"carrier",
	"p_nom",
	"p_nom_extendable",
	"marginal_cost",
	"efficiency",
	"p_max_pu",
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

function arrangeSolved() {
	arrange({
		fields: { generators: WITH_OUTPUT },
		rows: { generators: ROWS },
		series: SERIES,
		outputs: { generators: SOLVED },
	});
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

async function openMenu() {
	await userEvent.click(viewButton());
	return within(await screen.findByRole("menu"));
}

async function pick(view: RegExp) {
	const menu = await openMenu();
	await userEvent.click(menu.getByRole("menuitemcheckbox", { name: view }));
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

test("the trigger names its view on hover, as the toolbar's icon buttons do", async () => {
	// Arrange
	await open();

	// Act
	await pick(/^Essential/);

	// Assert
	expect(viewButton()).toHaveAttribute("title", "View: Essential");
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

test("Modified leaves out an attribute whose last series is removed in the draft", async () => {
	// Arrange
	const steps = ["2030-01-01 00:00", "2030-01-01 01:00", "2030-01-01 02:00"];
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		series: { generators: { p_max_pu: { G3: 3 } } },
		timesteps: steps,
	});
	server.use(
		getGetNetworkSeriesMockHandler(() => ({
			version_id: "v7",
			timesteps: steps,
			series: { generators: { p_max_pu: { G3: [0.2, 0.4, 0.6] } } },
		})),
	);
	await open();
	await userEvent.click(
		within(screen.getByTestId(gridTestId.cell("G3", "p_max_pu"))).getByRole(
			"button",
			{ name: /^Series · [\d,]+ steps$/ },
		),
	);
	const panel = within(await screen.findByRole("region", { name: "G3" }));
	await panel.findByRole("grid");
	await userEvent.click(panel.getByRole("button", { name: "Remove" }));
	await userEvent.click(
		within(
			await screen.findByRole("dialog", {
				name: "Remove the p_max_pu series of G3?",
			}),
		).getByRole("button", { name: "Remove series" }),
	);
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "G3" })).toBeNull(),
	);

	// Act
	await pick(/^Modified/);

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("efficiency"));
	expect(leafColumns()).not.toContain("p_max_pu");
});

const UNIT_COMMITMENT_FIELDS: FieldDescription[] = [
	field("committable", {
		group: "unit_commitment",
		value_type: "bool",
		default: false,
	}),
	field("start_up_cost", { group: "unit_commitment", default: 0 }),
	field("min_up_time", {
		group: "unit_commitment",
		value_type: "int",
		default: 0,
	}),
];

function arrangeUnitCommitment() {
	arrange({
		fields: { generators: [...FIELDS, ...UNIT_COMMITMENT_FIELDS] },
		rows: { generators: ROWS },
		series: SERIES,
	});
}

test("Unit Commitment shows Essential and the type's unit-commitment fields", async () => {
	// Arrange
	arrangeUnitCommitment();
	await open();

	// Act
	await pick(/^Unit Commitment/);

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toEqual([
			...ESSENTIAL,
			"committable",
			"start_up_cost",
			"min_up_time",
		]),
	);
	expect(viewButton()).toHaveAccessibleName("View: Unit Commitment");
});

test("the menu lists Unit Commitment after Essential, with its column count", async () => {
	// Arrange
	arrangeUnitCommitment();
	await open();

	// Act
	const menu = await openMenu();

	// Assert
	expect(
		menu
			.getAllByRole("menuitemcheckbox")
			.map((item) => item.getAttribute("aria-label")),
	).toEqual([
		"Essential, 6 columns",
		"Unit Commitment, 9 columns",
		"Modified, 7 columns",
		"Default columns, 8 columns",
	]);
});

test("the menu leaves Unit Commitment out for a type with no unit-commitment fields", async () => {
	// Arrange
	arrange({
		fields: {
			buses: [
				field("carrier", { value_type: "string", rank: 1 }),
				field("v_nom", { group: "capacity", default: 1, rank: 2 }),
				field("x", { group: "electrical" }),
			],
		},
		rows: { buses: [{ component_type: "Bus", name: "B1", v_nom: 110 }] },
	});
	await renderWithRouter({ initialLocation: `${NETWORK}/components/buses` });
	await screen.findByTestId(gridTestId.cell("B1", "name"));

	// Act
	const menu = await openMenu();

	// Assert
	expect(
		menu
			.getAllByRole("menuitemcheckbox")
			.map((item) => item.getAttribute("aria-label")),
	).toEqual([
		"Essential, 3 columns",
		"Modified, 2 columns",
		"Default columns, 3 columns",
	]);
});

test("on a Calliope Tech the menu lists Unit Commitment, and it shows the integer dispatch fields beside Essential", async () => {
	// Arrange
	arrange({
		framework: "calliope",
		types: CALLIOPE,
		counts: { techs: 1 },
		fields: {
			techs: [
				field("base_tech", { value_type: "string", required: true }),
				field("flow_cap_max", { group: "capacity", rank: 1 }),
				field("integer_dispatch", {
					group: "unit_commitment",
					value_type: "bool",
					default: false,
				}),
				field("force_async_flow", {
					group: "unit_commitment",
					value_type: "bool",
					default: false,
				}),
			],
		},
		rows: {
			techs: [{ component_type: "Tech", name: "T1", base_tech: "supply" }],
		},
	});
	await renderWithRouter({ initialLocation: `${NETWORK}/components/techs` });
	await screen.findByTestId(gridTestId.cell("T1", "name"));

	// Act
	await pick(/^Unit Commitment/);

	// Assert
	await waitFor(() =>
		expect(leafColumns()).toEqual([
			"name",
			"base_tech",
			"flow_cap_max",
			"integer_dispatch",
			"force_async_flow",
		]),
	);
	expect(viewButton()).toHaveAccessibleName("View: Unit Commitment");
});

test("a stored Essential and unit-commitment set reads as Unit Commitment", async () => {
	// Arrange
	arrangeUnitCommitment();
	localStorage.setItem(
		CHOICE,
		JSON.stringify([
			"marginal_cost",
			"p_nom",
			"carrier",
			"p_nom_extendable",
			"committable",
			"start_up_cost",
			"min_up_time",
		]),
	);

	// Act
	await open();

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("min_up_time"));
	expect(viewButton()).toHaveAccessibleName("View: Unit Commitment");
});

test("the menu names each view with the columns it shows, Name among them, and checks the one in use", async () => {
	// Arrange
	await open();
	await pick(/^Essential/);

	// Act
	const menu = await openMenu();

	// Assert
	const essential = menu.getByRole("menuitemcheckbox", {
		name: "Essential, 6 columns",
	});
	const modified = menu.getByRole("menuitemcheckbox", {
		name: "Modified, 7 columns",
	});
	expect(
		menu.getByRole("menuitemcheckbox", { name: "Default columns, 8 columns" }),
	).toHaveAttribute("aria-checked", "false");
	expect(essential).toHaveAttribute("aria-checked", "true");
	expect(modified).toHaveAttribute("aria-checked", "false");
	expect(screen.getByRole("group", { name: "View" })).toBeVisible();
});

test("views that show the same columns are all checked, and the trigger names the first", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [
				generator("G1", { p_nom_extendable: true, marginal_cost: 60 }),
			],
		},
	});
	await open();

	// Act
	await pick(/^Modified/);

	// Assert
	expect(viewButton()).toHaveAccessibleName("View: Essential");
	const menu = await openMenu();
	for (const view of [/^Essential/, /^Modified/, /^Default columns/]) {
		expect(menu.getByRole("menuitemcheckbox", { name: view })).toHaveAttribute(
			"aria-checked",
			"true",
		);
	}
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
	const menu = await openMenu();
	for (const item of menu.getAllByRole("menuitemcheckbox")) {
		expect(item).toHaveAttribute("aria-checked", "false");
	}
});

test("Go to cell on a refusal in a hidden column shows it, and reads Custom", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "G1",
				patch: { p_nom: 200 },
				before: { p_nom: 100 },
			},
		],
		series: {},
	});
	server.use(
		getEditComponentsWithJsonMockHandler(() => {
			throw HttpResponse.json(
				{
					type: "/problems/invalid-component-attributes",
					title: "Invalid component attributes",
					status: 422,
					detail: "One component is invalid.",
					errors: [
						{
							location: "operations[0].p_nom_max",
							message: "p_nom_max must be at least p_nom.",
						},
					],
				},
				{ status: 422 },
			);
		}),
	);
	await open();
	expect(leafColumns()).not.toContain("p_nom_max");
	await userEvent.click(
		await screen.findByRole("button", { name: "Save version" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
	await userEvent.click(dialog.getByRole("button", { name: /^Save v/ }));
	const refusals = within(
		await dialog.findByRole("list", { name: "Refused changes" }),
	);

	// Act
	await userEvent.click(refusals.getByRole("button", { name: "Go to cell" }));

	// Assert
	await waitFor(() => {
		expect(leafColumns()).toContain("p_nom_max");
		expect(viewButton()).toHaveAccessibleName("View: Custom");
	});
});

test("Modified leaves out a value the draft clears, though the saved row holds it", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "G1",
				patch: { efficiency: null },
				before: { efficiency: 0.5 },
			},
		],
		series: {},
	});
	await open();

	// Act
	await pick(/^Modified/);

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("p_max_pu"));
	expect(leafColumns()).not.toContain("efficiency");
	expect(viewButton()).toHaveAccessibleName("View: Modified");
});

test("while the type's fields load, the trigger names no view", async () => {
	// Arrange
	localStorage.setItem(CHOICE, JSON.stringify(["p_nom_max"]));
	server.use(
		getGetFrameworkComponentTypeMockHandler(async () => {
			await delay("infinite");
			throw HttpResponse.error();
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});

	// Assert
	const trigger = await screen.findByRole("button", { name: /^View\b/ });
	expect(trigger).toHaveAccessibleName("View");
	expect(trigger).toBeDisabled();
});

const LINK_FIELDS = [
	field("bus0", { value_type: "string", required: true, rank: 1 }),
	field("bus1", { value_type: "string", required: true, rank: 2 }),
	field("efficiency", { default: 1, rank: 3 }),
	field("p_min_pu", { default: 0 }),
];

const LINK_FAMILIES = {
	links: [
		{
			name: "bus",
			base: "bus1",
			input: true,
			pattern: "^bus(?:[2-9]|[1-9]\\d+)$",
			members: "",
			references: null,
		},
	],
};

const link = (body: Record<string, unknown> = {}) =>
	({
		component_type: "Link",
		name: "L1",
		bus0: "Z1",
		bus1: "Z2",
		...body,
	}) as ComponentBody;

async function openLinks(
	rows: ComponentBody[],
	{
		fields = LINK_FIELDS,
		families = LINK_FAMILIES,
		outputs,
	}: {
		fields?: FieldDescription[];
		families?: typeof LINK_FAMILIES;
		outputs?: ComponentOutputs;
	} = {},
) {
	arrange({
		fields: { links: fields },
		families,
		rows: { links: rows },
		...(outputs && { outputs: { links: outputs } }),
	});
	const rendered = await renderWithRouter({
		initialLocation: `${NETWORK}/components/links`,
	});
	await screen.findByTestId(gridTestId.cell("L1", "name"));
	return rendered;
}

const LINK_OUTPUT_FIELDS = [
	...LINK_FIELDS,
	field("p0", { group: "operation", pairedInput: "bus0" }),
	field("p1", { group: "operation", pairedInput: "bus1" }),
];

const LINK_OUTPUT_FAMILIES = {
	links: [
		...LINK_FAMILIES.links,
		{
			name: "p",
			base: "p1",
			input: false,
			pattern: "^p(?:[2-9]|[1-9]\\d+)$",
			members: "",
			references: null,
		},
	],
};

test("a view on a version no solve wrote keeps an output port the choice named, for the solved version", async () => {
	// Arrange
	const choice = "conductor.columns.pypsa/links";
	localStorage.setItem(choice, JSON.stringify(["bus0", "bus1", "p2"]));
	localStorage.setItem(`${choice}#outputs`, "true");
	const options = {
		fields: LINK_OUTPUT_FIELDS,
		families: LINK_OUTPUT_FAMILIES,
	};
	await openLinks([link()], options);
	await pick(/^Essential/);
	await waitFor(() => expect(leafColumns()).toContain("efficiency"));
	cleanup();

	// Act
	await openLinks([link()], {
		...options,
		outputs: {
			status: "succeeded",
			values: { L1: { p0: 1, p1: -0.9, p2: -0.1 } },
			series: {},
		},
	});

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("p2"));
	expect(viewButton()).toHaveAccessibleName("View: Essential");
});

test("a view picked while the old app's solved choice waits still takes its outputs when a solve lands", async () => {
	// Arrange
	const choice = "conductor.columns.pypsa/links";
	localStorage.setItem(choice, JSON.stringify(["bus0", "bus1"]));
	localStorage.setItem(
		`${choice}#solved`,
		JSON.stringify(["bus0", "bus1", "p2"]),
	);
	const fields = [
		...LINK_FIELDS,
		field("p0", { group: "operation", rank: 1, pairedInput: "bus0" }),
		field("p1", { group: "operation", pairedInput: "bus1" }),
	];
	const { queryClient } = await openLinks([link()], {
		fields,
		families: LINK_OUTPUT_FAMILIES,
	});
	await pick(/^Essential/);
	await waitFor(() => expect(leafColumns()).toContain("efficiency"));

	// Act
	arrange({
		fields: { links: fields },
		families: LINK_OUTPUT_FAMILIES,
		rows: { links: [link()] },
		outputs: {
			links: {
				status: "succeeded",
				values: { L1: { p0: 1, p1: -0.9, p2: -0.1 } },
				series: {},
			},
		},
	});
	await act(() => queryClient.invalidateQueries());

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("p2"));
});

test("a view kept only in memory, as storage refuses it, keeps its columns when the old app's solved choice merges", async () => {
	// Arrange
	const choice = "conductor.columns.pypsa/links";
	localStorage.setItem(choice, JSON.stringify(["bus0", "bus1"]));
	localStorage.setItem(
		`${choice}#solved`,
		JSON.stringify(["bus0", "bus1", "p2"]),
	);
	const refuse = vi
		.spyOn(Storage.prototype, "setItem")
		.mockImplementation((key) => {
			if (key === choice) throw new DOMException("Full", "QuotaExceededError");
		});
	onTestFinished(() => refuse.mockRestore());
	const fields = [
		...LINK_FIELDS,
		field("p0", { group: "operation", rank: 1, pairedInput: "bus0" }),
		field("p1", { group: "operation", pairedInput: "bus1" }),
	];
	const { queryClient } = await openLinks([link()], {
		fields,
		families: LINK_OUTPUT_FAMILIES,
	});
	await pick(/^Essential/);
	await waitFor(() => expect(leafColumns()).toContain("efficiency"));

	// Act
	arrange({
		fields: { links: fields },
		families: LINK_OUTPUT_FAMILIES,
		rows: { links: [link()] },
		outputs: {
			links: {
				status: "succeeded",
				values: { L1: { p0: 1, p1: -0.9, p2: -0.1 } },
				series: {},
			},
		},
	});
	await act(() => queryClient.invalidateQueries());

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("p2"));
	expect(leafColumns()).toContain("efficiency");
});

test("a view leaves out a port a stored choice named that no row sets now", async () => {
	// Arrange
	localStorage.setItem(
		"conductor.columns.pypsa/links",
		JSON.stringify(["bus0", "bus1", "bus2", "p_min_pu"]),
	);
	await openLinks([link()]);
	await pick(/^Essential/);
	await waitFor(() => expect(leafColumns()).not.toContain("p_min_pu"));
	cleanup();

	// Act
	await openLinks([link({ bus2: "Z3" })]);

	// Assert
	expect(leafColumns()).not.toContain("bus2");
	expect(viewButton()).toHaveAccessibleName("View: Essential");
});

test("Default columns in the menu forgets the choice and shows the defaults", async () => {
	// Arrange
	await open();
	await pick(/^Essential/);
	await waitFor(() => expect(leafColumns()).toEqual(ESSENTIAL));
	expect(localStorage.getItem(CHOICE)).not.toBeNull();

	// Act
	await pick(/^Default columns/);

	// Assert
	await waitFor(() => expect(leafColumns()).toEqual(DEFAULTS));
	expect(viewButton()).toHaveAccessibleName("View: Default columns");
	expect(localStorage.getItem(CHOICE)).toBeNull();
});

test("Default columns also forgets a choice the old app kept for a solved grid", async () => {
	// Arrange
	localStorage.setItem(CHOICE, JSON.stringify(["p_nom_max"]));
	localStorage.setItem(LEGACY, JSON.stringify(["efficiency"]));
	await open();
	await waitFor(() => expect(leafColumns()).toContain("p_nom_max"));

	// Act
	await pick(/^Default columns/);

	// Assert
	expect(localStorage.getItem(LEGACY)).toBeNull();
	cleanup();
	await open();
	await waitFor(() => expect(leafColumns()).toEqual(DEFAULTS));
	expect(viewButton()).toHaveAccessibleName("View: Default columns");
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

test("a column set the old app kept for a solved grid loads, and reads as the view it matches", async () => {
	// Arrange
	localStorage.setItem(
		LEGACY,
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

test("on a solved version a view keeps the outputs as shown, not their defaults, through Results off and on", async () => {
	// Arrange
	arrangeSolved();
	await open();
	await waitFor(() => expect(leafColumns()).toContain("p_nom_opt"));
	expect(leafColumns()).not.toContain("p");
	await userEvent.click(screen.getByRole("button", { name: "Columns" }));
	const columns = within(
		await screen.findByRole("dialog", { name: "Columns" }),
	);
	await userEvent.click(
		columns.getByRole("checkbox", { name: "Show P nom opt" }),
	);
	await userEvent.click(columns.getByRole("checkbox", { name: "Show P" }));
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(leafColumns()).toContain("p"));

	// Act
	await pick(/^Essential/);

	// Assert
	await waitFor(() => expect(leafColumns()).toEqual([...ESSENTIAL, "p"]));
	expect(viewButton()).toHaveAccessibleName("View: Essential");
	const results = screen.getByRole("switch", { name: "Results" });
	await userEvent.click(results);
	await waitFor(() => expect(leafColumns()).toEqual(ESSENTIAL));
	await userEvent.click(results);
	await waitFor(() => expect(leafColumns()).toEqual([...ESSENTIAL, "p"]));
});

test("on a solved version a stored Essential choice reads Essential beside its outputs", async () => {
	// Arrange
	arrangeSolved();
	localStorage.setItem(
		CHOICE,
		JSON.stringify(["marginal_cost", "p_nom", "carrier", "p_nom_extendable"]),
	);

	// Act
	await open();

	// Assert
	await waitFor(() => expect(leafColumns()).toContain("p_nom_opt"));
	expect(viewButton()).toHaveAccessibleName("View: Essential");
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
