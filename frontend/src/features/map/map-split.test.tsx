import { createHash } from "node:crypto";
import { expression } from "@maplibre/maplibre-gl-style-spec";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryKey } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesIndexMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import {
	getGetRunResponseMock,
	getListRunsMockHandler,
} from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { gridTestId, watchScroll } from "@/components/data-grid/testing";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	loadDraft,
	writeDraft,
} from "@/features/drafts/store";
import { useInspector } from "@/features/inspector/use-inspector";
import { useMapLayout } from "@/features/map/use-map-layout";
import { i18n } from "@/i18n";
import { PYPSA } from "@/test/components";
import { findCellOf } from "@/test/grid-rows";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
import {
	click,
	type DrawnFeature,
	fireMapEvent,
	mapDouble,
	named,
	rightClick,
} from "@/test/maplibre";
import {
	buildColumnsBody,
	field,
	mapHandlers,
	NETWORK,
	networkMap,
	openMap,
	serveNetwork,
} from "@/test/network-map";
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
import { startUserpilot } from "@/test/usage-events";
import { holdElsewhere } from "@/test/web-locks";

const drawing = vi.hoisted(() => ({ broken: false }));
vi.mock("@/features/map/use-map-drawing", async (actual) => {
	const { useMapDrawing } =
		await actual<typeof import("@/features/map/use-map-drawing")>();
	return {
		useMapDrawing: (...args: Parameters<typeof useMapDrawing>) => {
			if (drawing.broken) throw new TypeError("clustering broke");
			return useMapDrawing(...args);
		},
	};
});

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
		...mapHandlers(({ request }) => ({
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
const row = async (grid: string, name: string | RegExp) => {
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

test("the table's icon buttons name themselves in a tooltip instead of a title", async () => {
	// Arrange
	await openSplit();
	const close = await screen.findByRole("button", { name: "Close table" });

	// Act
	await userEvent.hover(close);

	// Assert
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

test("a column's help opens inside Full view", async () => {
	// Arrange
	await openSplit();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	const dialog = screen.getByRole("dialog", { name: "Map, full view" });
	const grid = await within(dialog).findByRole("grid", { name: "Buses" });
	const vNom = await within(grid).findByRole("columnheader", {
		name: /^v_nom/,
	});

	// Act
	await userEvent.click(within(vNom).getByRole("button", { name: /^About/ }));

	// Assert
	const card = (await screen.findByText("kV")).closest('[role="dialog"]');
	expect(card).not.toBeNull();
	expect(dialog).toContainElement(card as HTMLElement);
});

test("the Map's table filters a column from its header, as the Components grid does", async () => {
	// Arrange
	await openSplit();

	// Act
	act(() => tab(/^Lines/).click());

	// Assert
	expect(
		await screen.findByRole("button", { name: "Filter bus0" }),
	).toBeInTheDocument();
	expect(
		screen.queryByTestId(gridTestId.headerFilterButton("bus0")),
	).toBeNull();
});

test("a column's filter opens inside Full view, where Esc closes only the filter and returns to its header", async () => {
	// Arrange
	await openSplit();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	const dialog = screen.getByRole("dialog", { name: "Map, full view" });
	await within(dialog).findByRole("grid", { name: "Buses" });
	const button = await within(dialog).findByRole("button", {
		name: "Filter v_nom",
	});
	// The panels' resize handle takes every pointerdown in jsdom, where everything
	// measures at 0,0.
	act(() => button.click());
	const popover = await screen.findByRole("dialog", { name: "Filter v_nom" });
	const hosted = dialog.contains(popover);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(hosted).toBe(true);
	await waitFor(() => expect(popover).not.toBeInTheDocument());
	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBe(dialog);
	await waitFor(() =>
		expect(document.activeElement).toBe(
			within(dialog).getByRole("button", { name: "Filter v_nom" }),
		),
	);
});

test("switching to Split refits the map to the network once the pane has shrunk", async () => {
	// Arrange
	await openMap();
	mapDouble.ref.fitBounds.mockClear();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Split" }));
	const beforeResize = mapDouble.ref.fitBounds.mock.calls.length;
	act(() => {
		fireMapEvent("onResize", {});
	});
	act(() => {
		fireMapEvent("onResize", {});
	});

	// Assert
	expect(beforeResize).toBe(0);
	expect(mapDouble.ref.fitBounds).toHaveBeenCalledTimes(1);
	expect(mapDouble.ref.fitBounds.mock.calls[0]?.[0]).toEqual([
		[10, 48],
		[11.5, 54],
	]);
});

test("Show in table opens Split without moving the camera", async () => {
	// Arrange
	await openMap();
	mapDouble.ref.fitBounds.mockClear();
	rightClick("buses", named("buses", "North"));

	// Act
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Show in table",
		}),
	);
	act(() => {
		fireMapEvent("onResize", {});
	});

	// Assert
	expect(mapDouble.ref.fitBounds).not.toHaveBeenCalled();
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
	expect(within(grid).getByText("9.522576")).toBeInTheDocument();
	const vNom = within(grid).getByRole("columnheader", { name: /^v_nom/ });
	await userEvent.click(within(vNom).getByRole("button", { name: /^About/ }));
	expect(await screen.findByText("kV")).toBeInTheDocument();
	expect(within(grid).queryByText("marginal_price")).not.toBeInTheDocument();
	expect(
		listed.map((url) => [
			url.pathname.split("/").at(-1),
			url.searchParams.get("version"),
		]),
	).toContainEqual(["buses", "v2"]);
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
	expect(screen.getByRole("region", { name: "Network map" })).toHaveFocus();
});

test("a table that fails to read offers Try again and leaves the map usable", async () => {
	// Arrange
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

	// Act
	await userEvent.click(retry);

	// Assert
	expect(await row("Buses", "North")).toBeInTheDocument();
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
	expect(await row("Lines", "n-c")).toHaveAttribute("aria-selected", "true");
	expect(await row("Lines", "l00")).toHaveAttribute("aria-selected", "false");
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
		expect.objectContaining({ maxZoom: 8, duration: 450 }),
	);
	expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
	expect(line).toHaveAttribute("aria-selected", "true");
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

test("a double-click on a placed row's name flies the map once and opens its editor", async () => {
	// Arrange
	await openSplit();
	await userEvent.click(tab(/^Generators/));

	// Act
	await userEvent.dblClick(
		within(await row("Generators", "wind")).getByRole("button", {
			name: "wind",
		}),
	);

	// Assert
	expect(await screen.findByRole("textbox", { name: "Name" })).toHaveFocus();
	expect(mapDouble.ref.fitBounds).toHaveBeenCalledOnce();
});

const rightClickName = async (rowElement: HTMLElement) => {
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: within(rowElement).getAllByRole("gridcell")[0] as HTMLElement,
	});
	return within(await screen.findByRole("menu"));
};

test("a row's right-click menu opens its inspector form, and reads Close inspector only for that row", async () => {
	// Arrange
	const { router } = await openSplit();
	const menuOf = async (name: string) =>
		rightClickName(await row("Buses", name));

	// Act
	await userEvent.click(
		(await menuOf("North")).getByRole("menuitem", { name: "Edit…" }),
	);

	// Assert
	expect(
		await screen.findByRole("form", { name: "North" }),
	).toBeInTheDocument();
	expect(router.state.location.search).toEqual({ selected: "buses/North" });
	const capital = await menuOf("Capital");
	expect(capital.getByRole("menuitem", { name: "Edit…" })).toBeInTheDocument();
	expect(
		capital.queryByRole("menuitem", { name: "Close inspector" }),
	).toBeNull();
	await userEvent.keyboard("{Escape}");

	// Act
	await userEvent.click(
		(await menuOf("North")).getByRole("menuitem", {
			name: "Close inspector",
		}),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("complementary")).not.toBeInTheDocument(),
	);
});

test("Close inspector from the row's menu asks Discard your input? while the form holds input", async () => {
	// Arrange
	await openSplit();
	const menuOf = async () => rightClickName(await row("Buses", "North"));
	await userEvent.click(
		(await menuOf()).getByRole("menuitem", { name: "Edit…" }),
	);
	const aside = within(
		(await screen.findByRole("form", { name: "North" })).closest(
			"aside",
		) as HTMLElement,
	);
	const voltage = await aside.findByRole("textbox", { name: /^v_nom$/ });
	await userEvent.clear(voltage);
	await userEvent.type(voltage, "400");

	// Act
	await userEvent.click(
		(await menuOf()).getByRole("menuitem", { name: "Close inspector" }),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Discard your input?" }),
	).toBeVisible();
	expect(
		screen.getByRole("form", { name: "North", hidden: true }),
	).toBeInTheDocument();

	// Act
	await userEvent.click(
		within(
			screen.getByRole("dialog", { name: "Discard your input?" }),
		).getByRole("button", { name: "Discard" }),
	);

	// Assert
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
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
	await act(async () =>
		router.navigate({ href: "/projects/gb/networks/other/map" }),
	);

	// Assert
	expect(
		await screen.findByRole("grid", { name: "Buses" }),
	).toBeInTheDocument();

	// Act
	await act(async () =>
		router.navigate({ href: `${NETWORK}/versions/v1/map` }),
	);

	// Assert
	expect(
		await screen.findByRole("grid", { name: "Buses" }),
	).toBeInTheDocument();
	expect(listed.map((url) => url.searchParams.get("version"))).toContain("v1");
});

test("a selection carried between the current map and a version's scrolls the new table to its row", async () => {
	// Arrange
	const { router } = await openSplit();
	click("buses", named("buses", "South"));
	expect(await row("Buses", "South")).toHaveAttribute("aria-selected", "true");
	let scrolled = watchScroll();

	// Act
	await act(async () =>
		router.navigate({
			href: `${NETWORK}/versions/v1/map?selected=buses/South`,
		}),
	);

	// Assert
	await waitFor(() =>
		expect(listed.map((url) => url.searchParams.get("version"))).toContain(
			"v1",
		),
	);
	expect(await row("Buses", "South")).toHaveAttribute("aria-selected", "true");
	await waitFor(() => expect(scrolled.at(-1)).toBeGreaterThan(0));

	// Act
	scrolled = watchScroll();
	await act(async () =>
		router.navigate({ href: `${NETWORK}/map?selected=buses/South` }),
	);

	// Assert
	expect(await row("Buses", "South")).toHaveAttribute("aria-selected", "true");
	await waitFor(() => expect(scrolled.at(-1)).toBeGreaterThan(0));
});

test("Split chosen in an earlier visit opens as Split", async () => {
	// Arrange
	localStorage.setItem(
		"conductor:map-layout",
		JSON.stringify({ state: { split: true, height: 400 }, version: 0 }),
	);
	await act(async () => useMapLayout.persist.rehydrate());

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
	expect(fadeOf("branches", "n-c")).toBe(1);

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

test("a map click on a load named after a bus scrolls the Loads tab to the load", async () => {
	// Arrange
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

	// Act
	click("markers", marker);

	// Assert
	expect(tab(/^Loads/)).toHaveAttribute("aria-pressed", "true");
	const load = await row("Loads", "Capital");
	expect(load).toHaveAttribute("aria-selected", "true");
	const top = Number(/translateY\((\d+)/.exec(load.style.transform)?.[1]);
	expect(top).toBeGreaterThan(0);
	await waitFor(() => expect(scrolled.at(-1)).toBeGreaterThanOrEqual(top));
	expect(router.state.location.search).toEqual({ selected: "loads/Capital" });
});

test("Back moves the table to the earlier selection's tab", async () => {
	// Arrange
	const { router } = await openSplit();
	await row("Buses", "North");
	click("buses", named("buses", "North"));
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ selected: "buses/North" }),
	);
	click("branch-lines", named("branches", "n-c"));
	expect(await row("Lines", "n-c")).toHaveAttribute("aria-selected", "true");

	// Act
	await act(async () => router.history.back());

	// Assert
	await waitFor(() =>
		expect(tab(/^Buses/)).toHaveAttribute("aria-pressed", "true"),
	);
	expect(await row("Buses", "North")).toHaveAttribute("aria-selected", "true");
});

test("a shared link opens Split on its selection's tab, highlights and scrolls to the row, and opens its inspector", async () => {
	// Arrange
	localStorage.setItem(
		"conductor:map-layout",
		JSON.stringify({ state: { split: true, height: 260 }, version: 0 }),
	);
	await act(async () => useMapLayout.persist.rehydrate());
	const scrolled = watchScroll();

	// Act
	await openMap(`${NETWORK}/map?selected=lines%2Fn-c`);
	act(() => fireMapEvent("onLoad", {}));

	// Assert
	expect(tab(/^Lines/)).toHaveAttribute("aria-pressed", "true");
	const line = await row("Lines", "n-c");
	expect(line).toHaveAttribute("aria-selected", "true");
	const top = Number(/translateY\((\d+)/.exec(line.style.transform)?.[1] ?? 0);
	await waitFor(() => expect(scrolled.at(-1)).toBeGreaterThanOrEqual(top));
	expect(await screen.findByRole("form", { name: "n-c" })).toBeVisible();
});

test("a tab chosen after a selection stays until the selection changes", async () => {
	// Arrange
	await openSplit();
	click("branch-lines", named("branches", "n-c"));
	await row("Lines", "n-c");

	// Act
	await userEvent.click(tab(/^Generators/));

	// Assert
	expect(await row("Generators", "wind")).toBeInTheDocument();
	expect(tab(/^Generators/)).toHaveAttribute("aria-pressed", "true");
});

test("Select bus on one of the buses at a spot in Split selects it in the table, not the inspector", async () => {
	// Arrange
	server.use(...mapHandlers(TWINS));
	const { router } = await openSplit();
	await screen.findByRole("grid", { name: "Buses" });
	click("buses", named("buses", "Twin A"));
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Twin B",
		}),
	);

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Select bus" }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ selected: "buses/Twin B" }),
	);
	expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
});

test("the name of a line between buses at one spot flies the map to that spot", async () => {
	// Arrange
	server.use(...mapHandlers(TWINS));
	await openSplit();
	await userEvent.click(tab(/^Lines/));

	// Act
	await userEvent.click(
		within(await row("Lines", "twins")).getByRole("button", { name: "twins" }),
	);

	// Assert
	expect(mapDouble.ref.fitBounds).toHaveBeenCalledExactlyOnceWith(
		[
			[12, 50],
			[12, 50],
		],
		expect.anything(),
	);
});

test("a field held as a series reads its step count, as on the Components page", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesIndexMockHandler(() => ({
			version_id: "v2",
			series: { generators: { p_nom: { wind: 8760 } } },
		})),
	);
	await openSplit();

	// Act
	await userEvent.click(tab(/^Generators/));

	// Assert
	expect(
		within(await row("Generators", "wind")).getByText("8,760 steps"),
	).toBeInTheDocument();
});

test("a link's extra ports get columns of their own, and a tiny value keeps a digit", async () => {
	// Arrange
	await openSplit();

	// Act
	await userEvent.click(tab(/^Links/));

	// Assert
	const links = await screen.findByRole("grid", { name: "Links" });
	expect(await within(links).findByText("bus2")).toBeInTheDocument();
	expect(within(links).getByText("Capital")).toBeInTheDocument();

	// Act
	await userEvent.click(tab(/^Lines/));

	// Assert
	expect(
		within(await row("Lines", "twins")).getByText("0.000012"),
	).toBeInTheDocument();
});

test("the row menu opens from the keyboard, from the name cell", async () => {
	// Arrange
	await openSplit();
	const north = await row("Buses", "North");
	const name = within(north).getAllByRole("gridcell")[0] as HTMLElement;
	name.focus();

	// Act
	fireEvent.contextMenu(name);

	// Assert
	expect(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Edit…",
		}),
	).toBeInTheDocument();
});

test("a column choice holding no input of its own, as Results picked on the Components grid stores, leaves the table its default columns", async () => {
	// Arrange
	const key = "conductor.columns.pypsa/buses";
	localStorage.setItem(key, JSON.stringify(["marginal_price"]));

	// Act
	await openSplit();

	// Assert
	const grid = await screen.findByRole("grid", { name: "Buses" });
	expect(
		await within(grid).findByRole("columnheader", { name: /^v_nom/ }),
	).toBeInTheDocument();
	expect(localStorage.getItem(key)).toBe(JSON.stringify(["marginal_price"]));
});

test("a Link's choice from Results on the Components grid, its buses and an output, leaves the table its default columns", async () => {
	// Arrange
	const toBus = {
		kind: "component" as const,
		component_types: ["Bus"],
		type_from_field: null,
		component_type: null,
		strength: null,
		also_catalogue: false,
	};
	serveNetwork({
		fields: {
			...FIELDS,
			links: [
				...(FIELDS.links ?? []).map((each) =>
					each.name.startsWith("bus") ? { ...each, references: toBus } : each,
				),
				field("p0", { is_output: true, group: "results" }),
			],
		},
		rows: ROWS,
		ports: { links: [{ ...BUS_PORTS, references: toBus }] },
	});
	localStorage.setItem(
		"conductor.columns.pypsa/links",
		JSON.stringify(["bus0", "bus1", "bus2", "p0"]),
	);
	await openSplit();

	// Act
	await userEvent.click(tab(/^Links/));

	// Assert
	const links = await screen.findByRole("grid", { name: "Links" });
	expect(
		await within(links).findByRole("columnheader", { name: /^p_nom/ }),
	).toBeInTheDocument();
});

test("on an earlier version, a Link's choice from Results leaves the table its default columns while the framework's types are read", async () => {
	// Arrange
	const toBus = {
		kind: "component" as const,
		component_types: ["Bus"],
		type_from_field: null,
		component_type: null,
		strength: null,
		also_catalogue: false,
	};
	serveNetwork({
		fields: {
			...FIELDS,
			links: [
				...(FIELDS.links ?? []).map((each) =>
					each.name.startsWith("bus") ? { ...each, references: toBus } : each,
				),
				field("p0", { is_output: true, group: "results" }),
			],
		},
		rows: ROWS,
		ports: { links: [{ ...BUS_PORTS, references: toBus }] },
	});
	server.use(
		getListFrameworkComponentTypesMockHandler(() => new Promise(() => {})),
	);
	localStorage.setItem(
		"conductor.columns.pypsa/links",
		JSON.stringify(["bus0", "bus1", "bus2", "p0"]),
	);
	await openSplit(`${NETWORK}/versions/v1/map`);

	// Act
	await userEvent.click(tab(/^Links/));

	// Assert
	const links = await screen.findByRole("grid", { name: "Links" });
	expect(
		await within(links).findByRole("columnheader", { name: /^p_nom/ }),
	).toBeInTheDocument();
});

test("unticking every column the table lists leaves it without them", async () => {
	// Arrange
	await openSplit();
	const grid = await screen.findByRole("grid", { name: "Buses" });
	const header = (name: RegExp) =>
		within(grid).queryByRole("columnheader", { name });
	await waitFor(() => expect(header(/^v_nom/)).toBeInTheDocument());
	await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));

	// Act
	await userEvent.click(
		await screen.findByRole("checkbox", { name: "Show v_nom" }),
	);
	await userEvent.click(screen.getByRole("checkbox", { name: "Show x" }));

	// Assert
	await waitFor(() => expect(header(/^v_nom/)).not.toBeInTheDocument());
	expect(header(/^x/)).not.toBeInTheDocument();
});

test("a column toggled on the table's defaults keeps the outputs the Components grid's choice names", async () => {
	// Arrange
	const key = "conductor.columns.pypsa/buses";
	localStorage.setItem(key, JSON.stringify(["marginal_price"]));
	await openSplit();
	const grid = await screen.findByRole("grid", { name: "Buses" });
	await within(grid).findByRole("columnheader", { name: /^x/ });
	await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));

	// Act
	await userEvent.click(
		await screen.findByRole("checkbox", { name: "Show x" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			within(grid).queryByRole("columnheader", { name: /^x/ }),
		).not.toBeInTheDocument(),
	);
	expect(new Set(JSON.parse(localStorage.getItem(key) ?? "[]"))).toEqual(
		new Set(["v_nom", "marginal_price"]),
	);
});

test("unticking every column the table lists over the Components grid's Results choice leaves the table without them", async () => {
	// Arrange
	const key = "conductor.columns.pypsa/buses";
	localStorage.setItem(key, JSON.stringify(["marginal_price"]));
	await openSplit();
	const grid = await screen.findByRole("grid", { name: "Buses" });
	const header = (name: RegExp) =>
		within(grid).queryByRole("columnheader", { name });
	await waitFor(() => expect(header(/^x/)).toBeInTheDocument());
	await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));

	// Act
	await userEvent.click(
		await screen.findByRole("checkbox", { name: "Show x" }),
	);
	await waitFor(() => expect(header(/^x/)).not.toBeInTheDocument());
	await userEvent.click(screen.getByRole("checkbox", { name: "Show v_nom" }));

	// Assert
	await waitFor(() => expect(header(/^v_nom/)).not.toBeInTheDocument());
	expect(header(/^x/)).not.toBeInTheDocument();
	expect(JSON.parse(localStorage.getItem(key) ?? "")).toEqual([]);
});

test("Columns hides and shows a column", async () => {
	// Arrange
	await openSplit();
	const grid = await screen.findByRole("grid", { name: "Buses" });
	const vNom = () =>
		within(grid).queryByRole("columnheader", { name: /^v_nom/ });
	await waitFor(() => expect(vNom()).toBeInTheDocument());

	// Act
	await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));
	await userEvent.click(
		await screen.findByRole("checkbox", { name: "Show v_nom" }),
	);

	// Assert
	await waitFor(() => expect(vNom()).not.toBeInTheDocument());

	// Act
	await userEvent.click(screen.getByRole("checkbox", { name: "Show v_nom" }));

	// Assert
	await waitFor(() => expect(vNom()).toBeInTheDocument());
});

test("a load clicked again after switching tabs by hand scrolls the Loads tab, not the one shown", async () => {
	// Arrange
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

	// Act
	click("markers", marker());

	// Assert
	expect(tab(/^Loads/)).toHaveAttribute("aria-pressed", "true");
	const load = await row("Loads", "Capital");
	const top = Number(/translateY\((\d+)/.exec(load.style.transform)?.[1]);
	expect(top).toBeGreaterThan(0);
	await waitFor(() => expect(scrolled.at(-1)).toBeGreaterThanOrEqual(top));
});

test("a reveal waiting for its tab's rows is dropped when Back clears the selection", async () => {
	// Arrange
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

	// Act
	await act(async () => router.history.back());
	await waitFor(() => expect(router.state.location.search).toEqual({}));
	release();

	// Assert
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
	// Arrange
	const { router } = await openMap();
	await showNorthInTable();

	// Act
	click("buses", named("buses", "North"));

	// Assert
	expect(await row("Buses", "North")).toHaveAttribute("aria-selected", "true");
	expect(chipOf().getByText("North bus")).toBeInTheDocument();

	// Act
	click("buses", named("buses", "Capital"));

	// Assert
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
	// Arrange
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

	// Act
	await userEvent.click(tab(/^Lines/));
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

	// Assert
	expect(screen.queryByText("n-c")).not.toBeInTheDocument();
	release();
	expect(await row("Lines", "n-c")).toBeInTheDocument();
});

test("Clear from the keyboard leaves focus on the map", async () => {
	// Arrange
	await openMap();
	await showNorthInTable();
	chipOf().getByRole("button", { name: "Clear filter" }).focus();

	// Act
	await userEvent.keyboard("{Enter}");

	// Assert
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
	// Act
	await openMap();

	// Assert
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
	// Arrange
	await openMap();
	await showNorthInTable();

	// Act
	click("branch-hits", named("branches", "n-c"));

	// Assert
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
	// Arrange
	await openSplit(`${NETWORK}/map?selected=generators/wind`);

	// Act
	await userEvent.click(tab(/^Loads/));

	// Assert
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
	// Arrange
	let current = "v2";
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				name: String(params.name),
				version_id: current,
				framework: "pypsa",
			}),
		),
		...mapHandlers(({ request }) => {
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

	// Act
	current = "v3";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByText("North bus")).not.toBeInTheDocument(),
	);
	expect(tab(/^Buses/)).toHaveTextContent("Buses2");
	expect(fadeOf("buses", "Capital")).toBe(1);
});

test("the chip holds a long bus name in full for assistive technology", async () => {
	// Arrange
	await openMap();

	// Act
	await showNorthInTable();

	// Assert
	expect(chipOf().getByTitle("North bus")).toBeInTheDocument();
});

test("an empty tab under the filter keeps its headers with Add a load under them", async () => {
	// Arrange
	await openMap();
	await showNorthInTable();

	// Act
	await userEvent.click(tab(/^Loads/));

	// Assert
	const table = within(screen.getByRole("region", { name: "Component table" }));
	expect(
		await table.findByRole("columnheader", { name: /^name/ }),
	).toBeVisible();
	expect(
		await table.findByRole("button", { name: "Add a load" }),
	).toBeVisible();
	expect(table.queryByText(/^No /)).toBeNull();
});

test("an empty tab on an earlier version shows no empty message", async () => {
	// Arrange
	await openMap(`${NETWORK}/versions/v1/map`);
	await showNorthInTable();

	// Act
	await userEvent.click(tab(/^Loads/));

	// Assert
	const table = within(screen.getByRole("region", { name: "Component table" }));
	expect(
		await table.findByRole("columnheader", { name: /^name/ }),
	).toBeVisible();
	expect(table.queryByText(/^No /)).toBeNull();
});

test("Select bus outside the filter clears it", async () => {
	// Arrange
	await openMap();
	await showNorthInTable();
	rightClick("buses", named("buses", "Capital"));

	// Act
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Select bus",
		}),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByText("North bus")).not.toBeInTheDocument(),
	);
	expect(fadeOf("buses", "Capital")).toBe(1);
});

test("Back to a selection outside the filter clears it", async () => {
	// Arrange
	const { router } = await openMap();
	click("buses", named("buses", "Capital"));
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ selected: "buses/Capital" }),
	);
	await act(async () => useInspector.getState().close());
	await showNorthInTable();
	click("buses", named("buses", "North"));
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ selected: "buses/North" }),
	);
	expect(chipOf().getByText("North bus")).toBeInTheDocument();

	// Act
	await act(async () => router.history.back());

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ selected: "buses/Capital" }),
	);
	expect(screen.queryByText("North bus")).not.toBeInTheDocument();
});

test("a filter dropped with its bus does not come back with it", async () => {
	// Arrange
	let current = "v2";
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				name: String(params.name),
				version_id: current,
				framework: "pypsa",
			}),
		),
		...mapHandlers(({ request }) => {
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
		await act(async () =>
			queryClient.invalidateQueries({
				queryKey: getGetNetworkQueryKey("gb", "zonal"),
			}),
		);
	};

	// Act
	await moveTo("v3");
	await waitFor(() => expect(tab(/^Buses/)).toHaveTextContent("Buses2"));
	await moveTo("v4");

	// Assert
	await waitFor(() => expect(tab(/^Buses/)).toHaveTextContent("Buses3"));
	expect(screen.queryByText("North bus")).not.toBeInTheDocument();
	expect(fadeOf("buses", "Capital")).toBe(1);
});

test("under a filter, changing tabs leaves the drawn map as it is", async () => {
	// Arrange
	await openMap();
	await showNorthInTable();
	const busesSource = () =>
		(mapDouble.sources.get("buses") as unknown as { data: unknown }).data;
	const before = busesSource();

	// Act
	await userEvent.click(tab(/^Generators/));

	// Assert
	expect(busesSource()).toBe(before);
});

test("closing the table keeps the filter's chip in the strip", async () => {
	// Arrange
	await openMap();
	await showNorthInTable();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Close table" }));

	// Assert
	expect(
		chipOf().getByRole("button", { name: "Clear filter" }),
	).toBeInTheDocument();
});

test("Back from one version to another in Split lands the scroll on the earlier version's table", async () => {
	// Arrange
	const { router } = await openSplit(
		`${NETWORK}/versions/v1/map?selected=buses/South`,
	);
	expect(await row("Buses", "South")).toHaveAttribute("aria-selected", "true");
	await act(async () =>
		router.navigate({
			href: `${NETWORK}/versions/v3/map?selected=buses/North`,
		}),
	);
	await waitFor(() =>
		expect(listed.map((url) => url.searchParams.get("version"))).toContain(
			"v3",
		),
	);
	expect(await row("Buses", "North")).toHaveAttribute("aria-selected", "true");
	const outgoing = screen.getByRole("region", { name: "Component table" });
	watchScroll();

	// Act
	await act(async () => router.history.back());

	// Assert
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
	// Arrange
	const { router } = await openMap();
	await userEvent.click(tab(/^Loads/));
	await screen.findByRole("grid", { name: "Loads" });
	await userEvent.click(screen.getByRole("button", { name: "Map" }));
	rightClick("buses", named("buses", "South"));

	// Act
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Show in table",
		}),
	);

	// Assert
	await waitFor(() =>
		expect(tab(/^Buses/)).toHaveAttribute("aria-pressed", "true"),
	);
	expect(await row("Buses", "South")).toHaveAttribute("aria-selected", "true");
	expect(router.state.location.search).toEqual({ selected: "buses/South" });
	expect(screen.getAllByText("South bus")).toHaveLength(2);
});

describe("the draft", () => {
	const RENAME_NORTH = {
		op: "update",
		type: "buses",
		name: "North",
		patch: { name: "North2" },
		before: { name: "North" },
	} as const;

	const seed = (entries: unknown[]) =>
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
			baseVersion: "v2",
			entries,
			series: {},
		});

	const cell = findCellOf;

	test("the Split table shows a drafted value, marked as changed", async () => {
		// Arrange
		seed([
			{
				op: "update",
				type: "lines",
				name: "n-c",
				patch: { s_nom: 700 },
				before: { s_nom: 1490.4 },
			},
		]);
		await openSplit();

		// Act
		await userEvent.click(tab(/^Lines/));

		// Assert
		const power = await cell("n-c", "s_nom");
		await waitFor(() => expect(power).toHaveTextContent("700"));
		expect(power.querySelector("[data-drafted]")).not.toBeNull();
		expect(
			(await cell("l00", "s_nom")).querySelector("[data-drafted]"),
		).toBeNull();
	});

	test("a value edited in the Split table is written to the draft and marked", async () => {
		// Arrange
		await openSplit();
		await userEvent.click(tab(/^Lines/));
		await userEvent.dblClick(await cell("n-c", "s_nom"));
		const input = await screen.findByRole("textbox", { name: /of n-c$/ });
		await userEvent.clear(input);

		// Act
		await userEvent.type(input, "900{Enter}");

		// Assert
		await act(async () => draftsSettled());
		expect(
			await storedInIndexedDb(
				"conductor",
				DRAFT_STORE,
				draftKey("gb", "zonal"),
			),
		).toMatchObject({
			baseVersion: "v2",
			entries: [
				{ op: "update", type: "lines", name: "n-c", patch: { s_nom: 900 } },
			],
		});
		const power = await cell("n-c", "s_nom");
		await waitFor(() => expect(power).toHaveTextContent("900"));
		expect(power.querySelector("[data-drafted]")).not.toBeNull();
	});

	test("a cell's menu names the type in its disabled Delete", async () => {
		// Arrange
		await openSplit();
		await userEvent.click(tab(/^Lines/));
		const power = await cell("n-c", "s_nom");

		// Act
		await userEvent.pointer({ keys: "[MouseRight]", target: power });

		// Assert
		const item = within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Delete 1 line",
		});
		expect(item).toHaveAttribute("aria-disabled", "true");
	});

	test("a draft on a version the network has moved past is not edited in the table", async () => {
		// Arrange
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
			baseVersion: "v1",
			entries: [
				{
					op: "update",
					type: "lines",
					name: "l00",
					patch: { s_nom: 5 },
					before: {},
				},
			],
			series: {},
		});
		await openSplit();
		await screen.findByRole("region", { name: "Draft behind" });
		await userEvent.click(tab(/^Lines/));
		const power = await cell("n-c", "s_nom");

		// Act
		await userEvent.dblClick(power);

		// Assert
		expect(screen.queryByRole("textbox")).toBeNull();
		expect(screen.queryByRole("button", { name: /^Add an? / })).toBeNull();
	});

	test("a value edited in Full view is saved from its bar", async () => {
		// Arrange
		await openSplit();
		await userEvent.click(screen.getByRole("button", { name: "Full view" }));
		const dialog = screen.getByRole("dialog", { name: "Map, full view" });
		// jsdom applies no Tailwind, and AG Grid places a popup against a positioned parent.
		dialog.style.position = "fixed";
		await userEvent.click(tab(/^Lines/));
		await userEvent.dblClick(await cell("n-c", "s_nom"));
		const input = await screen.findByRole("textbox", { name: /of n-c$/ });
		await userEvent.clear(input);
		await userEvent.type(input, "900{Enter}");
		await act(async () => draftsSettled());

		// Act
		await userEvent.click(
			await within(dialog).findByRole("button", { name: "Save version" }),
		);

		// Assert
		expect(
			await screen.findByRole("dialog", { name: "Save a new version" }),
		).toBeVisible();
	});

	test("a reference cell's names open inside Full view", async () => {
		// Arrange
		serveNetwork({
			fields: {
				...FIELDS,
				generators: [
					{
						...field("bus", { value_type: "string" }),
						references: {
							kind: "component",
							component_types: ["Bus"],
							type_from_field: null,
							component_type: null,
							strength: null,
							also_catalogue: false,
						},
					},
					...(FIELDS.generators ?? []),
				],
			},
			rows: ROWS,
			ports: PORTS,
		});
		await openSplit();
		await userEvent.click(screen.getByRole("button", { name: "Full view" }));
		const dialog = screen.getByRole("dialog", { name: "Map, full view" });
		// jsdom applies no Tailwind, and AG Grid places a popup against a positioned parent.
		dialog.style.position = "fixed";
		await userEvent.click(tab(/^Generators/));

		// Act
		await userEvent.dblClick(await cell("wind", "bus"));

		// Assert
		expect(dialog).toContainElement(await screen.findByRole("listbox"));
	});

	test("an editor open when the network moves to a newer version is closed", async () => {
		// Arrange
		let current = "v2";
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		onTestFinished(() => release());
		server.use(
			getGetNetworkMockHandler(({ params }) =>
				getGetNetworkResponseMock({
					name: String(params.name),
					version_id: current,
					framework: "pypsa",
				}),
			),
			http.get(
				"*/projects/:project/networks/:name/components\\:columns",
				async ({ request }) => {
					const url = new URL(request.url);
					const version = url.searchParams.get("version");
					if (version === "v3") await held;
					return HttpResponse.json({
						...buildColumnsBody(MAP, url),
						version_id: version ?? "v2",
					});
				},
			),
		);
		const { queryClient } = await openSplit();
		await userEvent.click(tab(/^Lines/));
		await userEvent.dblClick(await cell("n-c", "s_nom"));
		await screen.findByRole("textbox", { name: /of n-c$/ });

		// Act
		current = "v3";
		await act(async () =>
			queryClient.invalidateQueries({
				queryKey: getGetNetworkQueryKey("gb", "zonal"),
			}),
		);

		// Assert
		await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
	});

	const openFull = async () => {
		await userEvent.click(screen.getByRole("button", { name: "Full view" }));
		const dialog = screen.getByRole("dialog", { name: "Map, full view" });
		// jsdom applies no Tailwind, and AG Grid places a popup against a positioned parent.
		dialog.style.position = "fixed";
		return dialog;
	};

	const editPower = async (value: string) => {
		await userEvent.click(tab(/^Lines/));
		await userEvent.dblClick(await cell("n-c", "s_nom"));
		const input = await screen.findByRole("textbox", { name: /of n-c$/ });
		await userEvent.clear(input);
		await userEvent.type(input, `${value}{Enter}`);
		await act(async () => draftsSettled());
	};

	test("⌘S in Full view opens Save a new version", async () => {
		// Arrange
		seed([
			{
				op: "update",
				type: "lines",
				name: "n-c",
				patch: { s_nom: 700 },
				before: { s_nom: 1490.4 },
			},
		]);
		await openSplit();
		const dialog = await openFull();
		await within(dialog).findByRole("button", { name: "Save version" });

		// Act
		await userEvent.keyboard("{Control>}s{/Control}");

		// Assert
		expect(
			await screen.findByRole("dialog", { name: "Save a new version" }),
		).toBeVisible();
	});

	test("⌘Z in Full view undoes an edit", async () => {
		// Arrange
		await openSplit();
		await openFull();
		await editPower("900");

		// Act
		await userEvent.keyboard("{Control>}z{/Control}");

		// Assert
		await waitFor(async () =>
			expect(
				(await cell("n-c", "s_nom")).querySelector("[data-drafted]"),
			).toBeNull(),
		);
	});

	test("Undo in Full view's bar hands focus to Full view's version chip", async () => {
		// Arrange
		await openSplit();
		const dialog = await openFull();
		await editPower("900");
		(
			await within(dialog).findByRole("button", { name: "Undo last edit" })
		).focus();

		// Act
		await userEvent.keyboard("{Enter}");

		// Assert
		await waitFor(() =>
			expect(
				within(dialog).queryByRole("button", { name: "Undo last edit" }),
			).toBeNull(),
		);
		expect(document.activeElement).toBe(dialog.querySelector("#version-chip"));
	});

	test("a stale draft in Full view shows the stale band with Discard and Re-apply", async () => {
		// Arrange
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
			baseVersion: "v1",
			entries: [
				{
					op: "update",
					type: "lines",
					name: "l00",
					patch: { s_nom: 5 },
					before: {},
				},
			],
			series: {},
		});
		await openSplit();

		// Act
		const dialog = await openFull();

		// Assert
		const band = await within(dialog).findByRole("region", {
			name: "Draft behind",
		});
		expect(within(band).getByRole("button", { name: "Discard" })).toBeVisible();
		expect(
			within(band).getByRole("button", { name: /^Move changes to/ }),
		).toBeVisible();
	});

	test("Escape in Full view with the solver log open closes only the log", async () => {
		// Arrange
		const run = getGetRunResponseMock({
			id: "r1",
			status: "succeeded",
			method: "optimize",
			started_at: new Date().toISOString(),
			network: { project: "gb", name: "zonal", version_id: "v2" },
		});
		server.use(
			getListRunsMockHandler({ items: [run], total: 1, limit: 1, offset: 0 }),
		);
		await openSplit();
		const dialog = await openFull();
		await userEvent.click(
			await within(dialog).findByTitle("Show the solver log"),
		);
		await screen.findByRole("region", { name: "Solver logs" });

		// Act
		await userEvent.keyboard("{Escape}");

		// Assert
		await waitFor(() =>
			expect(screen.queryByRole("region", { name: "Solver logs" })).toBeNull(),
		);
		expect(screen.getByRole("dialog", { name: "Map, full view" })).toBe(dialog);
	});

	test("the cell menu's type noun follows the locale", async () => {
		// Arrange
		await openSplit();
		await userEvent.click(tab(/^Lines/));
		const power = await cell("n-c", "s_nom");
		onTestFinished(() => {
			i18n.activate("en-GB");
		});
		// Lingui's message id; a macro here would put this test in the catalogue.
		const id = createHash("sha256")
			.update("line\u001Fa single component of a type, inside a sentence")
			.digest("base64")
			.slice(0, 6);

		// Act
		act(() => {
			i18n.loadAndActivate({ locale: "fr-FR", messages: { [id]: "ligne" } });
		});
		await userEvent.pointer({ keys: "[MouseRight]", target: power });

		// Assert
		expect(
			within(await screen.findByRole("menu")).getByRole("menuitem", {
				name: /ligne$/,
			}),
		).toBeVisible();
	});

	test("an unfiltered table shows a row added in the draft, whose name flies the map to its bus and whose right-click menu opens it view only", async () => {
		// Arrange
		seed([
			{
				op: "create",
				type: "generators",
				name: "G9",
				body: { bus: "North", p_nom: 50 },
			},
		]);
		const { router } = await openSplit();
		await userEvent.click(tab(/^Generators/));
		const added = await row("Generators", /^G9/);

		// Act
		await userEvent.click(within(added).getByRole("button", { name: "G9" }));

		// Assert
		expect(added.querySelector("[data-drafted]")).not.toBeNull();
		expect(mapDouble.ref.fitBounds).toHaveBeenCalledExactlyOnceWith(
			[
				[10, 54],
				[10, 54],
			],
			expect.anything(),
		);
		expect(tab(/^Generators/)).toHaveTextContent("Generators2");

		// Act
		const menu = await rightClickName(added);
		expect(menu.queryByRole("menuitem", { name: "Edit…" })).toBeNull();
		await userEvent.click(
			menu.getByRole("menuitem", { name: "Open in inspector" }),
		);

		// Assert
		const panel = within(
			await screen.findByRole("complementary", { name: "G9" }),
		);
		expect(router.state.location.search).toEqual({
			selected: "generators/G9",
		});
		expect(
			await panel.findByText("Added in the draft; edit it in Components"),
		).toBeVisible();
		expect(panel.queryByRole("button", { name: "Edit" })).toBeNull();
	});

	const CREATED_G9 = {
		op: "create",
		type: "generators",
		name: "G9",
		id: "c9",
		body: { bus: "North", p_nom: 50 },
	};

	test("a link to a row the draft adds selects that row", async () => {
		// Arrange
		seed([CREATED_G9]);

		// Act
		await openSplit(`${NETWORK}/map?selected=generators%2FG9`);

		// Assert
		expect(await row("Generators", /^G9/)).toHaveAttribute(
			"aria-selected",
			"true",
		);
	});

	test("a link to a row the draft adds below the table's rows scrolls to it", async () => {
		// Arrange
		seed(
			Array.from({ length: 20 }, (_, at) => ({
				...CREATED_G9,
				name: `G${10 + at}`,
				id: `c${10 + at}`,
			})),
		);
		const scrolled = watchScroll();

		// Act
		await openSplit(`${NETWORK}/map?selected=generators%2FG29`);

		// Assert
		expect(await row("Generators", /^G29/)).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await waitFor(() => expect(scrolled.at(-1)).toBeGreaterThan(0));
	});

	test("a click on the name of a row the draft adds selects that row", async () => {
		// Arrange
		seed([CREATED_G9]);
		await openSplit();
		await userEvent.click(tab(/^Generators/));
		const added = await row("Generators", /^G9/);

		// Act
		await userEvent.click(within(added).getByRole("button", { name: "G9" }));

		// Assert
		await waitFor(() => expect(added).toHaveAttribute("aria-selected", "true"));
	});

	test("a bus filter shows the rows at that bus with their draft values, added rows among them", async () => {
		// Arrange
		seed([
			{
				op: "update",
				type: "generators",
				name: "wind",
				patch: { p_nom: 120 },
				before: { p_nom: 100 },
			},
			{
				op: "create",
				type: "generators",
				name: "G9",
				body: { bus: "North", p_nom: 50 },
			},
		]);
		await openMap();
		rightClick("buses", named("buses", "North"));
		await userEvent.click(
			within(await screen.findByRole("menu")).getByRole("menuitem", {
				name: "Show in table",
			}),
		);

		// Act
		await userEvent.click(tab(/^Generators/));

		// Assert
		await waitFor(async () =>
			expect(await cell("wind", "p_nom")).toHaveTextContent("120"),
		);
		expect(tab(/^Generators/)).toHaveTextContent("Generators2");
		expect(await row("Generators", /^G9/)).toBeInTheDocument();
	});

	test("a row the draft renames shows its draft name, marked, and flies and selects by its saved name", async () => {
		// Arrange
		seed([
			{
				op: "update",
				type: "lines",
				name: "n-c",
				patch: { name: "n-c2" },
				before: { name: "n-c" },
			},
		]);
		const { router } = await openSplit();
		await userEvent.click(tab(/^Lines/));
		const renamed = await row("Lines", /^n-c2/);

		// Act
		await userEvent.click(
			within(renamed).getByRole("button", { name: "n-c2" }),
		);

		// Assert
		expect(renamed.querySelector("[data-drafted]")).not.toBeNull();
		expect(mapDouble.ref.fitBounds).toHaveBeenCalledExactlyOnceWith(
			[
				[10, 51],
				[11, 54],
			],
			expect.anything(),
		);
		expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
		expect(renamed).toHaveAttribute("aria-selected", "true");
	});

	test("a row added in the draft and struck by a cascade neither flies nor shows under a bus filter", async () => {
		// Arrange
		seed([
			{
				op: "create",
				type: "generators",
				name: "G9",
				body: { bus: "North", carrier: "wind", p_nom: 50 },
			},
			{
				op: "delete",
				type: "carriers",
				name: "wind",
				cascade: true,
				referrers: [{ type: "generators", name: "G9" }],
			},
		]);
		await openSplit();
		await userEvent.click(tab(/^Generators/));
		const struck = await row("Generators", /^G9/);

		// Act
		await userEvent.click(within(struck).getByText("G9"));

		// Assert
		expect(within(struck).getByText("G9")).toHaveClass("line-through");
		expect(within(struck).getByText("Added in your draft")).toBeInTheDocument();
		expect(within(struck).queryByRole("button", { name: "G9" })).toBeNull();
		expect(mapDouble.ref.fitBounds).not.toHaveBeenCalled();

		// Act
		rightClick("buses", named("buses", "North"));
		await userEvent.click(
			within(await screen.findByRole("menu")).getByRole("menuitem", {
				name: "Show in table",
			}),
		);
		await userEvent.click(tab(/^Generators/));

		// Assert
		await row("Generators", /^wind/);
		expect(
			within(screen.getByRole("grid", { name: "Generators" })).queryByText(
				"G9",
			),
		).toBeNull();
	});

	test("a renamed row's right-click menu opens the row by its saved name, in its form under its draft name", async () => {
		// Arrange
		seed([
			{
				op: "update",
				type: "lines",
				name: "n-c",
				patch: { name: "n-c2" },
				before: { name: "n-c" },
			},
		]);
		const { router } = await openSplit();
		await userEvent.click(tab(/^Lines/));
		const renamed = await row("Lines", /^n-c2/);

		// Act
		await userEvent.click(
			(await rightClickName(renamed)).getByRole("menuitem", { name: "Edit…" }),
		);

		// Assert
		expect(await screen.findByRole("form", { name: "n-c2" })).toBeVisible();
		expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
	});

	test("a row deleted in the draft shows the deleted marker", async () => {
		// Arrange
		seed([
			{
				op: "delete",
				type: "lines",
				name: "n-c",
				cascade: false,
				referrers: [],
			},
		]);
		await openSplit();

		// Act
		await userEvent.click(tab(/^Lines/));

		// Assert
		const deleted = await row("Lines", "n-c");
		await waitFor(() =>
			expect(within(deleted).getByText("n-c")).toHaveClass("line-through"),
		);
		expect(within(await row("Lines", "l00")).getByText("l00")).not.toHaveClass(
			"line-through",
		);
	});

	test("an earlier version's table shows no draft", async () => {
		// Arrange
		seed([
			{
				op: "update",
				type: "lines",
				name: "n-c",
				patch: { s_nom: 700 },
				before: { s_nom: 1490.4 },
			},
		]);
		// Read already, as after a visit to the latest version.
		await loadDraft("gb", "zonal");
		await openSplit(`${NETWORK}/versions/v1/map`);

		// Act
		await userEvent.click(tab(/^Lines/));

		// Assert
		const power = await cell("n-c", "s_nom");
		expect(power).toHaveTextContent("1,490.4");
		expect(power.querySelector("[data-drafted]")).toBeNull();
	});

	test("the Split table ends in Add a row, which adds a row to the draft and focuses its name", async () => {
		// Arrange
		await openSplit();
		await userEvent.click(tab(/^Generators/));
		await cell("wind", "name");

		// Act
		await userEvent.click(screen.getByRole("button", { name: /^Add an? / }));

		// Assert
		await act(async () => draftsSettled());
		expect(
			await storedInIndexedDb(
				"conductor",
				DRAFT_STORE,
				draftKey("gb", "zonal"),
			),
		).toMatchObject({
			entries: [{ op: "create", type: "generators", name: "New generator 1" }],
		});
		await waitFor(async () =>
			expect(await cell("New generator 1", "name")).toHaveFocus(),
		);
	});

	test("the toolbar's Add adds a row, whose name the grid then renames", async () => {
		// Arrange
		await openSplit();
		await userEvent.click(tab(/^Generators/));
		await cell("wind", "name");
		await userEvent.click(
			screen.getByRole("button", { name: "Add generator" }),
		);
		await userEvent.dblClick(await cell("New generator 1", "name"));
		const editor = await screen.findByRole("textbox", { name: "Name" });

		// Act
		await userEvent.clear(editor);
		await userEvent.type(editor, "Coast{Enter}");

		// Assert
		expect(await cell("Coast", "name")).toBeInTheDocument();
		await act(async () => draftsSettled());
		expect(
			JSON.stringify(
				await storedInIndexedDb(
					"conductor",
					DRAFT_STORE,
					draftKey("gb", "zonal"),
				),
			),
		).toContain('"Coast"');
	});

	test("Add a row under a bus filter clears the filter so the new row shows", async () => {
		// Arrange
		await openMap();
		rightClick("buses", named("buses", "North"));
		await userEvent.click(
			within(await screen.findByRole("menu")).getByRole("menuitem", {
				name: "Show in table",
			}),
		);
		await userEvent.click(tab(/^Generators/));
		await cell("wind", "name");
		expect(chipOf().getByText("North bus")).toBeInTheDocument();

		// Act
		await userEvent.click(screen.getByRole("button", { name: /^Add an? / }));

		// Assert
		expect(await cell("New generator 1", "name")).toBeInTheDocument();
		expect(screen.queryByText("North bus")).toBeNull();
		await waitFor(async () =>
			expect(await cell("New generator 1", "name")).toHaveFocus(),
		);
	});

	test("an earlier version's table has no Add a row", async () => {
		// Arrange
		await openSplit(`${NETWORK}/versions/v1/map`);

		// Act
		await userEvent.click(tab(/^Generators/));
		await cell("wind", "name");

		// Assert
		expect(screen.queryByRole("button", { name: /^Add an? / })).toBeNull();
	});

	test("an earlier version's table edits nothing", async () => {
		// Arrange
		await openSplit(`${NETWORK}/versions/v1/map`);
		await userEvent.click(tab(/^Lines/));
		const power = await cell("n-c", "s_nom");

		// Act
		await userEvent.dblClick(power);

		// Assert
		expect(screen.queryByRole("textbox")).toBeNull();
	});

	test("a reader's table edits nothing", async () => {
		// Arrange
		holdElsewhere("conductor.draft/gb/zonal");
		await openSplit();
		await screen.findByText("Editing in another tab");
		await userEvent.click(tab(/^Lines/));
		const power = await cell("n-c", "s_nom");

		// Act
		await userEvent.dblClick(power);

		// Assert
		expect(screen.queryByRole("textbox")).toBeNull();
	});

	test("a port the draft alone sets gets a column, under a bus filter too", async () => {
		// Arrange
		seed([
			{
				op: "update",
				type: "links",
				name: "hvdc",
				patch: { bus3: "Capital" },
				before: { bus3: null },
			},
		]);
		server.use(
			...mapHandlers(
				networkMap({
					buses: [
						{ name: "North", x: 10, y: 54 },
						{ name: "South", x: 11.5, y: 48 },
					],
					links: [{ name: "hvdc", bus0: "North", bus1: "South" }],
				}),
			),
		);
		await openMap();
		rightClick("buses", named("buses", "North"));
		await userEvent.click(
			within(await screen.findByRole("menu")).getByRole("menuitem", {
				name: "Show in table",
			}),
		);

		// Act
		await userEvent.click(tab(/^Links/));

		// Assert
		const port = await cell("hvdc", "bus3");
		expect(port).toHaveTextContent("Capital");
		expect(port.querySelector("[data-drafted]")).not.toBeNull();
	});

	test("a failed read of the framework's types offers Try again, after which a saved reference shows the draft's rename", async () => {
		// Arrange
		serveNetwork({
			fields: {
				...FIELDS,
				generators: [
					field("bus", {
						value_type: "string",
						references: {
							kind: "component",
							component_types: ["Bus"],
							type_from_field: null,
							component_type: null,
							strength: "required",
							also_catalogue: false,
						},
					}),
					...(FIELDS.generators ?? []),
				],
			},
			rows: ROWS,
			ports: PORTS,
		});
		let failing = true;
		let asked = false;
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		onTestFinished(release);
		server.use(
			getListFrameworkComponentTypesMockHandler(async () => {
				asked = true;
				await held;
				if (failing)
					throw HttpResponse.json(
						{ type: "about:blank", title: "Boom", status: 500 },
						{ status: 500 },
					);
				return { items: PYPSA };
			}),
		);
		// The map waits for the framework's types to draw a draft that renames, so the
		// rename is drafted once it is drawn, while the read is held.
		await openSplit();
		await userEvent.click(tab(/^Generators/));
		await waitFor(() => expect(asked).toBe(true));
		act(() => {
			writeDraft("gb", "zonal", { baseVersion: "v2", entries: [RENAME_NORTH] });
		});
		release();
		const retry = await screen.findByRole("button", { name: "Try again" });
		failing = false;

		// Act
		await userEvent.click(retry);

		// Assert
		await waitFor(async () =>
			expect(await cell("wind", "bus")).toHaveTextContent("North2"),
		);
	});

	test("a saved reference shows the draft's rename from its first draw, the rows waiting for the framework's types", async () => {
		// Arrange
		serveNetwork({
			fields: {
				...FIELDS,
				generators: [
					field("bus", {
						value_type: "string",
						references: {
							kind: "component",
							component_types: ["Bus"],
							type_from_field: null,
							component_type: null,
							strength: "required",
							also_catalogue: false,
						},
					}),
					...(FIELDS.generators ?? []),
				],
			},
			rows: ROWS,
			ports: PORTS,
		});
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let asked = false;
		server.use(
			getListFrameworkComponentTypesMockHandler(async () => {
				asked = true;
				await held;
				return { items: PYPSA };
			}),
		);
		await openSplit();
		await userEvent.click(tab(/^Generators/));
		await waitFor(() => expect(asked).toBe(true));
		act(() => {
			writeDraft("gb", "zonal", { baseVersion: "v2", entries: [RENAME_NORTH] });
		});
		await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));

		// Assert
		expect(
			screen.queryByTestId(gridTestId.cell("wind", "bus")),
		).not.toBeInTheDocument();

		// Act
		release();

		// Assert
		await waitFor(async () =>
			expect(await cell("wind", "bus")).toHaveTextContent("North2"),
		);
	});
});

test("an earlier version's table shows its rows when the framework's types cannot be read", async () => {
	// Arrange
	server.use(
		getListFrameworkComponentTypesMockHandler(() => {
			throw HttpResponse.json(
				{ type: "about:blank", title: "Boom", status: 500 },
				{ status: 500 },
			);
		}),
	);
	await openSplit(`${NETWORK}/versions/v1/map`);

	// Act
	await userEvent.click(tab(/^Lines/));

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("n-c", "s_nom")),
	).toBeVisible();
	expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("a throw in the map's drawing stays in the map, and the table still works", async () => {
	// Arrange
	drawing.broken = true;
	onTestFinished(() => {
		drawing.broken = false;
	});

	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/map` });

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"The map could not be drawn",
	);
	await userEvent.click(tab(/^Buses/));
	expect(await screen.findByRole("grid", { name: "Buses" })).toBeVisible();
});

// Usage events

const toggles = (track: ReturnType<typeof startUserpilot>) =>
	track.mock.calls.filter(([event]) => event === "panel_toggled");

test("the Map | Split switch sends panel_toggled for the map's table", async () => {
	// Arrange
	const track = startUserpilot();
	await openMap();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Split" }));
	await screen.findByRole("grid", { name: "Buses" });
	await userEvent.click(screen.getByRole("button", { name: "Map" }));

	// Assert
	expect(toggles(track)).toEqual([
		["panel_toggled", { panel: "map_table", open: "yes" }],
		["panel_toggled", { panel: "map_table", open: "no" }],
	]);
});

test("the table's Close table and Show table send panel_toggled", async () => {
	// Arrange
	const track = startUserpilot();
	await openSplit();
	await screen.findByRole("grid", { name: "Buses" });
	track.mockClear();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Close table" }));
	await userEvent.click(screen.getByRole("button", { name: "Show table" }));

	// Assert
	expect(toggles(track)).toEqual([
		["panel_toggled", { panel: "map_table", open: "no" }],
		["panel_toggled", { panel: "map_table", open: "yes" }],
	]);
});

test("Show in table sends map_filtered", async () => {
	// Arrange
	const track = startUserpilot();
	await openMap();
	rightClick("buses", named("buses", "North"));

	// Act
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Show in table",
		}),
	);

	// Assert
	expect(await screen.findByRole("grid", { name: "Buses" })).toBeVisible();
	expect(
		track.mock.calls.filter(([event]) => event === "map_filtered"),
	).toEqual([["map_filtered"]]);
	expect(toggles(track)).toEqual([]);
});
