import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	ComponentTypeDescription,
	ComponentTypeSummary,
	IncomingReference,
	Network,
	NetworkSeriesIndexSeries,
	NetworkVersion,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getCompareNetworkVersionsMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesIndexMockHandler,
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
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { draftComparison } from "@/features/history/draft-comparison";
import { storeInIndexedDb } from "@/test/indexed-db";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const NETWORK = "/projects/gb/networks/zonal";
const COMPARE_DRAFT = `${NETWORK}/versions?from=v7&to=~draft`;
const API = `/api${NETWORK}`;

let current: Network;
let rows: Record<string, ComponentBody[]>;
let held: NetworkSeriesIndexSeries;
let compared: number;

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

function page<T>(items: T[]) {
	return { items, total: items.length, limit: 200, offset: 0 };
}

const TYPES = [
	["buses", "Bus", 10],
	["lines", "Line", 20],
	["generators", "Generator", 50],
	["shapes", "Shape", 90],
] as const;

const TYPE_ITEMS: ComponentTypeSummary[] = TYPES.map(
	([token, singular, rank]) => ({
		component_type: singular,
		url_token: token,
		field_count: 1,
		display: {
			glyph: "generic" as const,
			rank,
			visibility: "always" as const,
			section: { slug: "other", rank: 0 },
			parent: null,
		},
	}),
);

// A Shape's `idx` names a component of the type its `component` holds, so it is listed
// for every type.
const SHAPE_IDX: IncomingReference = {
	component_type: "Shape",
	field: "idx",
	pattern: null,
};

const BUS_REFERENCES: IncomingReference[] = [
	{ component_type: "Line", field: "bus0", pattern: null },
	{ component_type: "Line", field: "bus1", pattern: null },
	{ component_type: "Generator", field: "bus", pattern: null },
	SHAPE_IDX,
];

const [FIELD] = getGetFrameworkComponentTypeResponseMock().fields;

const GENERATOR_FIELDS = [
	{
		...(FIELD as NonNullable<typeof FIELD>),
		name: "efficiency",
		display_name: "efficiency",
		curve: { x: "p_pu", scaled_by: "p_nom", one_sign: true },
		references: null,
	},
];

const SHAPE_FIELDS = [
	{
		...(FIELD as NonNullable<typeof FIELD>),
		name: "idx",
		display_name: "idx",
		references: {
			kind: "component" as const,
			component_types: [],
			type_from_field: "component",
			component_type: null,
			strength: "advisory" as const,
			also_catalogue: false,
		},
	},
];

function description(token: string): ComponentTypeDescription {
	const singular = TYPES.find(([each]) => each === token)?.[1] ?? token;
	return {
		component_type: singular,
		url_token: token,
		display: {
			glyph: "generic",
			rank: 0,
			visibility: "always",
			section: { slug: "other", rank: 0 },
			parent: null,
		},
		fields:
			token === "shapes"
				? SHAPE_FIELDS
				: token === "generators"
					? GENERATOR_FIELDS
					: [],
		port_families: [],
		referenced_by: token === "buses" ? BUS_REFERENCES : [SHAPE_IDX],
	};
}

beforeEach(() => {
	current = getGetNetworkResponseMock({
		project: "gb",
		name: "zonal",
		framework: "pypsa",
		version_id: "v7",
		status: "not_run",
		description: "",
		timesteps: ["t0", "t1", "t2"],
		constraints: [
			{ name: "cap", expression: "a <= 1" },
			{ name: "old", expression: "b <= 2", description: "gone" },
		],
		derived_values: [],
		component_counts: { buses: 3 },
	});
	rows = {
		buses: [
			{ component_type: "Bus", name: "North", x: 1, y: 2, v_nom: 110 },
			{ component_type: "Bus", name: "South", x: 3, y: 4 },
			{ component_type: "Bus", name: "West", x: 0, y: 0 },
		],
		lines: [
			{
				component_type: "Line",
				name: "n-s",
				bus0: "North",
				bus1: "South",
				s_nom: 100,
			},
			{
				component_type: "Line",
				name: "s-w",
				bus0: "South",
				bus1: "West",
				s_nom: 100,
			},
		],
		generators: [
			{ component_type: "Generator", name: "g1", bus: "North", p_nom: 50 },
			{ component_type: "Generator", name: "g2", bus: "West", p_nom: 10 },
		],
	};
	held = {
		generators: { p_max_pu: { g1: 3, g2: 3 } },
		buses: { v_mag_pu_set: { North: 3 } },
	};
	compared = 0;
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return asked === null ? current : { ...current, version_id: asked };
		}),
		getGetNetworkVersionMockHandler(({ params }) =>
			version(Number(String(params.versionId).slice(1))),
		),
		getListNetworkVersionsMockHandler(() => ({
			items: Array.from({ length: 7 }, (_, index) => version(index + 1)),
		})),
		getCompareNetworkVersionsMockHandler(() => {
			compared += 1;
			throw HttpResponse.json({}, { status: 500 });
		}),
		getListComponentsMockHandler(({ params, request }) => {
			expect(new URL(request.url).searchParams.get("version")).toBe("v7");
			return { version_id: "v7", ...page(rows[String(params.type)] ?? []) };
		}),
		getGetNetworkSeriesIndexMockHandler(({ request }) => {
			expect(new URL(request.url).searchParams.get("version")).toBe("v7");
			return { version_id: "v7", series: held };
		}),
		getListFrameworkComponentTypesMockHandler({ items: TYPE_ITEMS }),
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
			mcp_server: { is_available: false, reason: "configured", detail: "" },
		}),
	);
});

function seed(record: Record<string, unknown>) {
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [],
		series: {},
		...record,
	});
}

function table() {
	return within(screen.getByRole("region", { name: "Compare versions" }));
}

async function group(name: string) {
	const heading = await table().findByRole("heading", { level: 3, name });
	return within(heading.closest("[data-type]") as HTMLElement);
}

async function opened(name: string | RegExp, scope = table()) {
	const button = await scope.findByRole("button", { name });
	await userEvent.click(button);
	return within(
		document.getElementById(
			button.getAttribute("aria-controls") ?? "",
		) as HTMLElement,
	);
}

function cells(rows: ReturnType<typeof within>, name: string) {
	const found = (rows.getAllByRole("row") as HTMLElement[]).find(
		(each) => within(each).queryByRole("rowheader", { name }) !== null,
	) as HTMLElement;
	return within(found)
		.getAllByRole("cell")
		.map((cell) => cell.textContent);
}

function rowNames(rows: ReturnType<typeof within>) {
	return (rows.getAllByRole("rowheader") as HTMLElement[]).map(
		(header) => header.textContent,
	);
}

const RENAME_NORTH = {
	op: "update",
	type: "buses",
	name: "North",
	patch: { name: "Nord" },
	before: { name: "North" },
};

test("Compare · Draft lists what the draft adds, changes and removes, a rename as one removed and one added", async () => {
	// Arrange
	seed({
		entries: [
			{ op: "create", type: "buses", name: "East", body: { x: 14, y: 52 } },
			{
				op: "update",
				type: "generators",
				name: "g1",
				patch: { p_nom: 80 },
				before: { p_nom: 50 },
			},
			RENAME_NORTH,
			{
				op: "delete",
				type: "generators",
				name: "g2",
				cascade: false,
				referrers: [],
			},
		],
	});

	// Act
	await renderWithRouter({ initialLocation: COMPARE_DRAFT });

	// Assert
	expect(await table().findByText("10 changes")).toBeVisible();
	const buses = await group("Buses");
	expect(rowNames(await opened(/2 components added/, buses))).toEqual([
		"East",
		"Nord",
	]);
	expect(rowNames(await opened(/1 component removed/, buses))).toEqual([
		"North",
	]);
	const generators = await group("Generators");
	expect(
		cells(await opened(/1 change to p_nom/, generators), "g1").slice(0, 2),
	).toEqual(["50", "80"]);
	expect(
		cells(await opened(/1 change to bus$/, generators), "g1").slice(0, 2),
	).toEqual(["North", "Nord"]);
	expect(rowNames(await opened(/1 component removed/, generators))).toEqual([
		"g2",
	]);
	const lines = await opened(/1 change to bus0/);
	expect(rowNames(lines)).toEqual(["n-s"]);
	expect(cells(lines, "n-s").slice(0, 2)).toEqual(["North", "Nord"]);
	expect(compared).toBe(0);
});

test("a draft value links to the live network's Components tab, and a Base value, which the live tabs no longer show, links nowhere", async () => {
	// Arrange
	seed({
		entries: [
			{
				op: "update",
				type: "generators",
				name: "g1",
				patch: { p_nom: 80 },
				before: { p_nom: 50 },
			},
		],
	});
	await renderWithRouter({ initialLocation: COMPARE_DRAFT });

	// Act
	const rows = await opened(/1 change to p_nom/);

	// Assert
	expect(
		rows.getByRole("link", { name: "g1, p_nom, Compare: 80" }),
	).toHaveAttribute("href", `${NETWORK}/components/generators?only=g1`);
	expect(
		table().getByRole("link", { name: "Open table for Generators" }),
	).toHaveAttribute("href", `${NETWORK}/components/generators`);
	expect(cells(rows, "g1").slice(0, 2)).toEqual(["50", "80"]);
	const [base] = rows.getAllByRole("cell");
	expect(within(base as HTMLElement).queryByRole("link")).toBeNull();
});

test("a cascade delete removes its referrers with it and leaves out a create it takes, beside a renamed line", async () => {
	// Arrange
	seed({
		entries: [
			{
				op: "create",
				type: "generators",
				name: "g3",
				body: { bus: "North", p_nom: 5 },
			},
			{
				op: "update",
				type: "lines",
				name: "s-w",
				patch: { name: "south-west", s_nom: 200 },
				before: { name: "s-w", s_nom: 100 },
			},
			{
				op: "delete",
				type: "buses",
				name: "North",
				cascade: true,
				referrers: [
					{ type: "lines", name: "n-s" },
					{ type: "generators", name: "g1" },
					{ type: "generators", name: "g3" },
				],
			},
		],
	});

	// Act
	await renderWithRouter({ initialLocation: COMPARE_DRAFT });

	// Assert
	expect(await table().findByText("7 changes")).toBeVisible();
	const lines = await group("Lines");
	const renamed = await opened(/1 component added/, lines);
	expect(rowNames(renamed)).toEqual(["south-west"]);
	expect(rowNames(await opened(/2 components removed/, lines))).toEqual([
		"n-s",
		"s-w",
	]);
	const generators = await group("Generators");
	expect(rowNames(await opened(/1 component removed/, generators))).toEqual([
		"g1",
	]);
	expect(generators.queryByRole("button", { name: /added/ })).toBeNull();
	expect(
		rowNames(await opened(/1 component removed/, await group("Buses"))),
	).toEqual(["North"]);
});

test("Compare · Draft lists the custom constraints the draft adds, changes and removes", async () => {
	// Arrange
	seed({
		constraints: [
			{
				op: "update",
				type: "custom_constraints",
				name: "cap",
				patch: { expression: "a <= 2" },
				before: { expression: "a <= 1" },
			},
			{
				op: "delete",
				type: "custom_constraints",
				name: "old",
				cascade: false,
				referrers: [],
			},
			{
				op: "create",
				type: "custom_constraints",
				name: "new",
				id: "c1",
				body: { expression: "c >= 0" },
			},
		],
	});

	// Act
	await renderWithRouter({ initialLocation: COMPARE_DRAFT });

	// Assert
	expect(await table().findByText("3 changes")).toBeVisible();
	await group("Custom constraints");
	expect(rowNames(await opened("1 constraint added"))).toEqual(["new"]);
	expect(rowNames(await opened("1 constraint removed"))).toEqual(["old"]);
	expect(
		cells(await opened("1 change to Expression"), "cap").slice(0, 2),
	).toEqual(["a <= 1", "a <= 2"]);
});

test("series follow their component: added with a created one, moved by a rename, dropped by a delete or a removal, and an edit of one held is no difference", async () => {
	// Arrange
	held = {
		generators: { p_max_pu: { g1: 3, g2: 3 }, marginal_cost: { g1: 3 } },
		buses: { v_mag_pu_set: { North: 3 } },
	};
	seed({
		entries: [
			{ op: "create", type: "buses", name: "East", body: { x: 14, y: 52 } },
			RENAME_NORTH,
			{
				op: "delete",
				type: "generators",
				name: "g2",
				cascade: false,
				referrers: [],
			},
		],
		series: {
			buses: { v_mag_pu_set: { East: { "0": "1.02" } } },
			generators: { p_max_pu: { g1: { "1": "0.5" } } },
		},
		seriesRemoved: { generators: { marginal_cost: { g1: true } } },
	});

	// Act
	await renderWithRouter({ initialLocation: COMPARE_DRAFT });

	// Assert
	const series = await group("Series");
	expect(series.getByRole("button", { name: "2 series added" })).toBeVisible();
	const added = await opened("2 series added");
	expect(rowNames(added)).toEqual([
		"Bus.v_mag_pu_set East",
		"Bus.v_mag_pu_set Nord",
	]);
	expect(cells(added, "Bus.v_mag_pu_set East")).toEqual(["—", "3 values"]);
	expect(rowNames(await opened("3 series removed"))).toEqual([
		"Bus.v_mag_pu_set North",
		"Generator.marginal_cost g1",
		"Generator.p_max_pu g2",
	]);
	expect(series.queryByRole("button", { name: /changed length/ })).toBeNull();
});

test("an edit in another tab refreshes the comparison", async () => {
	// Arrange
	seed({
		entries: [
			{ op: "create", type: "buses", name: "East", body: { x: 14, y: 52 } },
		],
	});
	await renderWithRouter({ initialLocation: COMPARE_DRAFT });
	expect(await table().findByText("1 change")).toBeVisible();

	// Act
	seed({
		entries: [
			{ op: "create", type: "buses", name: "East", body: { x: 14, y: 52 } },
			{ op: "create", type: "buses", name: "Far", body: { x: 0, y: 9 } },
		],
		stamp: "another tab",
	});
	const other = new BroadcastChannel("conductor.drafts");
	other.postMessage(draftKey("gb", "zonal"));
	other.close();

	// Assert
	await waitFor(() => expect(table().getByText("2 changes")).toBeVisible());
	expect(compared).toBe(0);
});

test("a base read that fails shows the problem and Try again", async () => {
	// Arrange
	let fail = true;
	server.use(
		getGetNetworkSeriesIndexMockHandler(() => {
			if (fail)
				throw HttpResponse.json(
					{ type: "/problems/x", title: "Broken", status: 500, detail: "No." },
					{
						status: 500,
						headers: { "content-type": "application/problem+json" },
					},
				);
			return { version_id: "v7", series: held };
		}),
	);
	seed({
		entries: [
			{
				op: "delete",
				type: "generators",
				name: "g2",
				cascade: false,
				referrers: [],
			},
		],
	});
	await renderWithRouter({ initialLocation: COMPARE_DRAFT });
	expect(
		await table().findByText("The comparison could not be read."),
	).toBeVisible();
	expect(
		screen.getByRole("region", { name: "Compare versions" }),
	).toHaveAttribute("aria-busy", "false");

	// Act
	fail = false;
	await userEvent.click(table().getByRole("button", { name: "Try again" }));

	// Assert
	expect(await table().findByText("2 changes")).toBeVisible();
});

test("a rename rewrites a Shape that names the renamed bus, not one naming a line of the same name", async () => {
	// Arrange
	rows.shapes = [
		{ component_type: "Shape", name: "s-bus", component: "Bus", idx: "North" },
		{
			component_type: "Shape",
			name: "s-line",
			component: "Line",
			idx: "North",
		},
	];
	seed({ entries: [RENAME_NORTH] });

	// Act
	await renderWithRouter({ initialLocation: COMPARE_DRAFT });

	// Assert
	const shapes = await group("Shapes");
	const idx = await opened(/1 change to idx/, shapes);
	expect(rowNames(idx)).toEqual(["s-bus"]);
	expect(cells(idx, "s-bus").slice(0, 2)).toEqual(["North", "Nord"]);
});

test("a series written where the base holds a static value removes the value, and a series removed leaves the attribute unset", async () => {
	// Arrange
	rows.generators = [
		{
			component_type: "Generator",
			name: "g1",
			bus: "North",
			p_nom: 50,
			marginal_cost: 7,
		},
		{ component_type: "Generator", name: "g2", bus: "West", p_nom: 10 },
	];
	seed({
		series: { generators: { marginal_cost: { g1: { "0": "8" } } } },
		seriesRemoved: { generators: { p_max_pu: { g2: true } } },
	});

	// Act
	await renderWithRouter({ initialLocation: COMPARE_DRAFT });

	// Assert
	expect(await table().findByText("3 changes")).toBeVisible();
	const generators = await group("Generators");
	const cost = await opened(/1 change to marginal_cost/, generators);
	expect(cells(cost, "g1").slice(0, 2)).toEqual(["7", "default"]);
	expect(generators.queryByRole("button", { name: /p_max_pu/ })).toBeNull();
	expect(rowNames(await opened("1 series added"))).toEqual([
		"Generator.marginal_cost g1",
	]);
	expect(rowNames(await opened("1 series removed"))).toEqual([
		"Generator.p_max_pu g2",
	]);
});

test("a draft of creates only is compared without the series index", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesIndexMockHandler(() => {
			throw HttpResponse.json(
				{ type: "/problems/x", title: "Broken", status: 500, detail: "No." },
				{
					status: 500,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);
	seed({
		entries: [
			{ op: "create", type: "buses", name: "East", body: { x: 14, y: 52 } },
		],
	});

	// Act
	await renderWithRouter({ initialLocation: COMPARE_DRAFT });

	// Assert
	expect(await table().findByText("1 change")).toBeVisible();
});

test("a read that failed for a rename no longer blocks the comparison once the rename is undone", async () => {
	// Arrange
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ params }) => {
			if (params.type === "shapes")
				throw HttpResponse.json(
					{ type: "/problems/x", title: "Broken", status: 500, detail: "No." },
					{
						status: 500,
						headers: { "content-type": "application/problem+json" },
					},
				);
			return description(String(params.type));
		}),
	);
	seed({ entries: [RENAME_NORTH] });
	await renderWithRouter({ initialLocation: COMPARE_DRAFT });
	expect(
		await table().findByText("The comparison could not be read."),
	).toBeVisible();

	// Act
	seed({
		entries: [
			{ op: "create", type: "buses", name: "East", body: { x: 14, y: 52 } },
		],
		stamp: "another tab",
	});
	const other = new BroadcastChannel("conductor.drafts");
	other.postMessage(draftKey("gb", "zonal"));
	other.close();

	// Assert
	expect(await table().findByText("1 change")).toBeVisible();
	expect(table().queryByText("The comparison could not be read.")).toBeNull();
	expect(
		rowNames(await opened(/1 component added/, await group("Buses"))),
	).toEqual(["East"]);
});

test("a renamed component is added with its saved fields and the edits the draft gives it", () => {
	// Arrange
	const record = {
		baseVersion: "v7",
		entries: [
			{
				op: "update" as const,
				type: "lines",
				name: "s-w",
				patch: { name: "south-west", s_nom: 200 },
				before: { name: "s-w", s_nom: 100 },
			},
		],
		series: {},
	};

	// Act
	const compared = draftComparison(record, {
		version: version(7),
		network: current,
		series: {},
		rows: new Map([["lines", rows.lines ?? []]]),
		renamed: new Map([["lines", { componentType: "Line", incoming: [] }]]),
	});

	// Assert
	expect(compared.components.lines?.added).toEqual([
		{ name: "south-west", body: { bus0: "South", bus1: "West", s_nom: 200 } },
	]);
	expect(compared.components.lines?.removed).toEqual([
		{ name: "s-w", body: { bus0: "South", bus1: "West", s_nom: 100 } },
	]);
});

function requested() {
	const urls: URL[] = [];
	const listener = ({ request }: { request: Request }) => {
		urls.push(new URL(request.url));
	};
	server.events.on("request:start", listener);
	onTestFinished(() => server.events.removeListener("request:start", listener));
	return urls;
}

function tellThisTab(record: Record<string, unknown>) {
	seed({ ...record, stamp: `another tab ${Math.random()}` });
	const other = new BroadcastChannel("conductor.drafts");
	other.postMessage(draftKey("gb", "zonal"));
	other.close();
}

const ADD_EAST = {
	op: "create",
	type: "buses",
	name: "East",
	body: { x: 14, y: 52 },
};

const DELETE_G2 = {
	op: "delete",
	type: "generators",
	name: "g2",
	cascade: false,
	referrers: [],
};

const UPDATE_G1 = {
	op: "update",
	type: "generators",
	name: "g1",
	patch: { p_nom: 60 },
	before: { p_nom: 50 },
};

test("an edit that needs new reads keeps the table in place until they land, then updates it", async () => {
	// Arrange
	let release: () => void = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetNetworkSeriesIndexMockHandler(async () => {
			await gate;
			return { version_id: "v7", series: held };
		}),
	);
	seed({ entries: [ADD_EAST] });
	const urls = requested();
	await renderWithRouter({ initialLocation: COMPARE_DRAFT });
	expect(await table().findByText("1 change")).toBeVisible();
	const heading = await table().findByRole("heading", {
		level: 3,
		name: "Buses",
	});

	// Act
	tellThisTab({ entries: [ADD_EAST, DELETE_G2] });
	await waitFor(() =>
		expect(urls.some(({ pathname }) => pathname.endsWith("series:index"))).toBe(
			true,
		),
	);

	// Assert
	expect(heading).toBeInTheDocument();
	expect(table().getByText("1 change")).toBeVisible();
	release();
	expect(await table().findByText("3 changes")).toBeVisible();
	expect(heading).toBeInTheDocument();
});

test("a draft another tab moves onto another base is never read at that base", async () => {
	// Arrange
	const urls = requested();
	seed({ entries: [ADD_EAST, DELETE_G2] });
	await renderWithRouter({ initialLocation: COMPARE_DRAFT });
	expect(await table().findByText("3 changes")).toBeVisible();
	act(() => useSaveVersion.getState().setSaving(draftKey("gb", "zonal")));
	onTestFinished(() => useSaveVersion.getState().setSaving(null));

	// Act
	tellThisTab({ baseVersion: "v8", entries: [ADD_EAST, DELETE_G2] });

	// Assert
	await waitFor(() =>
		expect(urls.map(({ pathname }) => pathname)).toContain(
			`${API}/versions/v8`,
		),
	);
	await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(
		urls.filter((url) => url.searchParams.get("version") === "v8"),
	).toEqual([]);
	expect(table().queryByText("3 changes")).toBeNull();
});

test("a series drafted for a created component needs no read of the base's series or rows", async () => {
	// Arrange
	const urls = requested();
	seed({
		entries: [
			{
				op: "create",
				type: "generators",
				name: "g9",
				body: { bus: "West", p_nom: 5 },
			},
		],
		series: { generators: { p_max_pu: { g9: { "0": "0.5" } } } },
	});

	// Act
	await renderWithRouter({ initialLocation: COMPARE_DRAFT });

	// Assert
	expect(await table().findByText("2 changes")).toBeVisible();
	expect(
		urls.filter(
			({ pathname }) =>
				pathname.endsWith("series:index") || pathname.includes("/components/"),
		),
	).toEqual([]);
});

test("as a guard, a name the draft both removes and adds is merged into one changed component", () => {
	// Arrange
	const record = {
		baseVersion: "v7",
		entries: [
			{
				op: "delete" as const,
				type: "buses",
				name: "West",
				cascade: false,
				referrers: [],
			},
			{
				op: "update" as const,
				type: "buses",
				name: "South",
				patch: { name: "West" },
				before: { name: "South" },
			},
		],
		series: {},
	};

	// Act
	const compared = draftComparison(record, {
		version: version(7),
		network: current,
		series: {},
		rows: new Map([["buses", rows.buses ?? []]]),
		renamed: new Map([["buses", { componentType: "Bus", incoming: [] }]]),
	});

	// Assert
	expect(compared.components.buses).toEqual({
		added: [],
		removed: [{ name: "South", body: { x: 3, y: 4 } }],
		changed: [
			{
				name: "West",
				fields: [
					{ field: "x", from: 0, to: 3 },
					{ field: "y", from: 0, to: 4 },
				],
			},
		],
	});
});

async function draftButton() {
	return screen.findByRole("button", { name: /^Draft, / });
}

test("while a Save is in flight and Current moves on, the draft stays picked but is not compared", async () => {
	// Arrange
	seed({ entries: [ADD_EAST] });
	const { router, queryClient } = await renderWithRouter({
		initialLocation: COMPARE_DRAFT,
	});
	expect(await table().findByText("1 change")).toBeVisible();
	act(() => useSaveVersion.getState().setSaving(draftKey("gb", "zonal")));
	onTestFinished(() => useSaveVersion.getState().setSaving(null));

	// Act
	current = { ...current, version_id: "v8" };
	await act(() => queryClient.invalidateQueries());

	// Assert
	await waitFor(() => expect(table().queryByText("1 change")).toBeNull());
	expect(table().queryByRole("heading", { level: 3 })).toBeNull();
	expect(router.state.location.search).toEqual({ from: "v7", to: "~draft" });
});

test("a draft picked again waits for its own comparison, not the one shown before it was unpicked", async () => {
	// Arrange
	let release: () => void = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetNetworkSeriesIndexMockHandler(async () => {
			await gate;
			return { version_id: "v7", series: held };
		}),
	);
	seed({ entries: [ADD_EAST] });
	const { router } = await renderWithRouter({
		initialLocation: COMPARE_DRAFT,
	});
	expect(await table().findByText("1 change")).toBeVisible();
	await userEvent.click(await draftButton());
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ from: "v7", to: "" }),
	);
	tellThisTab({ entries: [DELETE_G2, UPDATE_G1] });
	await waitFor(async () =>
		expect(await draftButton()).toHaveAccessibleName(/2 unsaved changes/),
	);
	const urls = requested();

	// Act
	await userEvent.click(await draftButton());

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ from: "v7", to: "~draft" }),
	);
	await waitFor(() =>
		expect(urls.some(({ pathname }) => pathname.endsWith("series:index"))).toBe(
			true,
		),
	);
	expect(table().queryByText("1 change")).toBeNull();
	expect(
		table().queryByRole("heading", { level: 3, name: "Buses" }),
	).toBeNull();
	release();
	expect(await table().findByText("3 changes")).toBeVisible();
});

test("a draft picked again holds its first table until a type it newly brings is described", async () => {
	// Arrange
	let release: () => void = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetFrameworkComponentTypeMockHandler(async ({ params }) => {
			if (params.type === "generators") await gate;
			return description(String(params.type));
		}),
	);
	seed({ entries: [ADD_EAST] });
	const { router } = await renderWithRouter({
		initialLocation: COMPARE_DRAFT,
	});
	expect(
		await table().findByRole("heading", { level: 3, name: "Buses" }),
	).toBeVisible();
	await userEvent.click(await draftButton());
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ from: "v7", to: "" }),
	);
	tellThisTab({ entries: [ADD_EAST, UPDATE_G1] });
	await waitFor(async () =>
		expect(await draftButton()).toHaveAccessibleName(/2 unsaved changes/),
	);
	const urls = requested();

	// Act
	await userEvent.click(await draftButton());

	// Assert
	await waitFor(() =>
		expect(
			urls.some(({ pathname }) =>
				pathname.endsWith("/component-types/generators"),
			),
		).toBe(true),
	);
	expect(table().queryAllByRole("heading", { level: 3 })).toEqual([]);
	release();
	expect(
		await table().findByRole("heading", { level: 3, name: "Generators" }),
	).toBeVisible();
});

test("a Base curve's points are read out though the value is not a link", async () => {
	// Arrange
	seed({
		entries: [
			{
				op: "update",
				type: "generators",
				name: "g1",
				patch: { efficiency: { "0": 0.35, "1": 0.4 } },
				before: { efficiency: { "0": 0.3, "1": 0.4 } },
			},
		],
	});
	await renderWithRouter({ initialLocation: COMPARE_DRAFT });

	// Act
	const rows = await opened(/1 change to efficiency/);

	// Assert
	const [base] = rows.getAllByRole("cell");
	expect(base).toHaveTextContent("curve · 2 points (0: 0.3; 1: 0.4)");
	expect(
		within(base as HTMLElement).getByText(/^\(0: 0\.3; 1: 0\.4\)$/),
	).toBeVisible();
	expect(within(base as HTMLElement).queryByRole("link")).toBeNull();
});
