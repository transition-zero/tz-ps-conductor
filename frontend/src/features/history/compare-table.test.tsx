import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type {
	ComponentTypeDescription,
	ComponentTypeSummary,
	Network,
	NetworkVersion,
	NetworkVersionComparison,
	TypeGlyph,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getCompareNetworkVersionsMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListProjectsMockHandler } from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesQueryKey } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getGetFrameworkComponentTypeResponseMock } from "@tz-ps-conductor/sdk/generated/registry/registry.faker";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const HISTORY = "/projects/gb/networks/zonal/versions";

let current: Network;
let versions: NetworkVersion[];
let comparison:
	| NetworkVersionComparison
	| (() => NetworkVersionComparison | Promise<NetworkVersionComparison>);
let compared: { from: string | null; to: string | null }[];
let listReads: number;
type Declared = {
	token: string;
	glyph: TypeGlyph;
	rank: number;
	singular?: string;
}[];
let frameworks: Record<string, Declared>;
let frameworkAt: Record<string, string>;
let labels: Record<string, Record<string, string>>;
let curves: string[];
let registryReads: string[];
let registry: (read: string) => Response | "pending" | undefined;

function page<T>(items: T[]) {
	return { items, total: items.length, limit: 200, offset: 0 };
}

function version(number: number) {
	return {
		version_id: `v${number}`,
		version_number: number,
		title: `Edit ${number}`,
		created_at: "2026-11-01T09:30:00Z",
		copied_from: null,
		parent_version_id: number > 1 ? `v${number - 1}` : null,
		status: "not_run",
	} satisfies NetworkVersion;
}

function problem(status: number, type: string, detail: string) {
	return HttpResponse.json(
		{ type, title: "Refused", status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}

const CALLIOPE = [
	{ token: "nodes", glyph: "node", rank: 10 },
	{ token: "techs", glyph: "technology", rank: 20 },
	{ token: "tech_nodes", glyph: "process", rank: 30 },
] satisfies Declared;

const PYPSA = [
	{ token: "buses", glyph: "node", rank: 10 },
	{ token: "links", glyph: "link", rank: 30 },
	{ token: "generators", glyph: "generator", rank: 50, singular: "Generator" },
	{ token: "loads", glyph: "load", rank: 60, singular: "Load" },
	{ token: "global_constraints", glyph: "constraint", rank: 100 },
] satisfies Declared;

function typeSummary({
	token,
	glyph,
	rank,
	singular,
}: Declared[number]): ComponentTypeSummary {
	return {
		component_type: singular ?? token,
		url_token: token,
		field_count: 1,
		display: {
			glyph,
			rank,
			visibility: "always",
			section: { slug: "other", rank: 0 },
			parent: null,
		},
	};
}

function description(token: string): ComponentTypeDescription {
	const [template] = getGetFrameworkComponentTypeResponseMock().fields;
	return {
		component_type: token,
		url_token: token,
		display: {
			glyph: "generic",
			rank: 0,
			visibility: "always",
			section: { slug: "other", rank: 0 },
			parent: null,
		},
		fields: Object.entries(labels[token] ?? {}).map(([name, display]) => ({
			...(template as NonNullable<typeof template>),
			name,
			display_name: display,
			curve: curves.includes(name)
				? { x: "p_pu", scaled_by: "p_nom", one_sign: true }
				: null,
		})),
		port_families: [],
		referenced_by: [],
	};
}

function unchanged(from = "v6", to = "v7"): NetworkVersionComparison {
	const summary = {
		count: 24,
		first: "2019-01-01 00:00",
		last: "2019-01-01 23:00",
	};
	return {
		from: version(Number(from.slice(1))),
		to: version(Number(to.slice(1))),
		timesteps: { changed: false, from: summary, to: summary },
		description: { changed: false, from: "", to: "" },
		components: {},
		series: { added: [], removed: [], changed: [] },
		constraints: { added: [], removed: [], changed: [] },
		derived_values: { added: [], removed: [], changed: [] },
		snapshot_weightings: { changed: false, weightings: [] },
		summary: { added: 0, removed: 0, changed: 0 },
	};
}

// Mockup 1: v4 against v6 of GB zonal.
function mockupOne(): NetworkVersionComparison {
	return {
		...unchanged("v4", "v6"),
		components: {
			links: {
				added: [],
				removed: [],
				changed: [
					{
						name: "Z1_4-Z1_2",
						fields: [{ field: "p_nom", from: 1200, to: 900 }],
					},
					{
						name: "Z1_3-Z1_2",
						fields: [{ field: "p_nom", from: 1500, to: 1200 }],
					},
				],
			},
			generators: {
				added: [
					{ name: "Gas Z1_2", body: { carrier: "gas" } },
					{ name: "Gas Z1_3", body: { carrier: "gas" } },
				],
				removed: [],
				changed: [
					{
						name: "Wind Z1_4",
						fields: [{ field: "marginal_cost", from: 0, to: 1.5 }],
					},
				],
			},
			global_constraints: {
				added: [],
				removed: [],
				changed: [
					{
						name: "CO2 cap",
						fields: [{ field: "constant", from: 12000, to: 10000 }],
					},
				],
			},
		},
		summary: { added: 2, removed: 0, changed: 4 },
	};
}

beforeEach(() => {
	current = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		version_id: "v7",
		status: "not_run",
		timesteps: [],
		component_counts: { buses: 2 },
	});
	versions = Array.from({ length: 7 }, (_, index) => version(index + 1));
	comparison = mockupOne();
	compared = [];
	listReads = 0;
	frameworks = { pypsa: PYPSA };
	frameworkAt = {};
	// As PyPSA's registry names them.
	labels = {
		links: { p_nom: "Capacity" },
		generators: {
			p_nom: "Capacity",
			marginal_cost: "Marginal cost",
			carrier: "Carrier",
			committable: "Committable",
			efficiency: "Efficiency",
			bus: "Bus",
			added: "Added",
		},
		global_constraints: { constant: "Constant" },
	};
	curves = [];
	registryReads = [];
	registry = () => undefined;
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return asked === null
				? current
				: {
						...current,
						version_id: asked,
						framework: frameworkAt[asked] ?? current.framework,
					};
		}),
		getGetNetworkVersionMockHandler(({ params }) => ({
			...version(7),
			version_id: String(params.versionId),
		})),
		getListNetworkVersionsMockHandler(() => {
			listReads += 1;
			return { items: versions };
		}),
		getCompareNetworkVersionsMockHandler(async ({ request }) => {
			const asked = new URL(request.url).searchParams;
			const from = asked.get("from");
			const to = asked.get("to");
			compared.push({ from, to });
			const read =
				typeof comparison === "function" ? await comparison() : comparison;
			return {
				...read,
				from: { ...read.from, version_id: String(from) },
				to: { ...read.to, version_id: String(to) },
			};
		}),
		getListFrameworkComponentTypesMockHandler(async ({ params }) => {
			const declared = frameworks[String(params.framework)];
			if (declared === undefined) {
				throw problem(404, "/problems/framework-not-found", "No framework.");
			}
			registryReads.push("types");
			const answer = registry("types");
			if (answer === "pending") await new Promise(() => {});
			if (answer instanceof Response) throw answer;
			return { items: declared.map(typeSummary) };
		}),
		getGetFrameworkComponentTypeMockHandler(async ({ params }) => {
			const declared = frameworks[String(params.framework)] ?? [];
			if (!declared.some(({ token }) => token === params.type)) {
				throw problem(404, "/problems/component-type-not-found", "No type.");
			}
			registryReads.push(String(params.type));
			const answer = registry(String(params.type));
			if (answer === "pending") await new Promise(() => {});
			if (answer instanceof Response) throw answer;
			return description(String(params.type));
		}),
		getListRunsMockHandler(page([])),
		getListNetworksMockHandler(page([])),
		getListAllNetworksMockHandler(page([])),
		getListProjectsMockHandler(page([])),
		getGetCapabilitiesMockHandler({
			network_history: { is_available: true, reason: "configured", detail: "" },
			run_measures: { is_available: true, reason: "configured", detail: "" },
			network_files: {
				is_available: true,
				reason: "configured",
				detail: "",
				formats: [],
			},
			workflow_runs: { is_available: true, reason: "configured", detail: "" },
			mcp_server: {
				is_available: false,
				reason: "configured",
				detail: "",
				allows_deletes: false,
			},
		}),
	);
});

function table() {
	return within(screen.getByRole("region", { name: "Compare versions" }));
}

async function group(name: string) {
	const heading = await table().findByRole("heading", { level: 3, name });
	return within(heading.closest("[data-type]") as HTMLElement);
}

async function open(name: string) {
	const button = await table().findByRole("button", { name });
	await userEvent.click(button);
	const rows = document.getElementById(
		button.getAttribute("aria-controls") ?? "",
	);
	expect(rows).toHaveRole("table");
	return within(rows as HTMLElement);
}

function row(rows: ReturnType<typeof within>, name: string | RegExp) {
	return within(
		(rows.getAllByRole("row") as HTMLElement[]).find(
			(each) => within(each).queryByRole("rowheader", { name }) !== null,
		) as HTMLElement,
	);
}

// The table body

test("a hand-built response shaped as mockup 1 groups each changed type by attribute then component, and counts every change", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const links = await group("Links");
	expect(
		links.getByRole("button", { name: /2 changes to Capacity p_nom/ }),
	).toHaveTextContent("2 changed");
	const generators = await group("Generators");
	expect(
		generators.getByRole("button", {
			name: /1 change to Marginal cost marginal_cost/,
		}),
	).toHaveTextContent("1 changed");
	expect(
		generators.getByRole("button", { name: /2 components added/ }),
	).toHaveTextContent("2 added");
	const constraints = await group("Global constraints");
	expect(
		constraints.getByRole("button", { name: "1 change to constant" }),
	).toBeVisible();
	expect(
		table()
			.getAllByRole("heading", { level: 3 })
			.map((heading) => heading.textContent),
	).toEqual(["Links", "Generators", "Global constraints"]);
	expect(table().getByText("6 changes")).toBeVisible();
	expect(compared).toEqual([{ from: "v4", to: "v6" }]);
	expect(table().queryAllByRole("region")).toEqual([]);
});

test("an attribute opens to its components with Base, Compare and the Delta", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Act
	const rows = await open("2 changes to Capacity p_nom");

	// Assert
	expect(
		table().getByRole("table", { name: "Links · Capacity p_nom" }),
	).toBeVisible();
	expect(
		rows.getAllByRole("columnheader").map((header) => header.textContent),
	).toEqual(["Component", "Base", "Compare", "Delta"]);
	const first = row(rows, "Z1_4-Z1_2");
	expect(
		first.getByRole("link", { name: "Z1_4-Z1_2, Capacity p_nom, Base: 1,200" }),
	).toBeVisible();
	expect(
		first.getByRole("link", {
			name: "Z1_4-Z1_2, Capacity p_nom, Compare: 900",
		}),
	).toBeVisible();
	expect(first.getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
		"1,200",
		"900",
		"↓ −300",
	]);
	expect(rows.getAllByRole("rowheader")).toHaveLength(2);
	expect(table().getByRole("button", { name: /Capacity/ })).toHaveAttribute(
		"aria-expanded",
		"true",
	);
});

test("Delta shows ↑ or ↓ for two numbers, and nothing for text or an unset value", async () => {
	// Arrange
	comparison = {
		...unchanged("v4", "v6"),
		components: {
			generators: {
				added: [],
				removed: [],
				changed: [
					{
						name: "Wind",
						fields: [
							{ field: "marginal_cost", from: 0, to: 1.5 },
							{ field: "carrier", from: "wind", to: "offshore" },
						],
					},
					{
						name: "Gas",
						fields: [{ field: "marginal_cost", from: null, to: 40 }],
					},
				],
			},
		},
	};
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Act
	const costs = await open("2 changes to Marginal cost marginal_cost");
	const carriers = await open("1 change to carrier");

	// Assert
	expect(row(costs, "Wind").getByText("↑ +1.5")).toBeVisible();
	const gas = row(costs, "Gas");
	expect(
		gas.getByRole("link", {
			name: "Gas, Marginal cost marginal_cost, Base: default",
		}),
	).toBeVisible();
	expect(
		gas.getByRole("link", {
			name: "Gas, Marginal cost marginal_cost, Compare: 40",
		}),
	).toBeVisible();
	expect(gas.queryByText(/[↑↓]/)).toBeNull();
	const wind = row(carriers, "Wind");
	expect(
		wind.getByRole("link", { name: "Wind, carrier, Compare: offshore" }),
	).toBeVisible();
	expect(wind.queryByText(/[↑↓]/)).toBeNull();
});

test("added and removed components each get a row that opens to their names", async () => {
	// Arrange
	comparison = {
		...unchanged("v4", "v6"),
		components: {
			buses: {
				added: [{ name: "Z9", body: {} }],
				removed: [
					{ name: "Z7", body: {} },
					{ name: "Z8", body: {} },
				],
				changed: [],
			},
		},
	};
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Act
	const added = await open("1 component added");
	const removed = await open("2 components removed");

	// Assert
	expect(
		table().getByRole("table", { name: "Buses · Components added" }),
	).toBeVisible();
	expect(
		table().getByRole("table", { name: "Buses · Components removed" }),
	).toBeVisible();
	expect(
		added.getAllByRole("columnheader").map((header) => header.textContent),
	).toEqual(["Component", "Base", "Compare", "Delta"]);
	expect(
		row(added, "Z9")
			.getAllByRole("cell")
			.map((cell) => cell.textContent),
	).toEqual(["—", "Added", ""]);
	expect(
		row(removed, "Z8")
			.getAllByRole("cell")
			.map((cell) => cell.textContent),
	).toEqual(["Present", "Removed", ""]);
	expect(table().getByText("3 changes")).toBeVisible();
});

// Links out

test("Open table sends change_opened for components", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });
	const links = await group("Links");

	// Act
	await userEvent.click(
		links.getByRole("link", { name: "Open table for Links" }),
	);

	// Assert
	expect(
		track.mock.calls.filter(([event]) => event === "change_opened"),
	).toEqual([["change_opened", { section: "components" }]]);
});

test("Open table goes to the type at Compare's version, and a value to its own column's version with ?only=", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Act
	const rows = await open("2 changes to Capacity p_nom");

	// Assert
	expect(
		(await group("Links")).getByRole("link", { name: "Open table for Links" }),
	).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/v6/components/links",
	);
	const first = row(rows, "Z1_4-Z1_2");
	expect(
		first.getByRole("link", { name: "Z1_4-Z1_2, Capacity p_nom, Base: 1,200" }),
	).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/v4/components/links?only=Z1_4-Z1_2",
	);
	expect(
		first.getByRole("link", {
			name: "Z1_4-Z1_2, Capacity p_nom, Compare: 900",
		}),
	).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/v6/components/links?only=Z1_4-Z1_2",
	);
});

test("when Compare is Current, its links go to the network's own Components tab", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v7` });

	// Act
	const rows = await open("1 change to constant");

	// Assert
	expect(
		(await group("Global constraints")).getByRole("link", {
			name: "Open table for Global constraints",
		}),
	).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/components/global_constraints",
	);
	expect(
		row(rows, "CO2 cap").getByRole("link", {
			name: "CO2 cap, constant, Compare: 10,000",
		}),
	).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/components/global_constraints?only=CO2+cap",
	);
});

// What counts as a change

// The other sections

const ONE_DAY = { values: [{ value: 1, snapshots: 24 }], other_snapshots: 0 };

// Mockup 6: v7 against v9 of GB zonal.
function handBuiltMockupSix(): NetworkVersionComparison {
	const base = unchanged("v4", "v6");
	return {
		...base,
		timesteps: {
			changed: true,
			from: base.timesteps.from,
			to: { count: 168, first: "2019-01-01 00:00", last: "2019-01-07 23:00" },
		},
		snapshot_weightings: {
			changed: true,
			weightings: [
				{
					name: "objective",
					changed: true,
					from: ONE_DAY,
					to: { values: [{ value: 3, snapshots: 168 }], other_snapshots: 0 },
				},
				{ name: "stores", changed: false, from: ONE_DAY, to: ONE_DAY },
			],
		},
		description: {
			changed: true,
			from: "Great Britain in 20 zones, one day",
			to: "Great Britain in 20 zones, one week",
		},
		constraints: {
			added: [{ name: "Minimum wind share", expression: "wind >= 0.3" }],
			removed: [],
			changed: [
				{
					name: "Cap",
					fields: [{ field: "expression", from: "a <= 1", to: "a <= 2" }],
				},
			],
		},
		derived_values: {
			added: [],
			removed: [],
			changed: [
				{
					name: "Wind share",
					fields: [{ field: "unit", from: "%", to: "fraction" }],
				},
			],
		},
		series: {
			added: [],
			removed: [],
			changed: [
				{
					type: "loads",
					component: "Z1",
					attribute: "p_set",
					from_length: 24,
					to_length: 168,
				},
				{
					type: "generators",
					component: "Wind",
					attribute: "p_max_pu",
					from_length: 24,
					to_length: 168,
				},
			],
		},
	};
}

async function expandAll() {
	for (const button of await table().findAllByRole("button", {
		expanded: false,
	})) {
		await userEvent.click(button);
	}
}

test("the sections the design does not draw each show their changed rows, and the header counts exactly the rows drawn", async () => {
	// Arrange
	comparison = { ...handBuiltMockupSix(), components: mockupOne().components };

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });
	await expandAll();

	// Assert
	const heading = await table().findByText(/^\d+ changes$/);
	const drawn = table()
		.getAllByRole("row")
		.filter(
			(each) =>
				each.parentElement?.tagName === "TBODY" &&
				within(each).queryByText("(unchanged)") === null,
		);
	expect(heading).toHaveTextContent(`${drawn.length} changes`);
	expect(drawn).toHaveLength(15);
	expect(table().queryByText(/Also changed/)).toBeNull();
});

test("a response shaped as mockup 6 draws the time axis, weightings, description, constraints, derived values and series", async () => {
	// Arrange
	comparison = handBuiltMockupSix();

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });
	await expandAll();

	// Assert
	expect(await table().findByText("9 changes")).toBeVisible();
	const axis = within(
		(await group("Time axis")).getByRole("table", { name: "Time axis" }),
	);
	expect(axis.getAllByRole("row")).toHaveLength(3 + 1);
	expect(row(axis, "Snapshots").getByText("24")).toBeVisible();
	expect(row(axis, "Snapshots").getByText("168")).toBeVisible();
	expect(row(axis, "End").getByText("2019-01-07 23:00")).toBeVisible();
	expect(row(axis, /^Start/).getAllByText("2019-01-01 00:00")).toHaveLength(2);
	expect(row(axis, /^Start/).getByText("(unchanged)")).toBeInTheDocument();

	const weightings = await group("Snapshot weightings");
	expect(
		row(within(weightings.getByRole("table")), "Objective").getByText(
			"3 at every snapshot",
		),
	).toBeVisible();
	expect(weightings.queryByText("Stores")).toBeNull();

	const described = await group("Description");
	expect(
		row(within(described.getByRole("table")), "Description").getByText(
			"Great Britain in 20 zones, one week",
		),
	).toBeVisible();

	const constraints = await group("Custom constraints");
	expect(constraints.getByText("1 constraint added")).toBeVisible();
	expect(constraints.getByText("1 change to Expression")).toBeVisible();
	expect(
		row(
			within(
				constraints.getByRole("table", {
					name: "Custom constraints · Constraints added",
				}),
			),
			"Minimum wind share",
		).getByText("Added"),
	).toBeVisible();

	const derived = await group("Custom statistics");
	expect(
		cells(
			within(derived.getByRole("table", { name: "Custom statistics · Unit" })),
			"Wind share",
		),
	).toEqual(["%", "fraction"]);

	const series = await group("Series");
	expect(series.getByText("2 series changed length")).toBeVisible();
	expect(
		series.getByText("Series are compared by length, not by value."),
	).toBeVisible();
	expect(
		cells(
			within(series.getByRole("table", { name: "Series · Changed length" })),
			"Load.p_set Z1",
		),
	).toEqual(["24 values", "168 values"]);
	expect(
		series.queryAllByRole("link"),
		"none of these groups links out",
	).toHaveLength(0);
});

test("a time axis that changed with the same count, start and end reads Labels differ and counts one change", async () => {
	// Arrange
	const base = unchanged("v4", "v6");
	comparison = { ...base, timesteps: { ...base.timesteps, changed: true } };

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const axis = await group("Time axis");
	expect(axis.getByText("Labels differ")).toBeVisible();
	expect(table().getByText("1 change")).toBeVisible();
	expect(table().queryByText("No differences")).toBeNull();
});

test("a time axis with no snapshots in one version reads None", async () => {
	// Arrange
	const base = unchanged("v4", "v6");
	comparison = {
		...base,
		timesteps: {
			changed: true,
			from: { count: 0, first: null, last: null },
			to: base.timesteps.to,
		},
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const axis = within((await group("Time axis")).getByRole("table"));
	expect(row(axis, /^Start/).getByText("None")).toBeVisible();
	expect(row(axis, "End").getByText("None")).toBeVisible();
	expect(table().getByText("3 changes")).toBeVisible();
});

test("a weighting that changed with the same summary reads Values differ and counts one change", async () => {
	// Arrange
	comparison = {
		...unchanged("v4", "v6"),
		snapshot_weightings: {
			changed: true,
			weightings: [
				{ name: "objective", changed: true, from: ONE_DAY, to: ONE_DAY },
			],
		},
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const weightings = within(
		(await group("Snapshot weightings")).getByRole("table"),
	);
	expect(row(weightings, "Objective").getByText("Values differ")).toBeVisible();
	expect(table().getByText("1 change")).toBeVisible();
});

test("a derived value whose unit alone changed shows and counts as a change", async () => {
	// Arrange
	comparison = {
		...unchanged("v4", "v6"),
		derived_values: {
			added: [],
			removed: [],
			changed: [
				{
					name: "Wind share",
					fields: [{ field: "unit", from: "%", to: "fraction" }],
				},
			],
		},
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const rows = await open("1 change to Unit");
	expect(cells(rows, "Wind share")).toEqual(["%", "fraction"]);
	expect(table().getByText("1 change")).toBeVisible();
	expect(table().queryByText("No differences")).toBeNull();
});

test("an added or removed constraint, derived value and series is one row each", async () => {
	// Arrange
	comparison = {
		...unchanged("v4", "v6"),
		constraints: {
			added: [],
			removed: [{ name: "Old cap", expression: "x <= 1", description: "d" }],
			changed: [],
		},
		derived_values: {
			added: [{ name: "Wind share", expression: "w / t", unit: "%" }],
			removed: [],
			changed: [],
		},
		series: {
			added: [
				{ type: "loads", component: "Z1", attribute: "p_set", length: 24 },
			],
			removed: [
				{ type: "loads", component: "Z2", attribute: "p_set", length: 24 },
			],
			changed: [],
		},
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const removed = await open("1 constraint removed");
	expect(cells(removed, "Old cap")).toEqual(["Present", "Removed"]);
	const added = await open("1 custom statistic added");
	expect(cells(added, "Wind share")).toEqual(["—", "Added"]);
	const seriesAdded = await open("1 series added");
	expect(
		row(seriesAdded, "Load.p_set Z1").getByText("24 values"),
	).toBeVisible();
	const seriesRemoved = await open("1 series removed");
	expect(
		row(seriesRemoved, "Load.p_set Z2").getByText("24 values"),
	).toBeVisible();
	expect(table().getByText("4 changes")).toBeVisible();
});

function cells(rows: ReturnType<typeof within>, name: string) {
	return row(rows, name)
		.getAllByRole("cell")
		.map((cell) => cell.textContent);
}

function weighting(
	from: { value: number; snapshots: number }[],
	to: { value: number; snapshots: number }[],
	others: [number, number] = [0, 0],
) {
	return {
		...unchanged("v4", "v6"),
		snapshot_weightings: {
			changed: true,
			weightings: [
				{
					name: "objective",
					changed: true,
					from: { values: from, other_snapshots: others[0] },
					to: { values: to, other_snapshots: others[1] },
				},
			],
		},
	};
}

async function weightings() {
	return within((await group("Snapshot weightings")).getByRole("table"));
}

test("each section's presence and length rows read their Base and Compare cells in order", async () => {
	// Arrange
	comparison = {
		...unchanged("v4", "v6"),
		constraints: {
			added: [{ name: "New cap", expression: "x <= 1" }],
			removed: [{ name: "Old cap", expression: "x <= 1" }],
			changed: [],
		},
		series: {
			added: [
				{ type: "loads", component: "Z1", attribute: "p_set", length: 24 },
			],
			removed: [
				{ type: "loads", component: "Z2", attribute: "p_set", length: 1 },
			],
			changed: [],
		},
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const added = await open("1 constraint added");
	expect(cells(added, "New cap")).toEqual(["—", "Added"]);
	const removed = await open("1 constraint removed");
	expect(cells(removed, "Old cap")).toEqual(["Present", "Removed"]);
	const seriesAdded = await open("1 series added");
	expect(cells(seriesAdded, "Load.p_set Z1")).toEqual(["—", "24 values"]);
	const seriesRemoved = await open("1 series removed");
	expect(cells(seriesRemoved, "Load.p_set Z2")).toEqual(["1 value", "—"]);
});

test("a section table names its rows Field and has no Delta column, while a component table keeps its Delta", async () => {
	// Arrange
	comparison = { ...handBuiltMockupSix(), components: mockupOne().components };

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });
	await expandAll();

	// Assert
	const derivedTable = (await group("Custom statistics")).getByRole("table", {
		name: "Custom statistics · Unit",
	});
	const derived = within(derivedTable);
	expect(
		derived.getAllByRole("columnheader").map((each) => each.textContent),
	).toEqual(["Field", "Base", "Compare"]);
	expect(
		derivedTable.querySelectorAll("col"),
		"Compare takes the remaining width",
	).toHaveLength(3);
	const links = within(
		(await group("Links")).getByRole("table", {
			name: "Links · Capacity p_nom",
		}),
	);
	expect(
		links.getAllByRole("columnheader").map((each) => each.textContent),
	).toEqual(["Component", "Base", "Compare", "Delta"]);
});

test("a constraint changed in two fields is two rows in two lists, counted twice", async () => {
	// Arrange
	comparison = {
		...unchanged("v4", "v6"),
		constraints: {
			added: [],
			removed: [],
			changed: [
				{
					name: "Cap",
					fields: [
						{ field: "expression", from: "a <= 1", to: "a <= 2" },
						{ field: "description", from: "", to: "Raised" },
					],
				},
			],
		},
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const expression = await open("1 change to Expression");
	expect(cells(expression, "Cap")).toEqual(["a <= 1", "a <= 2"]);
	const described = await open("1 change to Description");
	expect(cells(described, "Cap")).toEqual(["(empty)", "Raised"]);
	expect(table().getByText("2 changes")).toBeVisible();
});

test("weightings are labelled as the endpoint names them, lower case", async () => {
	// Arrange
	comparison = weighting(
		[{ value: 1, snapshots: 24 }],
		[{ value: 3, snapshots: 24 }],
	);

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	expect(
		row(await weightings(), "Objective").getByText("3 at every snapshot"),
	).toBeVisible();
});

test("a weighting whose tied values the API listed in another order reads Values differ", async () => {
	// Arrange
	comparison = weighting(
		[
			{ value: 1, snapshots: 12 },
			{ value: 2, snapshots: 12 },
		],
		[
			{ value: 2, snapshots: 12 },
			{ value: 1, snapshots: 12 },
		],
	);

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	expect(
		row(await weightings(), "Objective").getByText("Values differ"),
	).toBeVisible();
});

test("weights that differ in the fourth decimal place both show", async () => {
	// Arrange
	comparison = weighting(
		[{ value: 1.0001, snapshots: 24 }],
		[{ value: 1.0002, snapshots: 24 }],
	);

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const objective = row(await weightings(), "Objective");
	expect(objective.getByText("1.0001 at every snapshot")).toBeVisible();
	expect(objective.getByText("1.0002 at every snapshot")).toBeVisible();
});

test("a weighting with several values lists each with its snapshots, and the others it did not list", async () => {
	// Arrange
	comparison = weighting(
		[
			{ value: 1, snapshots: 20 },
			{ value: 3, snapshots: 4 },
		],
		[{ value: 1, snapshots: 20 }],
		[0, 1],
	);

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const objective = row(await weightings(), "Objective");
	expect(objective.getByText("1 × 20, 3 × 4")).toBeVisible();
	expect(objective.getByText("1 × 20, +1 other snapshot")).toBeVisible();
});

test("other snapshots alone make a weighting differ, and several read in the plural", async () => {
	// Arrange
	comparison = weighting(
		[{ value: 1, snapshots: 20 }],
		[{ value: 1, snapshots: 20 }],
		[2, 5],
	);

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const objective = row(await weightings(), "Objective");
	expect(objective.getByText("1 × 20, +2 other snapshots")).toBeVisible();
	expect(objective.getByText("1 × 20, +5 other snapshots")).toBeVisible();
});

test("a section's open rows do not open a component type named for the section", async () => {
	// Arrange
	frameworks = {
		pypsa: [...PYPSA, { token: "constraints", glyph: "constraint", rank: 200 }],
	};
	labels.constraints = { expression: "Expression" };
	comparison = {
		...unchanged("v4", "v6"),
		components: {
			constraints: {
				added: [],
				removed: [],
				changed: [
					{
						name: "C1",
						fields: [{ field: "expression", from: "a", to: "b" }],
					},
				],
			},
		},
		constraints: {
			added: [],
			removed: [],
			changed: [
				{
					name: "Cap",
					fields: [{ field: "expression", from: "a <= 1", to: "a <= 2" }],
				},
			],
		},
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });
	const section = await table().findByRole("button", {
		name: "1 change to Expression",
	});
	await userEvent.click(section);

	// Assert
	expect(
		table()
			.getAllByRole("button", { name: /^1 change to expression$/i })
			.map((each) => each.getAttribute("aria-expanded")),
	).toEqual(["false", "true"]);
});

test("two series of one component name and different types or attributes are two rows", async () => {
	// Arrange
	const entry = { component: "Z1", from_length: 24, to_length: 48 };
	comparison = {
		...unchanged("v4", "v6"),
		series: {
			added: [],
			removed: [],
			changed: [
				{ ...entry, type: "loads", attribute: "p_set" },
				{ ...entry, type: "loads", attribute: "q_set" },
				{ ...entry, type: "generators", attribute: "p_max_pu" },
			],
		},
	};

	const errors = vi.spyOn(console, "error").mockImplementation(() => {});

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const rows = await open("3 series changed length");
	expect(errors).not.toHaveBeenCalled();
	errors.mockRestore();
	await waitFor(() =>
		expect(
			rows.getAllByRole("rowheader").map((each) => each.textContent),
		).toEqual(["Load.p_set Z1", "Load.q_set Z1", "Generator.p_max_pu Z1"]),
	);
});

test("a series-only diff still draws every section while the framework's type list fails", async () => {
	// Arrange
	registry = (read) =>
		read === "types" ? problem(500, "/problems/internal", "Down.") : undefined;
	comparison = {
		...handBuiltMockupSix(),
		components: {},
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const series = await group("Series");
	await userEvent.click(
		series.getByRole("button", { name: "2 series changed length" }),
	);
	expect(
		cells(
			within(series.getByRole("table", { name: "Series · Changed length" })),
			"loads.p_set Z1",
		),
	).toEqual(["24 values", "168 values"]);
	expect(await group("Time axis")).toBeTruthy();
	expect(table().queryByRole("button", { name: "Try again" })).toBeNull();
	expect(table().getByText("9 changes")).toBeVisible();
});

test("snapshot weightings that changed with no weighting flagged count as one change", async () => {
	// Arrange
	const base = unchanged("v4", "v6");
	comparison = {
		...base,
		snapshot_weightings: { changed: true, weightings: [] },
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	expect(await group("Snapshot weightings")).toBeTruthy();
	expect(table().getByText("1 change")).toBeVisible();
});

test("two fields that share a display label keep distinct names through their keys", async () => {
	// Arrange
	labels = { generators: { p_nom: "Power", p_set: "Power" } };
	comparison = {
		...unchanged("v4", "v6"),
		components: {
			generators: {
				added: [],
				removed: [],
				changed: [
					{
						name: "Wind",
						fields: [
							{ field: "p_nom", from: 1, to: 2 },
							{ field: "p_set", from: 3, to: 4 },
						],
					},
				],
			},
		},
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const nom = await open("1 change to Power p_nom");
	const set = await open("1 change to Power p_set");
	expect(
		table().getByRole("table", { name: "Generators · Power p_nom" }),
	).toBeVisible();
	expect(
		table().getByRole("table", { name: "Generators · Power p_set" }),
	).toBeVisible();
	expect(
		nom.getByRole("link", { name: "Wind, Power p_nom, Base: 1" }),
	).toBeVisible();
	expect(
		set.getByRole("link", { name: "Wind, Power p_set, Base: 3" }),
	).toBeVisible();
});

test("a series of a type no framework declares is named by its token", async () => {
	// Arrange
	comparison = {
		...unchanged("v4", "v6"),
		series: {
			added: [
				{ type: "widgets", component: "W1", attribute: "rate", length: 3 },
			],
			removed: [],
			changed: [],
		},
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const added = await open("1 series added");
	expect(cells(added, "widgets.rate W1")).toEqual(["—", "3 values"]);
});

test("weights one representable step apart both show", async () => {
	// Arrange
	comparison = weighting(
		[{ value: 1, snapshots: 24 }],
		[{ value: 1.0000000000000002, snapshots: 24 }],
	);

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	expect(cells(await weightings(), "Objective")).toEqual([
		"1 at every snapshot",
		"1.0000000000000002 at every snapshot",
	]);
});

test.each([
	[
		"description",
		{ description: { changed: true, from: "a", to: "b" } },
		"Description",
	],
	[
		"constraints",
		{
			constraints: {
				added: [{ name: "Cap", expression: "x" }],
				removed: [],
				changed: [],
			},
		},
		"Custom constraints",
	],
	[
		"derived values",
		{
			derived_values: {
				added: [{ name: "Share", expression: "x" }],
				removed: [],
				changed: [],
			},
		},
		"Custom statistics",
	],
	[
		"series",
		{
			series: {
				added: [
					{ type: "loads", component: "Z1", attribute: "p_set", length: 2 },
				],
				removed: [],
				changed: [],
			},
		},
		"Series",
	],
])(
	"a change to %s alone is never No differences",
	async (_section, change, heading) => {
		// Arrange
		comparison = { ...unchanged("v4", "v6"), ...change };

		// Act
		await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

		// Assert
		expect(await group(heading)).toBeTruthy();
		expect(table().queryByText("No differences")).toBeNull();
	},
);

test("No differences only when every section is unchanged", async () => {
	// Arrange
	comparison = unchanged("v4", "v6");

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	expect(await table().findByText("No differences")).toBeVisible();
	expect(
		table().getByText("These versions hold the same inputs."),
	).toBeVisible();
	expect(table().queryByText(/changes?$/)).toBeNull();
});

// Calliope

test("a Calliope compare groups by the framework's declared types, with their labels and order", async () => {
	// Arrange
	current = { ...current, framework: "calliope" };
	frameworks = { calliope: CALLIOPE };
	labels = { techs: { cost_storage_cap: "Storage cap cost" } };
	comparison = {
		...unchanged("v4", "v6"),
		components: {
			tech_nodes: {
				added: [],
				removed: [],
				changed: [
					{
						name: "battery:Z1",
						fields: [{ field: "flow_cap_max", from: 10, to: 20 }],
					},
					{
						name: "battery:Z2",
						fields: [{ field: "flow_cap_max", from: 10, to: 25 }],
					},
				],
			},
			techs: {
				added: [],
				removed: [],
				changed: [
					{
						name: "battery",
						fields: [{ field: "cost_storage_cap", from: 200, to: 150 }],
					},
				],
			},
		},
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	await group("Techs");
	expect(
		table()
			.getAllByRole("heading", { level: 3 })
			.map((heading) => heading.textContent),
	).toEqual(["Techs", "Tech nodes"]);
	const cells = (rows: ReturnType<typeof within>, name: string) =>
		row(rows, name)
			.getAllByRole("cell")
			.map((cell) => cell.textContent);
	const techs = await open("1 change to Storage cap cost cost_storage_cap");
	expect(cells(techs, "battery")).toEqual(["200", "150", "↓ −50"]);
	const nodes = await open("2 changes to flow_cap_max");
	expect(cells(nodes, "battery:Z1")).toEqual(["10", "20", "↑ +10"]);
	expect(cells(nodes, "battery:Z2")).toEqual(["10", "25", "↑ +15"]);
	expect(table().getByText("3 changes")).toBeVisible();
});

// States

test("while the compare reads, the table keeps its header and draws no body", async () => {
	// Arrange
	comparison = () => new Promise(() => {});

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	await waitFor(() => expect(compared).toHaveLength(1));
	expect(
		screen.getByRole("region", { name: "Compare versions" }),
	).toHaveAttribute("aria-busy", "true");
	expect(table().queryByText("No differences")).toBeNull();
	expect(table().queryByRole("heading", { level: 3 })).toBeNull();
});

test("a failed compare read shows its detail, and Try again reads it again", async () => {
	// Arrange
	let fail = true;
	comparison = () => {
		if (fail)
			throw problem(503, "/problems/unavailable", "The server did not answer.");
		return mockupOne();
	};
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });
	expect(
		await table().findByText("The comparison could not be read."),
	).toBeVisible();
	expect(table().getByRole("alert")).toHaveTextContent(
		"The comparison could not be read.The server did not answer.",
	);
	expect(
		screen.getByRole("region", { name: "Compare versions" }),
	).toHaveAttribute("aria-busy", "false");

	// Act
	fail = false;
	await userEvent.click(table().getByRole("button", { name: "Try again" }));

	// Assert
	expect(await group("Links")).toBeTruthy();
});

test("a version gone since the list loaded says so, and Pick again clears both picks and reads the list again", async () => {
	// Arrange
	comparison = () => {
		throw problem(404, "/problems/version-not-found", "No such version.");
	};
	const { router } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v4&to=v6`,
	});
	expect(
		await table().findByText("One of these versions no longer exists."),
	).toBeVisible();
	const reads = listReads;

	// Act
	await userEvent.click(table().getByRole("button", { name: "Pick again" }));

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ from: "", to: "" }),
	);
	await waitFor(() => expect(listReads).toBeGreaterThan(reads));
	expect(
		await table().findByText("Pick two versions to compare"),
	).toBeVisible();
});

test("an open attribute stays open while an uncached pair reads", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });
	await open("2 changes to Capacity p_nom");
	let release = () => {};
	comparison = () =>
		new Promise((resolve) => {
			release = () => resolve(mockupOne());
		});

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: /^v5, Edit 5, / }),
	);
	await waitFor(() =>
		expect(compared).toContainEqual({ from: "v5", to: "v6" }),
	);
	expect(table().queryByRole("heading", { name: "Links" })).toBeNull();
	release();

	// Assert
	expect(
		await table().findByRole("button", { name: /2 changes to Capacity p_nom/ }),
	).toHaveAttribute("aria-expanded", "true");
});

test("one component with several changed fields counts each, in the registry's field order", async () => {
	// Arrange
	comparison = {
		...unchanged("v4", "v6"),
		components: {
			generators: {
				added: [],
				removed: [],
				changed: [
					{
						name: "Wind",
						fields: [
							{ field: "marginal_cost", from: 0, to: 2 },
							{ field: "p_nom", from: 100, to: 200 },
						],
					},
					{
						name: "Gas",
						fields: [{ field: "marginal_cost", from: 10, to: 5 }],
					},
				],
			},
		},
		summary: { added: 0, removed: 0, changed: 2 },
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const generators = await group("Generators");
	expect(
		generators.getAllByRole("button").map((button) => button.textContent),
	).toEqual([
		"1 change to Capacity p_nom 1 changed",
		"2 changes to Marginal cost marginal_cost 2 changed",
	]);
	expect(table().getByText("3 changes")).toBeVisible();
});

test("types of equal rank follow their url token", async () => {
	// Arrange
	frameworks = {
		pypsa: [
			{ token: "stores", glyph: "store", rank: 30 },
			{ token: "links", glyph: "link", rank: 30 },
		],
	};
	const one = {
		added: [{ name: "New", body: {} }],
		removed: [],
		changed: [],
	};
	comparison = {
		...unchanged("v4", "v6"),
		components: { stores: one, links: one },
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	await group("Links");
	expect(
		table()
			.getAllByRole("heading", { level: 3 })
			.map((heading) => heading.textContent),
	).toEqual(["Links", "Stores"]);
});

test("a field named added and the added components open apart", async () => {
	// Arrange
	comparison = {
		...unchanged("v4", "v6"),
		components: {
			generators: {
				added: [{ name: "Gas", body: {} }],
				removed: [],
				changed: [
					{ name: "Wind", fields: [{ field: "added", from: 1, to: 2 }] },
				],
			},
		},
	};
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Act
	await open("1 change to added");

	// Assert
	expect(
		table().getByRole("button", { name: "1 component added" }),
	).toHaveAttribute("aria-expanded", "false");
});

test("values read as the registry describes them: curves, lists, true and false, tiny changes and empty text", async () => {
	// Arrange
	curves = ["efficiency"];
	comparison = {
		...unchanged("v4", "v6"),
		components: {
			generators: {
				added: [],
				removed: [],
				changed: [
					{
						name: "Wind",
						fields: [
							{
								field: "efficiency",
								from: { "0": 0.3, "1": 0.4 },
								to: { "0": 0.3, "0.5": 0.35, "1": 0.45 },
							},
							{ field: "bus", from: ["Z1", "Z2"], to: ["Z1"] },
							{ field: "p_set", from: { a: 1 }, to: { a: 2 } },
							{ field: "committable", from: false, to: true },
							{ field: "marginal_cost", from: 1, to: 1.0000001 },
							{ field: "p_nom", from: "", to: 5 },
						],
					},
				],
			},
		},
	};
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Act
	const cells = async (title: string) =>
		row(await open(title), "Wind")
			.getAllByRole("cell")
			.map((cell) => cell.textContent);

	// Assert
	expect(await cells("1 change to efficiency")).toEqual([
		"curve · 2 points",
		"curve · 3 points",
		"",
	]);
	expect(await cells("1 change to bus")).toEqual(['["Z1","Z2"]', '["Z1"]', ""]);
	expect(await cells("1 change to p_set")).toEqual(['{"a":1}', '{"a":2}', ""]);
	expect(await cells("1 change to committable")).toEqual(["false", "true", ""]);
	expect(await cells("1 change to Marginal cost marginal_cost")).toEqual([
		"1",
		"1.0000001",
		"↑ +0.0000001",
	]);
	expect(await cells("1 change to Capacity p_nom")).toEqual([
		"(empty)",
		"5",
		"",
	]);
});

test("while the framework's types are read, the card stays busy and draws no body", async () => {
	// Arrange
	registry = () => "pending";

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	await waitFor(() => expect(registryReads).not.toEqual([]));
	await waitFor(() => expect(compared).toHaveLength(1));
	expect(
		screen.getByRole("region", { name: "Compare versions" }),
	).toHaveAttribute("aria-busy", "true");
	expect(table().queryByRole("heading", { level: 3 })).toBeNull();
	expect(table().queryByText("No differences")).toBeNull();
});

test("a failed read of the framework's types shows its detail, and Try again reads it again", async () => {
	// Arrange
	registry = () =>
		problem(503, "/problems/unavailable", "The registry did not answer.");
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });
	expect(
		await table().findByText("The registry did not answer."),
	).toBeVisible();

	// Act
	registry = () => undefined;
	await userEvent.click(table().getByRole("button", { name: "Try again" }));

	// Assert
	expect(await group("Links")).toBeTruthy();
});

test("a compare with no component changes reads nothing from the framework", async () => {
	// Arrange
	comparison = {
		...unchanged("v4", "v6"),
		description: { changed: true, from: "One day", to: "One week" },
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	expect(await group("Description")).toBeTruthy();
	expect(registryReads).toEqual([]);
	expect(
		screen.getByRole("region", { name: "Compare versions" }),
	).toHaveAttribute("aria-busy", "false");
});

test("a curve changed at the same number of points names its points", async () => {
	// Arrange
	curves = ["efficiency"];
	comparison = {
		...unchanged("v4", "v6"),
		components: {
			generators: {
				added: [],
				removed: [],
				changed: [
					{
						name: "Wind",
						fields: [
							{
								field: "efficiency",
								from: { "0": 0.3, "1000": 0.4 },
								to: { "0": 0.3, "1000": 0.5 },
							},
						],
					},
				],
			},
		},
	};
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Act
	const wind = row(await open("1 change to efficiency"), "Wind");

	// Assert
	const after = wind.getByRole("link", {
		name: "Wind, efficiency, Compare: curve · 2 points (0: 0.3; 1,000: 0.5)",
	});
	expect(after).toHaveTextContent("curve · 2 points");
	expect(after).toHaveAttribute("title", "0: 0.3; 1,000: 0.5");
	expect(
		wind.getByRole("link", {
			name: "Wind, efficiency, Base: curve · 2 points (0: 0.3; 1,000: 0.4)",
		}),
	).toHaveAttribute("title", "0: 0.3; 1,000: 0.4");
});

test("each Open table link names its type", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	expect(
		(await group("Generators")).getByRole("link", {
			name: "Open table for Generators",
		}),
	).toHaveTextContent("Open table");
	expect(
		(await group("Links")).getByRole("link", { name: "Open table for Links" }),
	).toBeVisible();
});

test("one changed type's description failing shows the failure with its title, and Try again reads it again", async () => {
	// Arrange
	registry = (read) =>
		read === "generators"
			? problem(503, "/problems/unavailable", "The generators did not load.")
			: undefined;
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });
	expect(
		await table().findByText("The generators did not load."),
	).toBeVisible();
	expect(
		table().getByText("The component types could not be read."),
	).toBeVisible();
	expect(table().queryByText("The comparison could not be read.")).toBeNull();
	expect(
		screen.getByRole("region", { name: "Compare versions" }),
	).toHaveAttribute("aria-busy", "false");

	// Act
	registry = () => undefined;
	await userEvent.click(table().getByRole("button", { name: "Try again" }));

	// Assert
	expect(await group("Generators")).toBeTruthy();
});

test("a failed refresh of the framework's types keeps the table it already drew", async () => {
	// Arrange
	const { queryClient } = await renderWithRouter({
		initialLocation: `${HISTORY}?from=v4&to=v6`,
	});
	await group("Links");
	registry = () =>
		problem(503, "/problems/unavailable", "The registry did not answer.");

	// Act
	await act(async () =>
		queryClient.refetchQueries({
			queryKey: getListFrameworkComponentTypesQueryKey("pypsa"),
		}),
	);

	// Assert
	expect(registryReads.filter((read) => read === "types")).toHaveLength(2);
	expect(await group("Links")).toBeTruthy();
	expect(table().queryByText("The registry did not answer.")).toBeNull();
});

test("a link the route could not check does not start a compare of its ids", async () => {
	// Arrange
	current = { ...current, version_id: "v8" };

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v99` });

	// Assert
	expect(await screen.findByText("Pick one more")).toBeVisible();
	expect(compared).toEqual([]);
});

test("a failed description shows at once, and the card is not busy, while another framework's types still read", async () => {
	// Arrange
	frameworks = { pypsa: PYPSA, calliope: CALLIOPE };
	frameworkAt = { v4: "calliope", v6: "pypsa" };
	server.use(
		getListFrameworkComponentTypesMockHandler(async ({ params }) => {
			if (params.framework === "calliope") await new Promise(() => {});
			return { items: PYPSA.map(typeSummary) };
		}),
	);
	registry = (read) =>
		read === "generators"
			? problem(503, "/problems/unavailable", "The generators did not load.")
			: undefined;

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	expect(
		await table().findByText("The generators did not load."),
	).toBeVisible();
	expect(
		screen.getByRole("region", { name: "Compare versions" }),
	).toHaveAttribute("aria-busy", "false");
});

test("each changed type takes its labels from the framework that declares it, and a type none declares reads by its names", async () => {
	// Arrange
	frameworks = { pypsa: PYPSA, calliope: CALLIOPE };
	frameworkAt = { v4: "pypsa", v6: "calliope" };
	labels = {
		generators: { marginal_cost: "Marginal cost" },
		techs: { cost_storage_cap: "Storage cap cost" },
	};
	const one = (field: string) => ({
		added: [],
		removed: [],
		changed: [{ name: "A", fields: [{ field, from: 1, to: 2 }] }],
	});
	comparison = {
		...unchanged("v4", "v6"),
		components: {
			generators: one("marginal_cost"),
			techs: one("cost_storage_cap"),
			shapes: one("geometry_area"),
		},
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	await group("Shapes");
	expect(
		table()
			.getAllByRole("heading", { level: 3 })
			.map((heading) => heading.textContent),
	).toEqual(["Techs", "Generators", "Shapes"]);
	expect(
		(await group("Generators")).getByRole("button", {
			name: "1 change to Marginal cost marginal_cost",
		}),
	).toBeVisible();
	expect(
		(await group("Techs")).getByRole("button", {
			name: "1 change to Storage cap cost cost_storage_cap",
		}),
	).toBeVisible();
	expect(
		(await group("Shapes")).getByRole("button", {
			name: "1 change to geometry_area",
		}),
	).toBeVisible();
	expect(table().queryByRole("alert")).toBeNull();
});

test("a changed type whose description is gone reads by its field names", async () => {
	// Arrange
	registry = (read) =>
		read === "links"
			? problem(404, "/problems/component-type-not-found", "No type.")
			: undefined;

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	expect(
		(await group("Links")).getByRole("button", {
			name: "2 changes to p_nom",
		}),
	).toBeVisible();
	expect(table().queryByRole("alert")).toBeNull();
});

test("when Current cannot be read, the card shows that and is not busy while the versions' frameworks still read", async () => {
	// Arrange
	let networkReads = 0;
	server.use(
		getGetNetworkMockHandler(async ({ request }) => {
			if (new URL(request.url).searchParams.has("version")) {
				await new Promise(() => {});
			}
			networkReads += 1;
			if (networkReads > 1) {
				throw problem(
					503,
					"/problems/unavailable",
					"The network did not load.",
				);
			}
			return current;
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	expect(await table().findByText("The network did not load.")).toBeVisible();
	await waitFor(() => expect(compared).toHaveLength(1));
	expect(
		screen.getByRole("region", { name: "Compare versions" }),
	).toHaveAttribute("aria-busy", "false");
});
