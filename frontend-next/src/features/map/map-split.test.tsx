import { expression } from "@maplibre/maplibre-gl-style-spec";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMapMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesIndexMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkComponentTypeMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { watchScroll } from "@/components/data-grid/testing";
import { useInspector } from "@/features/inspector/use-inspector";
import { useMapLayout } from "@/features/map/use-map-layout";
import {
	click,
	type DrawnFeature,
	fireMapEvent,
	mapDouble,
	named,
	rightClick,
} from "@/test/maplibre";
import {
	field,
	NETWORK,
	networkMap,
	openMap,
	serveNetwork,
} from "@/test/network-map";
import { act, screen, userEvent, waitFor, within } from "@/test/render";
import { server } from "@/test/server";

const MAP = networkMap({
	buses: [
		{ name: "North", x: 10, y: 54 },
		{ name: "Capital", x: 11, y: 51 },
		{ name: "South", x: 11.5, y: 48 },
	],
	lines: [{ name: "n-c", bus0: "North", bus1: "Capital", s_nom: 500 }],
	generators: [{ name: "wind", bus: "North", carrier: "wind", p_nom: 100 }],
	loads: [{ name: "Capital", bus: "Capital", p_set: 50 }],
});

const TWINS = networkMap({
	buses: [
		{ name: "North", x: 10, y: 54 },
		{ name: "Twin A", x: 12, y: 50 },
		{ name: "Twin B", x: 12, y: 50 },
	],
	lines: [{ name: "twins", bus0: "Twin A", bus1: "Twin B", s_nom: 10 }],
});

const BUS_PORTS = {
	name: "bus",
	members: "bus2, bus3, …",
	pattern: "^bus(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
	base: "bus1",
	input: true,
	references: null,
};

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
		field("b", { unit: "S", group: "electrical" }),
	],
	generators: [field("p_nom", { unit: "MW", group: "capacity" })],
	links: [
		field("bus0", { value_type: "string" }),
		field("bus1", { value_type: "string", display_name: "Bus 1" }),
		field("p_nom", { unit: "MW", group: "capacity" }),
	],
};

const PORTS: Record<string, (typeof BUS_PORTS)[]> = { links: [BUS_PORTS] };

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
		{
			component_type: "Line",
			name: "twins",
			bus0: "Twin A",
			bus1: "Twin B",
			b: 0.0000123,
		},
	],
	generators: [
		{ component_type: "Generator", name: "wind", bus: "North", p_nom: 100 },
	],
	loads: [
		...Array.from({ length: 30 }, (_, i) => ({
			component_type: "Load",
			name: `A${String(i).padStart(2, "0")}`,
			bus: "South",
		})),
		{ component_type: "Load", name: "Capital", bus: "Capital" },
	],
	links: [
		{
			component_type: "Link",
			name: "hvdc",
			bus0: "North",
			bus1: "South",
			bus2: "Capital",
			p_nom: 200,
		},
	],
};

let listed: URL[] = [];

beforeEach(() => {
	listed = serveNetwork({ fields: FIELDS, rows: ROWS, ports: PORTS });
	server.use(
		getGetNetworkMapMockHandler(({ request }) => ({
			...MAP,
			version_id: new URL(request.url).searchParams.get("version") ?? "v2",
		})),
	);
});

const fadeOf = (id: string, name: string) => named(id, name)?.properties.fade;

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
	await openMap();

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

test("the table's icon buttons name themselves in a tooltip instead of a title", async () => {
	await openSplit();
	const close = await screen.findByRole("button", { name: "Close table" });

	await userEvent.hover(close);

	await waitFor(() =>
		expect(
			document.querySelector("[data-slot='tooltip-content']"),
		).toHaveTextContent("Close table"),
	);
	expect(
		screen.getByRole("button", { name: "Close table" }),
	).not.toHaveAttribute("title");
	expect(
		screen.getByRole("link", { name: "Open in Components" }),
	).not.toHaveAttribute("title");
});

test("switching to Split refits the map to the network once the pane has shrunk", async () => {
	await openMap();
	mapDouble.ref.fitBounds.mockClear();

	await userEvent.click(screen.getByRole("button", { name: "Split" }));
	const beforeResize = mapDouble.ref.fitBounds.mock.calls.length;
	act(() => {
		fireMapEvent("onResize", {});
	});
	act(() => {
		fireMapEvent("onResize", {});
	});

	expect(beforeResize).toBe(0);
	expect(mapDouble.ref.fitBounds).toHaveBeenCalledTimes(1);
	expect(mapDouble.ref.fitBounds.mock.calls[0]?.[0]).toEqual([
		[10, 48],
		[11.5, 54],
	]);
});

test("Show in table opens Split without moving the camera", async () => {
	await openMap();
	mapDouble.ref.fitBounds.mockClear();
	rightClick("buses", named("buses", "North"));

	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Show in table",
		}),
	);
	act(() => {
		fireMapEvent("onResize", {});
	});

	expect(mapDouble.ref.fitBounds).not.toHaveBeenCalled();
});

test("Split docks the table under the map, reading the drawn version's rows", async () => {
	await openSplit();

	expect(screen.getByRole("button", { name: "Split" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(tab(/^Buses/)).toHaveAttribute("aria-pressed", "true");
	const grid = await screen.findByRole("grid", { name: "Buses" });
	expect(await within(grid).findByText("North")).toBeInTheDocument();
	expect(within(grid).getByText("380")).toBeInTheDocument();
	expect(within(grid).getByText("9.522576")).toBeInTheDocument();
	expect(
		within(grid).getByRole("columnheader", { name: /^v_nom.*kV/ }),
	).toBeInTheDocument();
	expect(within(grid).queryByText("marginal_price")).not.toBeInTheDocument();
	expect(
		listed.map((url) => [url.pathname.split("/").at(-1), url.search]),
	).toContainEqual(["buses", "?version=v2"]);
});

test("a tab in Map view opens Split on that type", async () => {
	await openMap();

	await userEvent.click(tab(/^Lines/));

	expect(screen.getByRole("button", { name: "Split" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(await row("Lines", "n-c")).toBeInTheDocument();
});

test("Close table returns to Map", async () => {
	await openSplit();
	await screen.findByRole("grid", { name: "Buses" });

	await userEvent.click(screen.getByRole("button", { name: "Close table" }));

	expect(screen.queryByRole("grid")).not.toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Map" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(screen.getByRole("region", { name: "Network map" })).toHaveFocus();
});

test("a table that fails to read offers Try again and leaves the map usable", async () => {
	let failing = true;
	server.use(
		http.get("*/projects/:project/networks/:name/components/:type", () =>
			failing
				? HttpResponse.json(
						{ type: "about:blank", title: "Boom", status: 500 },
						{ status: 500 },
					)
				: HttpResponse.json({
						version_id: "v2",
						items: ROWS.buses,
						total: ROWS.buses?.length,
						limit: null,
						offset: 0,
					}),
		),
	);
	await openSplit();
	const retry = await screen.findByRole("button", { name: "Try again" });
	expect(screen.getByRole("button", { name: "Zoom in" })).toBeEnabled();
	failing = false;

	await userEvent.click(retry);

	expect(await row("Buses", "North")).toBeInTheDocument();
});

test("a map click in Split switches the tab, highlights and scrolls to the row, and opens no inspector", async () => {
	const { router } = await openSplit();
	await row("Buses", "North");
	const scrolled = watchScroll();

	click("branch-lines", named("branches", "n-c"));

	expect(tab(/^Lines/)).toHaveAttribute("aria-pressed", "true");
	expect(await row("Lines", "n-c")).toHaveAttribute("aria-selected", "true");
	expect(await row("Lines", "l00")).toHaveAttribute("aria-selected", "false");
	await waitFor(() => expect(scrolled.at(-1)).toBeGreaterThan(0));
	expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
	expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
});

test("only the name cell flies the map, fitting a line's ends", async () => {
	const { router } = await openSplit();
	await userEvent.click(tab(/^Lines/));
	const line = await row("Lines", "n-c");

	await userEvent.click(within(line).getByText("1,490.4"));

	expect(mapDouble.ref.fitBounds).not.toHaveBeenCalled();
	expect(router.state.location.search).toEqual({});

	await userEvent.click(within(line).getByRole("button", { name: "n-c" }));

	expect(mapDouble.ref.fitBounds).toHaveBeenCalledExactlyOnceWith(
		[
			[10, 51],
			[11, 54],
		],
		expect.objectContaining({ maxZoom: 8, duration: 450 }),
	);
	expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
	expect(line).toHaveAttribute("aria-selected", "true");
	expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
});

test("a generator's name flies the map to its bus", async () => {
	await openSplit();
	await userEvent.click(tab(/^Generators/));

	await userEvent.click(
		within(await row("Generators", "wind")).getByRole("button", {
			name: "wind",
		}),
	);

	expect(mapDouble.ref.fitBounds).toHaveBeenCalledExactlyOnceWith(
		[
			[10, 54],
			[10, 54],
		],
		expect.anything(),
	);
});

test("the row menu opens that row's inspector, and reads Close inspector only for that row", async () => {
	const { router } = await openSplit();
	const menuOf = async (name: string) => {
		within(await row("Buses", name))
			.getByRole("button", { name: `${name} row actions` })
			.focus();
		await userEvent.keyboard("{Enter}");
		return screen.findByRole("menu");
	};

	await userEvent.click(
		within(await menuOf("North")).getByRole("menuitem", {
			name: "Open in inspector",
		}),
	);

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

	await userEvent.click(
		within(await menuOf("North")).getByRole("menuitem", {
			name: "Close inspector",
		}),
	);

	await waitFor(() =>
		expect(screen.queryByRole("complementary")).not.toBeInTheDocument(),
	);
});

test("Open in Components links to the shown type's tab", async () => {
	await openSplit();

	await userEvent.click(tab(/^Lines/));

	expect(
		screen.getByRole("link", { name: "Open in Components" }),
	).toHaveAttribute("href", `${NETWORK}/components/lines`);
});

test("Map | Split carries across networks and versions", async () => {
	const { router } = await openSplit();
	await screen.findByRole("grid", { name: "Buses" });

	await act(() => router.navigate({ href: "/projects/gb/networks/other/map" }));

	expect(
		await screen.findByRole("grid", { name: "Buses" }),
	).toBeInTheDocument();

	await act(() => router.navigate({ href: `${NETWORK}/versions/v1/map` }));

	expect(
		await screen.findByRole("grid", { name: "Buses" }),
	).toBeInTheDocument();
	expect(listed.map((url) => url.search)).toContain("?version=v1");
});

test("a selection carried between the current map and a version's scrolls the new table to its row", async () => {
	const { router } = await openSplit();
	click("buses", named("buses", "South"));
	expect(await row("Buses", "South")).toHaveAttribute("aria-selected", "true");
	let scrolled = watchScroll();

	await act(() =>
		router.navigate({
			href: `${NETWORK}/versions/v1/map?selected=buses/South`,
		}),
	);

	await waitFor(() =>
		expect(listed.map((url) => url.search)).toContain("?version=v1"),
	);
	expect(await row("Buses", "South")).toHaveAttribute("aria-selected", "true");
	await waitFor(() => expect(scrolled.at(-1)).toBeGreaterThan(0));

	scrolled = watchScroll();
	await act(() =>
		router.navigate({ href: `${NETWORK}/map?selected=buses/South` }),
	);

	expect(await row("Buses", "South")).toHaveAttribute("aria-selected", "true");
	await waitFor(() => expect(scrolled.at(-1)).toBeGreaterThan(0));
});

test("Split chosen in an earlier visit opens as Split", async () => {
	localStorage.setItem(
		"conductor:map-layout",
		JSON.stringify({ state: { split: true, height: 400 }, version: 0 }),
	);
	await act(() => useMapLayout.persist.rehydrate());

	await openMap();

	expect(
		await screen.findByRole("grid", { name: "Buses" }),
	).toBeInTheDocument();
});

test("choosing a tab dims buses with none of that type", async () => {
	await openSplit();
	expect(fadeOf("buses", "South")).toBe(1);

	await userEvent.click(tab(/^Generators/));

	expect(fadeOf("buses", "North")).toBe(1);
	expect(fadeOf("buses", "South")).toBeLessThan(1);
	expect(fadeOf("buses", "Capital")).toBeLessThan(1);
	expect(fadeOf("branches", "n-c")).toBe(1);

	await userEvent.click(tab(/^Lines/));

	expect(fadeOf("buses", "Capital")).toBe(1);
	expect(fadeOf("buses", "South")).toBeLessThan(1);

	await userEvent.click(screen.getByRole("button", { name: "Close table" }));

	expect(fadeOf("buses", "South")).toBe(1);
});

test("Show in table opens Split filtered to the bus, narrowing every tab and dimming the rest of the map", async () => {
	await openMap();
	rightClick("buses", named("buses", "North"));

	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Show in table",
		}),
	);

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
	expect(fadeOf("branches", "n-c")).toBe(1);

	await userEvent.click(tab(/^Lines/));

	expect(await row("Lines", "n-c")).toBeInTheDocument();
	expect(
		within(screen.getByRole("grid", { name: "Lines" })).queryByText("l00"),
	).not.toBeInTheDocument();
});

test("Clear removes the filter from every tab and the map", async () => {
	await openMap();
	rightClick("buses", named("buses", "North"));
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Show in table",
		}),
	);
	await screen.findByRole("grid", { name: "Buses" });

	await userEvent.click(
		within(screen.getByRole("region", { name: "Component table" })).getByRole(
			"button",
			{ name: "Clear filter" },
		),
	);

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
	await openMap();

	rightClick("branch-lines", named("branches", "n-c"));

	const menu = await screen.findByRole("menu");
	expect(
		within(menu).queryByRole("menuitem", { name: "Show in table" }),
	).not.toBeInTheDocument();
});

test("a map click on a load named after a bus scrolls the Loads tab to the load", async () => {
	const { router } = await openSplit();
	await row("Buses", "Capital");
	const scrolled = watchScroll();
	const marker = (
		mapDouble.sources.get("markers") as unknown as {
			data: { features: DrawnFeature[] };
		}
	).data.features.find(
		(f) => f.properties.bus === "Capital" && f.properties.type === "load",
	);

	click("markers", marker);

	expect(tab(/^Loads/)).toHaveAttribute("aria-pressed", "true");
	const load = await row("Loads", "Capital");
	expect(load).toHaveAttribute("aria-selected", "true");
	const top = Number(/translateY\((\d+)/.exec(load.style.transform)?.[1]);
	expect(top).toBeGreaterThan(0);
	await waitFor(() => expect(scrolled.at(-1)).toBeGreaterThanOrEqual(top));
	expect(router.state.location.search).toEqual({ selected: "loads/Capital" });
});

test("Back moves the table to the earlier selection's tab", async () => {
	const { router } = await openSplit();
	await row("Buses", "North");
	click("buses", named("buses", "North"));
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ selected: "buses/North" }),
	);
	click("branch-lines", named("branches", "n-c"));
	expect(await row("Lines", "n-c")).toHaveAttribute("aria-selected", "true");

	await act(() => router.history.back());

	await waitFor(() =>
		expect(tab(/^Buses/)).toHaveAttribute("aria-pressed", "true"),
	);
	expect(await row("Buses", "North")).toHaveAttribute("aria-selected", "true");
});

test("a shared link opens Split on its selection's tab, highlights and scrolls to the row, and opens its inspector", async () => {
	localStorage.setItem(
		"conductor:map-layout",
		JSON.stringify({ state: { split: true, height: 260 }, version: 0 }),
	);
	await act(() => useMapLayout.persist.rehydrate());
	const scrolled = watchScroll();

	await openMap(`${NETWORK}/map?selected=lines%2Fn-c`);
	act(() => fireMapEvent("onLoad", {}));

	expect(tab(/^Lines/)).toHaveAttribute("aria-pressed", "true");
	const line = await row("Lines", "n-c");
	expect(line).toHaveAttribute("aria-selected", "true");
	const top = Number(/translateY\((\d+)/.exec(line.style.transform)?.[1] ?? 0);
	await waitFor(() => expect(scrolled.at(-1)).toBeGreaterThanOrEqual(top));
	expect(
		await screen.findByRole("complementary", { name: "n-c" }),
	).toBeVisible();
});

test("a tab chosen after a selection stays until the selection changes", async () => {
	await openSplit();
	click("branch-lines", named("branches", "n-c"));
	await row("Lines", "n-c");

	await userEvent.click(tab(/^Generators/));

	expect(await row("Generators", "wind")).toBeInTheDocument();
	expect(tab(/^Generators/)).toHaveAttribute("aria-pressed", "true");
});

test("Select bus on one of the buses at a spot in Split selects it in the table, not the inspector", async () => {
	server.use(getGetNetworkMapMockHandler(TWINS));
	const { router } = await openSplit();
	await screen.findByRole("grid", { name: "Buses" });
	click("buses", named("buses", "Twin A"));
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Twin B",
		}),
	);

	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Select bus" }),
	);

	await waitFor(() =>
		expect(router.state.location.search).toEqual({ selected: "buses/Twin B" }),
	);
	expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
});

test("the name of a line between buses at one spot flies the map to that spot", async () => {
	server.use(getGetNetworkMapMockHandler(TWINS));
	await openSplit();
	await userEvent.click(tab(/^Lines/));

	await userEvent.click(
		within(await row("Lines", "twins")).getByRole("button", { name: "twins" }),
	);

	expect(mapDouble.ref.fitBounds).toHaveBeenCalledExactlyOnceWith(
		[
			[12, 50],
			[12, 50],
		],
		expect.anything(),
	);
});

test("a field held as a series reads its step count, as on the Components page", async () => {
	server.use(
		getGetNetworkSeriesIndexMockHandler(() => ({
			version_id: "v2",
			series: { generators: { p_nom: { wind: 8760 } } },
		})),
	);
	await openSplit();

	await userEvent.click(tab(/^Generators/));

	expect(
		within(await row("Generators", "wind")).getByText("Series · 8,760 steps"),
	).toBeInTheDocument();
});

test("a link's extra ports get columns of their own, and a tiny value keeps a digit", async () => {
	await openSplit();

	await userEvent.click(tab(/^Links/));

	const links = await screen.findByRole("grid", { name: "Links" });
	expect(await within(links).findByText("bus2")).toBeInTheDocument();
	expect(within(links).getByText("Capital")).toBeInTheDocument();

	await userEvent.click(tab(/^Lines/));

	expect(
		within(await row("Lines", "twins")).getByText("0.000012"),
	).toBeInTheDocument();
});

test("the row menu opens from the keyboard, from the name cell", async () => {
	await openSplit();
	const north = await row("Buses", "North");
	const name = within(north).getAllByRole("gridcell")[0] as HTMLElement;
	name.focus();

	await userEvent.keyboard("{Shift>}{F10}{/Shift}");

	expect(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Open in inspector",
		}),
	).toBeInTheDocument();
});

test("Columns hides and shows a column", async () => {
	await openSplit();
	const grid = await screen.findByRole("grid", { name: "Buses" });
	const vNom = () =>
		within(grid).queryByRole("columnheader", { name: /^v_nom/ });
	await waitFor(() => expect(vNom()).toBeInTheDocument());

	await userEvent.click(screen.getByRole("button", { name: "Columns" }));
	await userEvent.click(
		await screen.findByRole("checkbox", { name: "Show v_nom" }),
	);

	await waitFor(() => expect(vNom()).not.toBeInTheDocument());

	await userEvent.click(screen.getByRole("checkbox", { name: "Show v_nom" }));

	await waitFor(() => expect(vNom()).toBeInTheDocument());
});

test("a load clicked again after switching tabs by hand scrolls the Loads tab, not the one shown", async () => {
	await openSplit();
	await row("Buses", "Capital");
	const marker = () =>
		(
			mapDouble.sources.get("markers") as unknown as {
				data: { features: DrawnFeature[] };
			}
		).data.features.find(
			(f) => f.properties.bus === "Capital" && f.properties.type === "load",
		);
	click("markers", marker());
	await row("Loads", "Capital");
	await userEvent.click(tab(/^Buses/));
	await row("Buses", "Capital");
	const scrolled = watchScroll();

	click("markers", marker());

	expect(tab(/^Loads/)).toHaveAttribute("aria-pressed", "true");
	const load = await row("Loads", "Capital");
	const top = Number(/translateY\((\d+)/.exec(load.style.transform)?.[1]);
	expect(top).toBeGreaterThan(0);
	await waitFor(() => expect(scrolled.at(-1)).toBeGreaterThanOrEqual(top));
});

test("a reveal waiting for its tab's rows is dropped when Back clears the selection", async () => {
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListComponentsMockHandler(async ({ params }) => {
			if (params.type === "lines") await held;
			const items = ROWS[String(params.type)] ?? [];
			return {
				version_id: "v2",
				items,
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
	);
	const { router } = await openSplit();
	await row("Buses", "North");
	click("branch-lines", named("branches", "n-c"));
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ selected: "lines/n-c" }),
	);
	const scrolled = watchScroll();

	await act(() => router.history.back());
	await waitFor(() => expect(router.state.location.search).toEqual({}));
	release();

	const line = await row("Lines", "n-c");
	expect(line).toHaveAttribute("aria-selected", "false");
	const top = Number(/translateY\((\d+)/.exec(line.style.transform)?.[1]);
	expect(top).toBeGreaterThan(0);
	expect(Math.max(0, ...scrolled)).toBeLessThan(top);
});

async function showNorthInTable() {
	rightClick("buses", named("buses", "North"));
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Show in table",
		}),
	);
	await screen.findByRole("grid", { name: "Buses" });
}

const chipOf = () =>
	within(screen.getByRole("region", { name: "Component table" }));

test("a map click on a component outside the filter clears it and selects the row; one inside keeps it", async () => {
	const { router } = await openMap();
	await showNorthInTable();

	click("buses", named("buses", "North"));

	expect(await row("Buses", "North")).toHaveAttribute("aria-selected", "true");
	expect(chipOf().getByText("North bus")).toBeInTheDocument();

	click("buses", named("buses", "Capital"));

	await waitFor(() =>
		expect(router.state.location.search).toEqual({ selected: "buses/Capital" }),
	);
	expect(screen.queryByText("North bus")).not.toBeInTheDocument();
	expect(await row("Buses", "Capital")).toHaveAttribute(
		"aria-selected",
		"true",
	);
});

test("a type's rows wait for its columns", async () => {
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetFrameworkComponentTypeMockHandler(async ({ params }) => {
			if (params.type === "lines") await held;
			return {
				component_type: String(params.type),
				url_token: String(params.type),
				fields: FIELDS[String(params.type)] ?? [],
				display: {
					glyph: "node",
					rank: 0,
					visibility: "always",
					section: { slug: "other", rank: 0 },
					parent: null,
				},
				port_families: [],
				referenced_by: [],
			};
		}),
	);
	await openSplit();
	await screen.findByRole("grid", { name: "Buses" });

	await userEvent.click(tab(/^Lines/));
	await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

	expect(screen.queryByText("n-c")).not.toBeInTheDocument();
	release();
	expect(await row("Lines", "n-c")).toBeInTheDocument();
});

test("Clear from the keyboard leaves focus on the map", async () => {
	await openMap();
	await showNorthInTable();
	chipOf().getByRole("button", { name: "Clear filter" }).focus();

	await userEvent.keyboard("{Enter}");

	expect(screen.queryByText("North bus")).not.toBeInTheDocument();
	expect(document.activeElement).toBe(
		screen.getByRole("region", { name: "Network map" }),
	);
});

function evaluate(
	value: unknown,
	properties: Record<string, unknown>,
): unknown {
	const parsed = expression.createExpression(value, "test");
	if (parsed.result === "error")
		throw new Error(parsed.value.map((error) => error.message).join("; "));
	return parsed.value.evaluate({ zoom: 0 }, { type: "Point", properties });
}

const PROBES = [false, true].flatMap((selected) =>
	[false, true].flatMap((kept) =>
		[false, true].map((shown) => ({ selected, kept, shown, fade: 0 })),
	),
);

const HIGHLIGHTS = new Set([
	"branch-selection",
	"branch-selected",
	"link-selection",
	"link-selected",
	"transformer-symbols-selected",
	"link-arrows-selected",
	"bus-selection",
	"marker-ring",
]);

test("every layer that draws takes its feature's fade, but a selection's highlight stays bright", async () => {
	await openMap();

	for (const [id, layer] of mapDouble.layers) {
		if (id.endsWith("-hits")) continue;
		const paint = ((layer as { paint?: Record<string, unknown> }).paint ??
			{}) as Record<string, unknown>;
		const opacities = Object.entries(paint).filter(([key]) =>
			key.endsWith("-opacity"),
		);
		expect(opacities.length, id).toBeGreaterThan(0);
		for (const probe of PROBES) {
			const drawn = opacities.map(([, value]) =>
				Number(evaluate(value, probe)),
			);
			if (HIGHLIGHTS.has(id) && probe.selected)
				expect(Math.max(...drawn), id).toBeGreaterThan(0);
			else expect(drawn, id).toEqual(drawn.map(() => 0));
		}
	}
});

const RINGS = new Set([
	"branch-selection",
	"link-selection",
	"bus-selection",
	"marker-ring",
]);

function drawsOf(source: string, feature: DrawnFeature | undefined) {
	const draws = new Map<string, string[]>();
	for (const [id, layer] of mapDouble.layers) {
		const drawn = layer as {
			source?: string;
			filter?: unknown;
			paint?: Record<string, unknown>;
		};
		const { filter, paint } = drawn;
		if (drawn.source !== source || RINGS.has(id) || !feature) continue;
		if (filter !== undefined && !evaluate(filter, feature.properties)) continue;
		for (const [key, value] of Object.entries(paint ?? {}))
			if (
				key.endsWith("-opacity") &&
				Number(evaluate(value, feature.properties)) > 0
			)
				draws.set(key, [...(draws.get(key) ?? []), id]);
	}
	return Object.fromEntries(draws);
}

test("a selected line under the filter draws lit, once, and its kept bus once", async () => {
	await openMap();
	await showNorthInTable();

	click("branch-hits", named("branches", "n-c"));

	expect(await row("Lines", "n-c")).toHaveAttribute("aria-selected", "true");
	const line = named("branches", "n-c");
	const capital = named("buses", "Capital");
	expect(line?.properties).toMatchObject({ selected: true });
	expect(fadeOf("branches", "n-c")).toBe(1);
	expect(capital?.properties).toMatchObject({ kept: true });
	expect(fadeOf("buses", "Capital")).toBeLessThan(1);
	expect(drawsOf("branches", line)).toEqual({
		"line-opacity": ["branch-selected"],
	});
	for (const ids of Object.values(drawsOf("buses", capital)))
		expect(ids).toHaveLength(1);
});

test("a faded selected marker keeps its ring bright, and it and its kept bus are each drawn once", async () => {
	await openSplit(`${NETWORK}/map?selected=generators/wind`);

	await userEvent.click(tab(/^Loads/));

	const north = named("buses", "North");
	const marker = (
		mapDouble.sources.get("markers") as unknown as {
			data: { features: DrawnFeature[] };
		}
	).data.features.find((f) => f.properties.selected);
	expect(north?.properties).toMatchObject({ kept: true });
	expect(fadeOf("buses", "North")).toBeLessThan(1);
	expect(marker?.properties.fade).toBeLessThan(1);
	expect(drawsOf("markers", marker)).toEqual({
		"icon-opacity": ["markers-kept"],
	});
	expect(opacityOf("marker-ring", marker)).toBe(1);
	for (const ids of Object.values(drawsOf("buses", north)))
		expect(ids).toHaveLength(1);
});

function opacityOf(id: string, feature: DrawnFeature | undefined) {
	const paint = (mapDouble.layers.get(id) as { paint: Record<string, unknown> })
		.paint;
	const [value] = Object.entries(paint).filter(([key]) =>
		key.endsWith("-opacity"),
	);
	return value && feature ? evaluate(value[1], feature.properties) : undefined;
}

test("a filter on a bus the next version drops is gone", async () => {
	let current = "v2";
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				name: String(params.name),
				version_id: current,
				framework: "pypsa",
			}),
		),
		getGetNetworkMapMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			return version === "v3"
				? {
						...networkMap({
							buses: [
								{ name: "Capital", x: 11, y: 51 },
								{ name: "South", x: 11.5, y: 48 },
							],
						}),
						version_id: "v3",
					}
				: { ...MAP, version_id: "v2" };
		}),
	);
	const { queryClient } = await openMap();
	await showNorthInTable();

	current = "v3";
	await act(() =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	await waitFor(() =>
		expect(screen.queryByText("North bus")).not.toBeInTheDocument(),
	);
	expect(tab(/^Buses/)).toHaveTextContent("Buses2");
	expect(fadeOf("buses", "Capital")).toBe(1);
});

test("the chip holds a long bus name in full for assistive technology", async () => {
	await openMap();

	await showNorthInTable();

	expect(chipOf().getByTitle("North bus")).toBeInTheDocument();
});

test("an empty tab under the filter names the bus", async () => {
	await openMap();
	await showNorthInTable();

	await userEvent.click(tab(/^Loads/));

	expect(await screen.findByText("No loads at North bus.")).toBeInTheDocument();
});

test("Select bus outside the filter clears it", async () => {
	await openMap();
	await showNorthInTable();
	rightClick("buses", named("buses", "Capital"));

	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Select bus",
		}),
	);

	await waitFor(() =>
		expect(screen.queryByText("North bus")).not.toBeInTheDocument(),
	);
	expect(fadeOf("buses", "Capital")).toBe(1);
});

test("Back to a selection outside the filter clears it", async () => {
	const { router } = await openMap();
	click("buses", named("buses", "Capital"));
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ selected: "buses/Capital" }),
	);
	await act(() => useInspector.getState().close());
	await showNorthInTable();
	click("buses", named("buses", "North"));
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ selected: "buses/North" }),
	);
	expect(chipOf().getByText("North bus")).toBeInTheDocument();

	await act(() => router.history.back());

	await waitFor(() =>
		expect(router.state.location.search).toEqual({ selected: "buses/Capital" }),
	);
	expect(screen.queryByText("North bus")).not.toBeInTheDocument();
});

test("a filter dropped with its bus does not come back with it", async () => {
	let current = "v2";
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				name: String(params.name),
				version_id: current,
				framework: "pypsa",
			}),
		),
		getGetNetworkMapMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			return version === "v3"
				? {
						...networkMap({
							buses: [
								{ name: "Capital", x: 11, y: 51 },
								{ name: "South", x: 11.5, y: 48 },
							],
						}),
						version_id: "v3",
					}
				: { ...MAP, version_id: version ?? "v2" };
		}),
	);
	const { queryClient } = await openMap();
	await showNorthInTable();
	const moveTo = async (version: string) => {
		current = version;
		await act(() =>
			queryClient.invalidateQueries({
				queryKey: getGetNetworkQueryKey("gb", "zonal"),
			}),
		);
	};

	await moveTo("v3");
	await waitFor(() => expect(tab(/^Buses/)).toHaveTextContent("Buses2"));
	await moveTo("v4");

	await waitFor(() => expect(tab(/^Buses/)).toHaveTextContent("Buses3"));
	expect(screen.queryByText("North bus")).not.toBeInTheDocument();
	expect(fadeOf("buses", "Capital")).toBe(1);
});

test("under a filter, changing tabs leaves the drawn map as it is", async () => {
	await openMap();
	await showNorthInTable();
	const busesSource = () =>
		(mapDouble.sources.get("buses") as unknown as { data: unknown }).data;
	const before = busesSource();

	await userEvent.click(tab(/^Generators/));

	expect(busesSource()).toBe(before);
});

test("closing the table keeps the filter's chip in the strip", async () => {
	await openMap();
	await showNorthInTable();

	await userEvent.click(screen.getByRole("button", { name: "Close table" }));

	expect(
		chipOf().getByRole("button", { name: "Clear filter" }),
	).toBeInTheDocument();
});

test("Back from one version to another in Split lands the scroll on the earlier version's table", async () => {
	const { router } = await openSplit(
		`${NETWORK}/versions/v1/map?selected=buses/South`,
	);
	expect(await row("Buses", "South")).toHaveAttribute("aria-selected", "true");
	await act(() =>
		router.navigate({
			href: `${NETWORK}/versions/v3/map?selected=buses/North`,
		}),
	);
	await waitFor(() =>
		expect(listed.map((url) => url.search)).toContain("?version=v3"),
	);
	expect(await row("Buses", "North")).toHaveAttribute("aria-selected", "true");
	const outgoing = screen.getByRole("region", { name: "Component table" });
	watchScroll();

	await act(() => router.history.back());

	const scrolled = (table: HTMLElement) =>
		[...table.querySelectorAll("*")].some((each) => each.scrollTop > 0);
	await waitFor(() => {
		const table = screen.getByRole("region", { name: "Component table" });
		expect(table).not.toBe(outgoing);
		expect(scrolled(table)).toBe(true);
	});
	expect(scrolled(outgoing)).toBe(false);
});

test("Show in table from Map view opens the Buses tab with the bus's row highlighted", async () => {
	const { router } = await openMap();
	await userEvent.click(tab(/^Loads/));
	await screen.findByRole("grid", { name: "Loads" });
	await userEvent.click(screen.getByRole("button", { name: "Map" }));
	rightClick("buses", named("buses", "South"));

	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Show in table",
		}),
	);

	await waitFor(() =>
		expect(tab(/^Buses/)).toHaveAttribute("aria-pressed", "true"),
	);
	expect(await row("Buses", "South")).toHaveAttribute("aria-selected", "true");
	expect(router.state.location.search).toEqual({ selected: "buses/South" });
	expect(screen.getAllByText("South bus")).toHaveLength(2);
});
