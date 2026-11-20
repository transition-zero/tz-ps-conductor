import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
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
import { beforeEach, expect, test } from "vitest";
import { watchScroll } from "@/components/data-grid/testing";
import { PICKED_ROW } from "@/features/map/constants";
import { useMapLayout } from "@/features/map/use-map-layout";
import { fireMapEvent, mapDouble } from "@/test/maplibre";
import { networkMap } from "@/test/network-map";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const NETWORK = "/projects/gb/networks/zonal";

const MAP = networkMap({
	buses: [
		{ name: "North", x: 10, y: 54 },
		{ name: "Capital", x: 11, y: 51 },
		{ name: "South", x: 11.5, y: 48 },
	],
	lines: [{ name: "n-c", bus0: "North", bus1: "Capital", s_nom: 500 }],
	generators: [{ name: "wind", bus: "North", carrier: "wind", p_nom: 100 }],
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
		field("v_nom", { unit: "kV", group: "electrical", default: 1 }),
		field("x", { default: 0 }),
		field("marginal_price", { is_output: true, group: "results" }),
	],
	lines: [
		field("bus0", { value_type: "string" }),
		field("bus1", { value_type: "string" }),
		field("s_nom", { unit: "MVA", group: "capacity" }),
	],
	generators: [field("p_nom", { unit: "MW", group: "capacity" })],
};

const FILLER = Array.from({ length: 25 }, (_, i) => ({
	component_type: "Line",
	name: `l${String(i).padStart(2, "0")}`,
	bus0: "South",
	bus1: "Capital",
}));

const ROWS: Record<string, ComponentBody[]> = {
	buses: [
		{ component_type: "Bus", name: "Capital" },
		{
			component_type: "Bus",
			name: "North",
			v_nom: 380,
			x: 9.52257596986,
			marginal_price: 7,
		},
		{ component_type: "Bus", name: "South" },
	],
	lines: [
		...FILLER,
		{
			component_type: "Line",
			name: "n-c",
			bus0: "North",
			bus1: "Capital",
			s_nom: 1490.4,
		},
	],
	generators: [{ component_type: "Generator", name: "wind", p_nom: 100 }],
};

let listed: URL[] = [];

beforeEach(() => {
	listed = [];
	server.use(
		getGetNetworkMapMockHandler(({ request }) => ({
			...MAP,
			version_id: new URL(request.url).searchParams.get("version") ?? "v2",
		})),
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

function named(id: string, name: string) {
	const source = mapDouble.sources.get(id) as unknown as {
		data: { features: DrawnFeature[] };
	};
	return source.data.features.find((f) => f.properties.name === name);
}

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

function rightClick(layer: string, feature: DrawnFeature | undefined) {
	mapDouble.ref.queryRenderedFeatures.mockImplementation((_, options) =>
		feature && (options as { layers: string[] }).layers.includes(layer)
			? [{ ...feature, layer: { id: layer } }]
			: [],
	);
	fireEvent.contextMenu(screen.getByTestId("map"), {
		clientX: 200,
		clientY: 200,
	});
}

const fadeOf = (id: string, name: string) => named(id, name)?.properties.fade;

async function openMap(path = `${NETWORK}/map`) {
	const rendered = await renderWithRouter({ initialLocation: path });
	await screen.findByTestId("map");
	return rendered;
}

async function openSplit(path?: string) {
	const rendered = await openMap(path);
	await userEvent.click(screen.getByRole("button", { name: "Split" }));
	return rendered;
}

const types = () => screen.getByRole("group", { name: "Component types" });
const tab = (name: RegExp) => within(types()).getByRole("button", { name });
const row = async (grid: string, name: string) => {
	const cell = await within(
		await screen.findByRole("grid", { name: grid }),
	).findByRole("gridcell", { name });
	return cell.closest('[role="row"]') as HTMLElement;
};

test("the closed table is a strip of type tabs, each with its count", async () => {
	// Act
	await openMap();

	// Assert
	const tabs = within(types()).getAllByRole("button");
	expect(tabs.map((each) => each.textContent)).toEqual([
		"Buses3",
		"Lines1",
		"Links0",
		"Transformers0",
		"Generators1",
		"Loads1",
		"Storage units0",
		"Stores0",
	]);
	expect(tabs.every((each) => each.ariaPressed === "false")).toBe(true);
	expect(screen.queryByRole("grid")).not.toBeInTheDocument();
});

test("Split docks the table under the map, reading the drawn version's rows", async () => {
	// Act
	await openSplit();

	// Assert
	expect(screen.getByRole("button", { name: "Split" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(tab(/^Buses/)).toHaveAttribute("aria-pressed", "true");
	const grid = await screen.findByRole("grid", { name: "Buses" });
	expect(await within(grid).findByText("North")).toBeInTheDocument();
	expect(within(grid).getByText("380")).toBeInTheDocument();
	expect(within(grid).getByText("9.523")).toBeInTheDocument();
	expect(within(grid).getByText("v_nom kV")).toBeInTheDocument();
	expect(within(grid).queryByText("marginal_price")).not.toBeInTheDocument();
	expect(
		listed.map((url) => [url.pathname.split("/").at(-1), url.search]),
	).toContainEqual(["buses", "?version=v2"]);
});

test("a tab in Map view opens Split on that type", async () => {
	// Arrange
	await openMap();

	// Act
	await userEvent.click(tab(/^Lines/));

	// Assert
	expect(screen.getByRole("button", { name: "Split" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(await row("Lines", "n-c")).toBeInTheDocument();
});

test("Close table returns to Map", async () => {
	// Arrange
	await openSplit();
	await screen.findByRole("grid", { name: "Buses" });

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Close table" }));

	// Assert
	expect(screen.queryByRole("grid")).not.toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Map" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
});

test("a map click in Split switches the tab, highlights and scrolls to the row, and opens no inspector", async () => {
	// Arrange
	const { router } = await openSplit();
	await row("Buses", "North");
	const scrolled = watchScroll();

	// Act
	click("branch-lines", named("branches", "n-c"));

	// Assert
	expect(tab(/^Lines/)).toHaveAttribute("aria-pressed", "true");
	expect(await row("Lines", "n-c")).toHaveClass(PICKED_ROW);
	expect(await row("Lines", "l00")).not.toHaveClass(PICKED_ROW);
	await waitFor(() => expect(scrolled.at(-1)).toBeGreaterThan(0));
	expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
	expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
});

test("only the name cell flies the map, fitting a line's ends", async () => {
	// Arrange
	const { router } = await openSplit();
	await userEvent.click(tab(/^Lines/));
	const line = await row("Lines", "n-c");

	// Act
	await userEvent.click(within(line).getByText("1,490.4"));

	// Assert
	expect(mapDouble.ref.fitBounds).not.toHaveBeenCalled();
	expect(router.state.location.search).toEqual({});

	// Act
	await userEvent.click(within(line).getByRole("button", { name: "n-c" }));

	// Assert
	expect(mapDouble.ref.fitBounds).toHaveBeenCalledExactlyOnceWith(
		[
			[10, 51],
			[11, 54],
		],
		expect.objectContaining({ maxZoom: 8 }),
	);
	expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
	expect(line).toHaveClass(PICKED_ROW);
	expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
});

test("a generator's name flies the map to its bus", async () => {
	// Arrange
	await openSplit();
	await userEvent.click(tab(/^Generators/));

	// Act
	await userEvent.click(
		within(await row("Generators", "wind")).getByRole("button", {
			name: "wind",
		}),
	);

	// Assert
	expect(mapDouble.ref.fitBounds).toHaveBeenCalledExactlyOnceWith(
		[
			[10, 54],
			[10, 54],
		],
		expect.anything(),
	);
});

test("the row menu opens that row's inspector, and reads Close inspector only for that row", async () => {
	// Arrange
	const { router } = await openSplit();
	const menuOf = async (name: string) => {
		within(await row("Buses", name))
			.getByRole("button", { name: `${name} row actions` })
			.focus();
		await userEvent.keyboard("{Enter}");
		return screen.findByRole("menu");
	};

	// Act
	await userEvent.click(
		within(await menuOf("North")).getByRole("menuitem", {
			name: "Open in inspector",
		}),
	);

	// Assert
	expect(
		await screen.findByRole("complementary", { name: "North" }),
	).toBeInTheDocument();
	expect(router.state.location.search).toEqual({ selected: "buses/North" });
	expect(
		within(await menuOf("Capital")).getByRole("menuitem", {
			name: "Open in inspector",
		}),
	).toBeInTheDocument();
	await userEvent.keyboard("{Escape}");

	// Act
	await userEvent.click(
		within(await menuOf("North")).getByRole("menuitem", {
			name: "Close inspector",
		}),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("complementary")).not.toBeInTheDocument(),
	);
});

test("Open in Components links to the shown type's tab", async () => {
	// Arrange
	await openSplit();

	// Act
	await userEvent.click(tab(/^Lines/));

	// Assert
	expect(
		screen.getByRole("link", { name: "Open in Components" }),
	).toHaveAttribute("href", `${NETWORK}/components/lines`);
});

test("Map | Split carries across networks and versions", async () => {
	// Arrange
	const { router } = await openSplit();
	await screen.findByRole("grid", { name: "Buses" });

	// Act
	await act(() => router.navigate({ href: "/projects/gb/networks/other/map" }));

	// Assert
	expect(
		await screen.findByRole("grid", { name: "Buses" }),
	).toBeInTheDocument();

	// Act
	await act(() => router.navigate({ href: `${NETWORK}/versions/v1/map` }));

	// Assert
	expect(
		await screen.findByRole("grid", { name: "Buses" }),
	).toBeInTheDocument();
	expect(listed.map((url) => url.search)).toContain("?version=v1");
});

test("Split chosen in an earlier visit opens as Split", async () => {
	// Arrange
	localStorage.setItem(
		"conductor:map-layout",
		JSON.stringify({ state: { split: true, height: 400 }, version: 0 }),
	);
	await act(() => useMapLayout.persist.rehydrate());

	// Act
	await openMap();

	// Assert
	expect(
		await screen.findByRole("grid", { name: "Buses" }),
	).toBeInTheDocument();
});

test("choosing a tab dims buses with none of that type", async () => {
	// Arrange
	await openSplit();
	expect(fadeOf("buses", "South")).toBe(1);

	// Act
	await userEvent.click(tab(/^Generators/));

	// Assert
	expect(fadeOf("buses", "North")).toBe(1);
	expect(fadeOf("buses", "South")).toBeLessThan(1);
	expect(fadeOf("buses", "Capital")).toBeLessThan(1);
	expect(fadeOf("branches", "n-c")).toBe(1);

	// Act
	await userEvent.click(tab(/^Lines/));

	// Assert
	expect(fadeOf("buses", "Capital")).toBe(1);
	expect(fadeOf("buses", "South")).toBeLessThan(1);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Close table" }));

	// Assert
	expect(fadeOf("buses", "South")).toBe(1);
});

test("Show in table opens Split filtered to the bus, narrowing every tab and dimming the rest of the map", async () => {
	// Arrange
	await openMap();
	rightClick("buses", named("buses", "North"));

	// Act
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Show in table",
		}),
	);

	// Assert
	expect(
		within(types())
			.getAllByRole("button")
			.map((each) => each.textContent),
	).toEqual([
		"Buses1",
		"Lines1",
		"Links0",
		"Transformers0",
		"Generators1",
		"Loads0",
		"Storage units0",
		"Stores0",
	]);
	expect(screen.getAllByText("North bus")).toHaveLength(2);
	const grid = await screen.findByRole("grid", { name: "Buses" });
	expect(await within(grid).findByText("North")).toBeInTheDocument();
	expect(within(grid).queryByText("Capital")).not.toBeInTheDocument();
	expect(fadeOf("buses", "North")).toBe(1);
	expect(fadeOf("buses", "Capital")).toBeLessThan(1);
	expect(fadeOf("branches", "n-c")).toBeLessThan(1);

	// Act
	await userEvent.click(tab(/^Lines/));

	// Assert
	expect(await row("Lines", "n-c")).toBeInTheDocument();
	expect(
		within(screen.getByRole("grid", { name: "Lines" })).queryByText("l00"),
	).not.toBeInTheDocument();
});

test("Clear removes the filter from every tab and the map", async () => {
	// Arrange
	await openMap();
	rightClick("buses", named("buses", "North"));
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Show in table",
		}),
	);
	await screen.findByRole("grid", { name: "Buses" });

	// Act
	await userEvent.click(
		within(screen.getByRole("region", { name: "Component table" })).getByRole(
			"button",
			{ name: "Clear filter" },
		),
	);

	// Assert
	expect(screen.queryByText("North bus")).not.toBeInTheDocument();
	expect(tab(/^Buses/)).toHaveTextContent("Buses3");
	expect(fadeOf("buses", "Capital")).toBe(1);
	expect(
		await within(screen.getByRole("grid", { name: "Buses" })).findByText(
			"Capital",
		),
	).toBeInTheDocument();
});

test("a line's menu has no Show in table", async () => {
	// Arrange
	await openMap();

	// Act
	rightClick("branch-lines", named("branches", "n-c"));

	// Assert
	const menu = await screen.findByRole("menu");
	expect(
		within(menu).queryByRole("menuitem", { name: "Show in table" }),
	).not.toBeInTheDocument();
});
