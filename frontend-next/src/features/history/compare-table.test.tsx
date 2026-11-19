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
import { getGetFrameworkComponentTypeResponseMock } from "@tz-ps-conductor/sdk/generated/registry/registry.faker";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const HISTORY = "/projects/gb/networks/zonal/versions";

let current: Network;
let versions: NetworkVersion[];
let comparison:
	| NetworkVersionComparison
	| (() => NetworkVersionComparison | Promise<NetworkVersionComparison>);
let compared: { from: string | null; to: string | null }[];
let listReads: number;
let types: { token: string; glyph: TypeGlyph; rank: number }[];
let labels: Record<string, Record<string, string>>;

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

const PYPSA = [
	{ token: "buses", glyph: "node", rank: 10 },
	{ token: "links", glyph: "link", rank: 30 },
	{ token: "generators", glyph: "generator", rank: 50 },
	{ token: "global_constraints", glyph: "constraint", rank: 100 },
] satisfies typeof types;

function typeSummary({
	token,
	glyph,
	rank,
}: (typeof types)[number]): ComponentTypeSummary {
	return {
		component_type: token,
		url_token: token,
		field_count: 1,
		display: { glyph, rank, visibility: "always" },
	};
}

function description(token: string): ComponentTypeDescription {
	const [template] = getGetFrameworkComponentTypeResponseMock().fields;
	return {
		component_type: token,
		url_token: token,
		display: { glyph: "generic", rank: 0, visibility: "always" },
		fields: Object.entries(labels[token] ?? {}).map(([name, display]) => ({
			...(template as NonNullable<typeof template>),
			name,
			display_name: display,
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
		...unchanged("v6", "v7"),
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
	types = PYPSA;
	labels = {
		links: { p_nom: "Nominal power" },
		generators: { marginal_cost: "Marginal cost", carrier: "Carrier" },
		global_constraints: { constant: "Constant" },
	};
	server.use(
		getGetNetworkMockHandler(() => current),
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
		getListFrameworkComponentTypesMockHandler(() => ({
			items: types.map(typeSummary),
		})),
		getGetFrameworkComponentTypeMockHandler(({ params }) =>
			description(String(params.type)),
		),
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
		}),
	);
});

function table() {
	return within(screen.getByRole("region", { name: "Compare versions" }));
}

async function group(name: string) {
	return within(await table().findByRole("region", { name }));
}

async function open(name: string) {
	const button = await table().findByRole("button", { name });
	await userEvent.click(button);
	const list = document.getElementById(
		button.getAttribute("aria-controls") ?? "",
	);
	expect(list).toHaveRole("list");
	return within(list as HTMLElement);
}

function row(list: ReturnType<typeof within>, name: string) {
	return within(
		(list.getAllByRole("listitem") as HTMLElement[]).find(
			(item: HTMLElement) => within(item).queryByText(name) !== null,
		) as HTMLElement,
	);
}

// The table body

test("the table groups each changed type by attribute then component, and counts every change", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	const links = await group("Links");
	expect(
		links.getByRole("button", { name: /2 changes to Nominal power p_nom/ }),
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
		constraints.getByRole("button", { name: "1 change to constant 1 changed" }),
	).toBeVisible();
	expect(
		table()
			.getAllByRole("heading", { level: 3 })
			.map((heading) => heading.textContent),
	).toEqual(["Links", "Generators", "Global constraints"]);
	expect(table().getByText("6 changes")).toBeVisible();
	expect(compared).toContainEqual({ from: "v4", to: "v6" });
});

test("an attribute opens to its components with Base, Compare and the Delta", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Act
	const rows = await open("2 changes to Nominal power p_nom 2 changed");

	// Assert
	const first = row(rows, "Z1_4-Z1_2");
	expect(first.getByRole("link", { name: "Base 1,200" })).toBeVisible();
	expect(first.getByRole("link", { name: "Compare 900" })).toBeVisible();
	expect(first.getByText("↓ −300")).toBeVisible();
	expect(rows.getAllByRole("listitem")).toHaveLength(2);
	expect(
		table().getByRole("button", { name: /Nominal power/ }),
	).toHaveAttribute("aria-expanded", "true");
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
	const costs = await open(
		"2 changes to Marginal cost marginal_cost 2 changed",
	);
	const carriers = await open("1 change to carrier 1 changed");

	// Assert
	expect(row(costs, "Wind").getByText("↑ +1.5")).toBeVisible();
	const gas = row(costs, "Gas");
	expect(gas.getByRole("link", { name: "Base default" })).toBeVisible();
	expect(gas.getByRole("link", { name: "Compare 40" })).toBeVisible();
	expect(gas.queryByText(/[↑↓]/)).toBeNull();
	const wind = row(carriers, "Wind");
	expect(wind.getByRole("link", { name: "Compare offshore" })).toBeVisible();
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
	const added = await open("1 component added 1 added");
	const removed = await open("2 components removed 2 removed");

	// Assert
	expect(row(added, "Z9").getByText("—")).toBeVisible();
	expect(row(added, "Z9").getByText("Added")).toBeVisible();
	expect(row(removed, "Z8").getByText("Present")).toBeVisible();
	expect(row(removed, "Z8").getByText("Removed")).toBeVisible();
	expect(table().getByText("3 changes")).toBeVisible();
});

// Links out

test("Open table goes to the type at Compare's version, and a value to its own column's version with ?only=", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Act
	const rows = await open("2 changes to Nominal power p_nom 2 changed");

	// Assert
	expect(
		(await group("Links")).getByRole("link", { name: "Open table" }),
	).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/v6/components/links",
	);
	const first = row(rows, "Z1_4-Z1_2");
	expect(first.getByRole("link", { name: "Base 1,200" })).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/v4/components/links?only=Z1_4-Z1_2",
	);
	expect(first.getByRole("link", { name: "Compare 900" })).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/v6/components/links?only=Z1_4-Z1_2",
	);
});

test("when Compare is Current, its links go to the network's own Components tab", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v7` });

	// Act
	const rows = await open("1 change to constant 1 changed");

	// Assert
	expect(
		(await group("Global constraints")).getByRole("link", {
			name: "Open table",
		}),
	).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/components/global_constraints",
	);
	expect(
		row(rows, "CO2 cap").getByRole("link", { name: "Compare 10,000" }),
	).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/components/global_constraints?only=CO2+cap",
	);
});

// What counts as a change

test("a series-only change reads Also changed: series, not No differences", async () => {
	// Arrange
	comparison = {
		...unchanged("v4", "v6"),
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

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	expect(await table().findByText("Also changed: series")).toBeVisible();
	expect(table().queryByText("No differences")).toBeNull();
	expect(table().getByText("2 changes")).toBeVisible();
});

test("Also changed names every other changed section, and each counts by its rows", async () => {
	// Arrange
	const base = unchanged("v4", "v6");
	comparison = {
		...base,
		timesteps: {
			changed: true,
			from: base.timesteps.from,
			to: { ...base.timesteps.from, count: 168, last: "2019-01-07 23:00" },
		},
		snapshot_weightings: {
			changed: true,
			weightings: [
				{
					name: "objective",
					changed: true,
					from: { values: [{ value: 1, snapshots: 24 }], other_snapshots: 0 },
					to: { values: [{ value: 3, snapshots: 24 }], other_snapshots: 0 },
				},
				{
					name: "stores",
					changed: false,
					from: { values: [{ value: 1, snapshots: 24 }], other_snapshots: 0 },
					to: { values: [{ value: 1, snapshots: 24 }], other_snapshots: 0 },
				},
			],
		},
		description: { changed: true, from: "One day", to: "One week" },
		constraints: {
			added: [{ name: "Minimum wind share", expression: "x >= 0" }],
			removed: [],
			changed: [
				{
					name: "Cap",
					fields: [{ field: "expression", from: "a", to: "b" }],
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
		components: mockupOne().components,
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	expect(
		await table().findByText(
			"Also changed: time axis, snapshot weightings, description, custom constraints, derived values",
		),
	).toBeVisible();
	expect(table().getByText("13 changes")).toBeVisible();
});

test("a time axis that changed with the same count, start and end counts as one change", async () => {
	// Arrange
	const base = unchanged("v4", "v6");
	comparison = {
		...base,
		timesteps: { ...base.timesteps, changed: true },
	};

	// Act
	await renderWithRouter({ initialLocation: `${HISTORY}?from=v4&to=v6` });

	// Assert
	expect(await table().findByText("Also changed: time axis")).toBeVisible();
	expect(table().getByText("1 change")).toBeVisible();
});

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
	expect(table().queryByText(/Also changed/)).toBeNull();
	expect(table().queryByText(/changes?$/)).toBeNull();
});

// Calliope

test("a Calliope compare groups by the framework's declared types, with their labels and order", async () => {
	// Arrange
	current = { ...current, framework: "calliope" };
	types = [
		{ token: "nodes", glyph: "node", rank: 10 },
		{ token: "techs", glyph: "technology", rank: 20 },
		{ token: "tech_nodes", glyph: "process", rank: 30 },
	];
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
	expect(
		(await group("Techs")).getByRole("button", {
			name: /1 change to Storage cap cost cost_storage_cap/,
		}),
	).toBeVisible();
	expect(
		(await group("Tech nodes")).getByRole("button", {
			name: /1 change to flow_cap_max/,
		}),
	).toBeVisible();
	expect(table().getByText("2 changes")).toBeVisible();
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
	expect(table().getByText("The server did not answer.")).toBeVisible();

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
