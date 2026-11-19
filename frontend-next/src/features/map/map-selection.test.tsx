import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
	NetworkMap,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMapMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkVersionMockHandler,
	getGetNetworkVersionResponseMock,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkComponentTypeResponseMock } from "@tz-ps-conductor/sdk/generated/registry/registry.faker";
import { getGetFrameworkComponentTypeMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { fireMapEvent, mapDouble } from "@/test/maplibre";
import { networkMap } from "@/test/network-map";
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

const SMALL = networkMap({
	buses: [
		{ name: "North", x: 10, y: 54, v_nom: 380 },
		{ name: "Capital", x: 11, y: 51 },
		{ name: "South", x: 11.5, y: 48 },
		{ name: "Twin A", x: 12, y: 50 },
		{ name: "Twin B", x: 12, y: 50 },
	],
	lines: [{ name: "n-c", bus0: "North", bus1: "Capital", s_nom: 500 }],
	transformers: [{ name: "t", bus0: "Capital", bus1: "South", s_nom: 300 }],
	links: [{ name: "hvdc", bus0: "North", bus1: "South", p_nom: 200 }],
	generators: [
		{ name: "wind", bus: "North", carrier: "wind", p_nom: 100 },
		{ name: "big wind", bus: "North", carrier: "wind", p_nom: 900 },
	],
	loads: [{ name: "demand", bus: "Capital", p_set: 50 }],
});

function field(
	name: string,
	overrides: Partial<FieldDescription> = {},
): FieldDescription {
	const [template] = getGetFrameworkComponentTypeResponseMock().fields;
	return {
		...(template as FieldDescription),
		name,
		display_name: name,
		unit: null,
		default: null,
		required: false,
		is_output: false,
		value_type: "float",
		series_support: "none",
		curve: null,
		references: null,
		default_rank: 1,
		group: "basics",
		paired_input: null,
		...overrides,
	};
}

const FIELDS: Record<string, FieldDescription[]> = {
	buses: [
		field("v_nom", {
			display_name: "Nominal voltage",
			unit: "kV",
			group: "electrical",
			default: 1,
		}),
		field("carrier", {
			display_name: "Carrier",
			value_type: "string",
			default: "AC",
		}),
		field("x", { display_name: "Longitude", default: 0 }),
		field("control", {
			display_name: "Control",
			value_type: "string",
			default: "PQ",
			default_rank: null,
			group: "operation",
		}),
		field("v_mag_pu_set", {
			display_name: "Voltage setpoint",
			default_rank: null,
			group: "operation",
			default: 1,
		}),
		field("marginal_price", {
			display_name: "Marginal price",
			is_output: true,
			group: "results",
		}),
	],
	lines: [
		field("s_nom", { display_name: "Nominal power", unit: "MVA" }),
		field("s_nom_extendable", {
			display_name: "Extendable",
			value_type: "bool",
			default: false,
			group: "capacity",
		}),
	],
	generators: [field("p_nom", { display_name: "Nominal power", unit: "MW" })],
};

const ROWS: Record<string, ComponentBody[]> = {
	buses: [
		{ component_type: "Bus", name: "Capital" },
		{ component_type: "Bus", name: "North", v_nom: 380, x: 10 },
		{ component_type: "Bus", name: "South" },
	],
	lines: [
		{
			component_type: "Line",
			name: "n-c",
			s_nom: 1490.4,
			s_nom_extendable: true,
		},
	],
	links: [{ component_type: "Link", name: "hvdc", p_nom: 200 }],
	transformers: [{ component_type: "Transformer", name: "t", s_nom: 300 }],
	generators: [
		{ component_type: "Generator", name: "big wind", p_nom: 900 },
		{ component_type: "Generator", name: "wind", p_nom: 100 },
	],
};

let listed: URL[] = [];

function serveMap(map: NetworkMap) {
	server.use(getGetNetworkMapMockHandler(map));
}

beforeEach(() => {
	listed = [];
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				name: String(params.name),
				version_id: "v2",
				framework: "pypsa",
			}),
		),
		getGetNetworkVersionMockHandler(({ params }) =>
			getGetNetworkVersionResponseMock({
				version_id: String(params.versionId),
				version_number: 1,
			}),
		),
		getGetFrameworkComponentTypeMockHandler(({ params }) => ({
			component_type: String(params.type),
			url_token: String(params.type),
			fields: FIELDS[String(params.type)] ?? [],
			display: { glyph: "node", rank: 0, visibility: "always" },
			port_families: [],
			referenced_by: [],
		})),
		getListComponentsMockHandler(({ request, params }) => {
			const url = new URL(request.url);
			listed.push(url);
			const items = ROWS[String(params.type)] ?? [];
			return {
				version_id: url.searchParams.get("version") ?? "v2",
				items,
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
	);
});

type DrawnFeature = {
	geometry: { coordinates: unknown };
	properties: Record<string, unknown>;
};

function features(id: string) {
	const source = mapDouble.sources.get(id) as unknown as {
		data: { features: DrawnFeature[] };
	};
	return source.data.features;
}

const named = (id: string, name: string) =>
	features(id).find((f) => f.properties.name === name);

function click(layer: string, feature: DrawnFeature | undefined) {
	mapDouble.ref.queryRenderedFeatures.mockImplementation((_, options) =>
		feature && (options as { layers: string[] }).layers.includes(layer)
			? [{ ...feature, layer: { id: layer } }]
			: [],
	);
	act(() => {
		fireMapEvent("onClick", { point: { x: 200, y: 200 }, features: [] });
	});
}

async function openMap(path = `${NETWORK}/map`, map = SMALL) {
	serveMap(map);
	const rendered = await renderWithRouter({ initialLocation: path });
	await screen.findByTestId("map");
	return rendered;
}

const inspector = (name: string) =>
	screen.findByRole("complementary", { name });

test("clicking a bus opens its inspector: the type, its attributes grouped, each with its PyPSA name", async () => {
	// Arrange
	const { router } = await openMap();

	// Act
	click("buses", named("buses", "North"));

	// Assert
	const panel = within(await inspector("North"));
	const voltage = await panel.findByRole("textbox", {
		name: /Nominal voltage/,
	});
	expect(voltage).toHaveValue("380");
	expect(panel.getByText("Bus")).toBeVisible();
	expect(panel.getByRole("button", { name: "Basics" })).toHaveAttribute(
		"aria-expanded",
		"true",
	);
	expect(panel.getByText("v_nom")).toBeVisible();
	expect(panel.getByText("kV")).toBeVisible();
	expect(panel.getByRole("textbox", { name: /Carrier/ })).toHaveAttribute(
		"placeholder",
		"AC",
	);
	expect(panel.queryByText("Marginal price")).toBeNull();
	expect(router.state.location.search).toEqual({ selected: "buses/North" });
	expect(listed.map((url) => url.searchParams.get("version"))).toEqual(["v2"]);
});

test.each([
	["a line", "branch-lines", "branches", "n-c", "lines"],
	["a transformer", "branch-hits", "branches", "t", "transformers"],
	["a link", "link-hits", "links", "hvdc", "links"],
])("clicking %s opens its inspector", async (_, layer, source, name, token) => {
	// Arrange
	const { router } = await openMap();

	// Act
	click(layer, named(source, name));

	// Assert
	expect(await inspector(name)).toBeVisible();
	expect(router.state.location.search).toEqual({
		selected: `${token}/${name}`,
	});
	expect(listed.map((url) => url.pathname.split("/").at(-1))).toEqual([token]);
});

test("clicking a marker opens the inspector of its largest component", async () => {
	// Arrange
	const { router } = await openMap();
	const marker = features("markers").find(
		(f) => f.properties.bus === "North" && f.properties.type === "generator",
	);

	// Act
	click("marker-counts", marker);

	// Assert
	expect(await inspector("big wind")).toBeVisible();
	expect(router.state.location.search).toEqual({
		selected: "generators/big wind",
	});
});

test("every field is read-only and there is no Delete", async () => {
	// Arrange
	await openMap();

	// Act
	click("branch-lines", named("branches", "n-c"));

	// Assert
	const panel = within(await inspector("n-c"));
	const power = await panel.findByRole("textbox", { name: /Nominal power/ });
	expect(power).toHaveValue("1,490.4");
	expect(power).toHaveAttribute("readonly");
	const extendable = panel.getByRole("switch", { name: /Extendable/ });
	expect(extendable).toBeChecked();
	expect(extendable).toHaveAttribute("aria-readonly", "true");
	expect(panel.queryByRole("button", { name: /Delete/ })).toBeNull();
});

test("fields shown only on request wait behind Show all, and a group folds", async () => {
	// Arrange
	await openMap();
	click("buses", named("buses", "North"));
	const panel = within(await inspector("North"));
	await panel.findByRole("textbox", { name: /Nominal voltage/ });
	expect(panel.queryByRole("textbox", { name: /Control/ })).toBeNull();

	// Act
	await userEvent.click(
		panel.getByRole("button", { name: "Show all 2 fields" }),
	);
	await userEvent.click(panel.getByRole("button", { name: "Electrical" }));

	// Assert
	expect(panel.getByRole("button", { name: "Operation" })).toBeVisible();
	expect(panel.getByRole("textbox", { name: /Control/ })).toHaveAttribute(
		"placeholder",
		"PQ",
	);
	expect(panel.getByRole("button", { name: "Electrical" })).toHaveAttribute(
		"aria-expanded",
		"false",
	);
	expect(panel.queryByRole("textbox", { name: /Nominal voltage/ })).toBeNull();
});

test("clicking the selection again closes the inspector and clears the selection", async () => {
	// Arrange
	const { router } = await openMap();
	click("buses", named("buses", "North"));
	await inspector("North");

	// Act
	click("buses", named("buses", "North"));

	// Assert
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
	expect(router.state.location.search).toEqual({});
});

test("Close and Esc close the inspector and clear the selection", async () => {
	// Arrange
	const { router } = await openMap();
	click("buses", named("buses", "North"));
	const panel = within(await inspector("North"));

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Close" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
	expect(router.state.location.search).toEqual({});

	// Act
	click("branch-lines", named("branches", "n-c"));
	await userEvent.click(
		await within(await inspector("n-c")).findByText("Basics"),
	);
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
	expect(router.state.location.search).toEqual({});
});

test("clicking the empty map clears the selection", async () => {
	// Arrange
	const { router } = await openMap();
	click("buses", named("buses", "North"));
	await inspector("North");

	// Act
	click("none", undefined);

	// Assert
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
	expect(router.state.location.search).toEqual({});
});

test("Back restores the previous selection, and the inspector follows it", async () => {
	// Arrange
	const { router } = await openMap();
	click("buses", named("buses", "North"));
	await inspector("North");
	click("branch-lines", named("branches", "n-c"));
	await inspector("n-c");

	// Act
	act(() => router.history.back());

	// Assert
	expect(await inspector("North")).toBeVisible();
	expect(router.state.location.search).toEqual({ selected: "buses/North" });
});

test("a link to a selection draws it selected, and leaving the map closes the inspector for good", async () => {
	// Arrange
	const { router } = await openMap(`${NETWORK}/map?selected=lines/n-c`);

	// Assert
	expect(named("branches", "n-c")?.properties.selected).toBe(true);
	expect(named("branches", "t")?.properties.selected).toBe(false);

	// Act
	click("buses", named("buses", "North"));
	await inspector("North");
	await act(() =>
		router.navigate({
			to: "/projects/$project/networks/$name",
			params: { project: "gb", name: "zonal" },
		}),
	);

	act(() => router.history.back());
	await screen.findByTestId("map");

	// Assert
	expect(screen.queryByRole("complementary", { name: "North" })).toBeNull();
	expect(
		screen.getByRole("button", { name: "Zoom in" }).parentElement,
	).toHaveClass("end-3");
});

test("the selected bus and marker are drawn selected", async () => {
	// Act
	await openMap(`${NETWORK}/map?selected=generators/wind`);

	// Assert
	const selected = features("markers").filter((f) => f.properties.selected);
	expect(selected.map((f) => f.properties.bus)).toEqual(["North"]);
	expect(named("buses", "North")?.properties.selected).toBe(false);
});

test("a selected bus is drawn selected", async () => {
	// Act
	await openMap(`${NETWORK}/map?selected=buses/North`);

	// Assert
	expect(named("buses", "North")?.properties.selected).toBe(true);
	expect(named("buses", "South")?.properties.selected).toBe(false);
});

test("an earlier version's inspector reads that version's components", async () => {
	// Arrange
	await openMap(`${NETWORK}/versions/v1/map`, { ...SMALL, version_id: "v1" });

	// Act
	click("buses", named("buses", "North"));

	// Assert
	await inspector("North");
	expect(listed.map((url) => url.searchParams.get("version"))).toEqual(["v1"]);
});

test("a component the version no longer holds says so", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler({
			version_id: "v2",
			items: [],
			total: 0,
			limit: null,
			offset: 0,
		}),
	);
	await openMap();

	// Act
	click("buses", named("buses", "Capital"));

	// Assert
	const panel = within(await inspector("Capital"));
	expect(await panel.findByText("Component not found")).toBeVisible();
});

test("a failed read shows Try again in the panel and leaves the map usable", async () => {
	// Arrange
	let fail = true;
	server.use(
		http.get("*/projects/:project/networks/:name/components/:type", () =>
			fail
				? HttpResponse.json(
						{ type: "/problems/internal", title: "Failed", status: 500 },
						{ status: 500 },
					)
				: HttpResponse.json({
						version_id: "v2",
						items: ROWS.buses,
						total: 3,
						limit: null,
						offset: 0,
					}),
		),
	);
	await openMap();

	// Act
	click("buses", named("buses", "North"));
	const panel = within(await inspector("North"));
	fail = false;
	await userEvent.click(
		await panel.findByRole("button", { name: "Try again" }),
	);

	// Assert
	expect(
		await panel.findByRole("textbox", { name: /Nominal voltage/ }),
	).toHaveValue("380");
	expect(screen.getByTestId("map")).toBeVisible();
});

test("buses, lines, links, transformers and markers take the pointer; a merged line does not", async () => {
	// Arrange
	await openMap();
	const hover = (layer: string, feature: DrawnFeature | undefined) =>
		act(() => {
			fireMapEvent("onMouseMove", {
				point: { x: 100, y: 100 },
				features: feature ? [{ ...feature, layer: { id: layer } }] : [],
				originalEvent: { buttons: 0 },
			});
		});

	// Act / Assert
	for (const [layer, source, name] of [
		["buses", "buses", "North"],
		["branch-hits", "branches", "n-c"],
		["link-lines", "links", "hvdc"],
		["transformer-symbols", "branches", "t"],
	] as const) {
		hover(layer, named(source, name));
		expect(mapDouble.props?.cursor).toBe("pointer");
	}
	hover("markers", features("markers")[0]);
	expect(mapDouble.props?.cursor).toBe("pointer");
	hover("merged-hits", {
		geometry: { coordinates: [] },
		properties: { drawing: -1 },
	});
	expect(mapDouble.props?.cursor).toBeUndefined();
});

test("the inspector opens inside Full view, where Esc closes only the inspector", async () => {
	// Arrange
	await openMap();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	const full = screen.getByRole("dialog", { name: "Map, full view" });

	// Act
	click("buses", named("buses", "North"));
	const panel = await inspector("North");
	expect(full).toContainElement(panel);
	await userEvent.click(await within(panel).findByText("Basics"));
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBeVisible();
});

const DENSE_BUSES = Array.from({ length: 100 }, (_, i) => ({
	name: `b${String(i).padStart(3, "0")}`,
	x: 6 + (i % 10) * 0.01,
	y: 47.5 + Math.floor(i / 10) * 0.01,
}));

test("a selected line's buses never join a bubble", async () => {
	// Arrange
	mapDouble.camera.zoom = 2;
	const dense = networkMap({
		buses: DENSE_BUSES,
		lines: [{ name: "l", bus0: "b000", bus1: "b055" }],
	});

	// Act
	await openMap(`${NETWORK}/map?selected=lines/l`, dense);

	// Assert
	expect(features("bubbles").length).toBeGreaterThan(0);
	expect(features("buses").map((f) => f.properties.name)).toEqual([
		"b000",
		"b055",
	]);
	expect(named("branches", "l")?.properties.selected).toBe(true);
});
