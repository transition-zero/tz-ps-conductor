import type { QueryClient } from "@tanstack/react-query";
import { getListComponentsQueryKey } from "@tz-ps-conductor/sdk/generated/components/components";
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
import { HttpResponse, http } from "msw";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	loadDraft,
	updateDraft,
	writeDraft,
} from "@/features/drafts/store";
import { useInspector } from "@/features/inspector/use-inspector";
import { HOVER_OPACITY } from "@/features/map/constants";
import { ABOVE_BUBBLES } from "@/features/map/map-hits";
import { networkMapQueryOptions } from "@/features/map/map-reads";
import { useMapLayout } from "@/features/map/use-map-layout";
import { PYPSA } from "@/test/components";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
import {
	click,
	type DrawnFeature,
	features,
	fireMapEvent,
	mapDouble,
	named,
	rightClick,
	under,
} from "@/test/maplibre";
import {
	field,
	mapHandlers,
	NETWORK,
	networkMap,
	openMap,
	serveMap,
	serveNetwork,
} from "@/test/network-map";
import { overviewReads } from "@/test/overview-reads";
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
import { anotherTab, holdElsewhere } from "@/test/web-locks";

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
		field("bus0", {
			display_name: "Bus 0",
			required: true,
			group: "basics",
		}),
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
		{
			component_type: "Bus",
			name: "North",
			v_nom: 380,
			x: 10,
			marginal_price: 42,
		},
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

beforeEach(() => {
	listed = serveNetwork({ fields: FIELDS, rows: ROWS });
	overviewReads();
	serveMap(SMALL);
});

function underAll(hits: [string, DrawnFeature | undefined][]) {
	mapDouble.ref.queryRenderedFeatures.mockImplementation((_, options) =>
		hits
			.filter(
				([layer, feature]) =>
					feature !== undefined &&
					(options as { layers: string[] }).layers.includes(layer),
			)
			.map(([layer, feature]) => ({ ...feature, layer: { id: layer } })),
	);
}

function clickAt() {
	act(() => {
		fireMapEvent("onClick", { point: { x: 200, y: 200 }, features: [] });
	});
}

const mapKeyAt = (version: string) =>
	networkMapQueryOptions("gb", "zonal", version).queryKey;
const linesKeyAt = (version: string) =>
	getListComponentsQueryKey("gb", "zonal", "lines", { version });

async function settle() {
	await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
	act(() => fireMapEvent("onIdle", {}));
}

// The inspector follows a new version only at the map's idle after it draws that
// version, so an idle fired before the map's read lands leaves the inspector behind.
async function settleAt(queryClient: QueryClient, version: string) {
	await waitFor(() =>
		expect(queryClient.getQueryData(mapKeyAt(version))).toBeDefined(),
	);
	await settle();
}

// The panel is named for its component in view mode, and "Edit <name>" in the form.
const inspector = (name: string) =>
	screen.findByRole("complementary", {
		name: new RegExp(
			`^(Edit )?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
		),
	});

// The read-only view shows first, while the rows and series load.
const editor = (name: string) =>
	screen.findByRole("complementary", { name: `Edit ${name}` });

const openEarlier = () => {
	serveMap({ ...SMALL, version_id: "v1" });
	return openMap(`${NETWORK}/versions/v1/map`);
};

test("clicking a bus opens its inspector: its attributes grouped, each with its PyPSA name", async () => {
	// Arrange
	const { router } = await openMap();

	// Act
	click("buses", named("buses", "North"));

	// Assert
	const panel = within(await inspector("North"));
	const voltage = await panel.findByRole("textbox", {
		name: /^v_nom$/,
	});
	expect(voltage).toHaveValue("380");
	expect(panel.getByRole("button", { name: /^Basics/ })).toBeVisible();
	expect(panel.getByText("v_nom")).toBeVisible();
	expect(panel.getByText("kV")).toBeVisible();
	expect(panel.getByRole("textbox", { name: /^carrier$/ })).toHaveAttribute(
		"placeholder",
		"default AC",
	);
	expect(panel.queryByText("Marginal price")).toBeNull();
	expect(panel.queryAllByText("marginal_price")).toEqual([]);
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
	click("markers", marker);

	// Assert
	expect(await inspector("big wind")).toBeVisible();
	expect(router.state.location.search).toEqual({
		selected: "generators/big wind",
	});
});

test("a field held as a time series shows the series chip in place of its static value", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesIndexMockHandler({
			version_id: "v2",
			series: { buses: { v_nom: { North: 8760 } } },
		}),
	);
	await openMap();

	// Act
	click("buses", named("buses", "North"));

	// Assert
	const panel = within(await inspector("North"));
	expect(
		(await panel.findByText("v_nom")).closest("div")?.parentElement,
	).toHaveTextContent("8,760 steps");
	expect(panel.queryByRole("textbox", { name: /^v_nom$/ })).toBeNull();
	expect(panel.queryByDisplayValue("380")).toBeNull();
});

test("a series removal in a draft resting on another version does not hide the series the network holds", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesIndexMockHandler({
			version_id: "v2",
			series: { buses: { v_nom: { North: 8760 } } },
		}),
	);
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v1",
		entries: [],
		series: {},
		seriesRemoved: { buses: { v_nom: { North: true } } },
	});
	await openMap();

	// Act
	click("buses", named("buses", "North"));

	// Assert
	const panel = within(await inspector("North"));
	expect(
		(await panel.findByText("v_nom")).closest("div")?.parentElement,
	).toHaveTextContent("Time series");
});

test("a field only the draft holds as a series shows the series chip in place of its static value", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v2",
		entries: [],
		series: {},
		values: { buses: { v_nom: { North: new Float64Array([380, 381]) } } },
	});
	await openMap();

	// Act
	click("buses", named("buses", "North"));

	// Assert
	const panel = within(await inspector("North"));
	expect(
		(await panel.findByText("v_nom")).closest("div")?.parentElement,
	).toHaveTextContent("2 steps");
});

test("on a pane narrower than 384 px the zoom controls hide while the inspector is open", async () => {
	// Arrange
	await openMap();
	const zoom = () =>
		screen.getByRole("button", { name: "Zoom in", hidden: true }).parentElement
			?.parentElement;
	const closed = zoom()?.className;

	// Act
	click("buses", named("buses", "North"));
	await inspector("North");

	// Assert
	expect(closed).not.toContain("@max-sm:hidden");
	expect(zoom()).toHaveClass("@max-sm:hidden");
	expect(
		screen
			.getByRole("complementary", { name: "North" })
			.closest("[class*='@max-sm:w-auto']"),
	).not.toBeNull();
});

test("an earlier version's fields are read-only and there is no Delete", async () => {
	// Arrange
	await openEarlier();

	// Act
	click("branch-lines", named("branches", "n-c"));

	// Assert
	const panel = within(await inspector("n-c"));
	const power = await panel.findByRole("textbox", { name: /^s_nom$/ });
	expect(power).toHaveValue("1,490.4");
	expect(power).toHaveAttribute("readonly");
	const extendable = panel.getByRole("switch", { name: /^s_nom_extendable$/ });
	expect(extendable).toBeChecked();
	expect(extendable).toHaveAttribute("aria-readonly", "true");
	expect(panel.queryByRole("button", { name: /Delete/ })).toBeNull();
});

test("fields shown only on request wait behind their group's header, which toggles to all and back", async () => {
	// Arrange
	await openEarlier();
	click("buses", named("buses", "North"));
	const panel = within(await inspector("North"));
	await panel.findByRole("textbox", { name: /^v_nom$/ });
	const operation = panel.getByRole("button", { name: /^Operation/ });
	expect(operation).toHaveAttribute("aria-expanded", "false");
	expect(panel.queryByRole("textbox", { name: /^control$/ })).toBeNull();

	// Act
	await userEvent.click(operation);

	// Assert
	expect(operation).toHaveAttribute("aria-expanded", "true");
	expect(panel.getByRole("textbox", { name: /^control$/ })).toHaveAttribute(
		"placeholder",
		"default PQ",
	);
	expect(panel.getByRole("textbox", { name: /^v_nom$/ })).toBeVisible();

	// Act
	await userEvent.click(operation);

	// Assert
	expect(panel.queryByRole("textbox", { name: /^control$/ })).toBeNull();
});

test("required fields come first in their own section, then the parameter groups", async () => {
	// Arrange
	await openEarlier();

	// Act
	click("branch-lines", named("branches", "n-c"));

	// Assert
	const panel = await inspector("n-c");
	await within(panel).findByRole("textbox", { name: /^s_nom$/ });
	const sections = within(panel)
		.getAllByRole("button", { name: / of \d+ set$/ })
		.map((button) => button.querySelector("span")?.textContent);
	expect(sections).toEqual(["Required", "Basics", "Capacity"]);
	expect(
		within(
			within(panel).getByRole("region", { name: "Required" }),
		).getByLabelText("bus0"),
	).toBeVisible();
});

test("the header shows the type's glyph, the name and Close, with no type badge", async () => {
	// Arrange
	await openMap();

	// Act
	click("buses", named("buses", "North"));

	// Assert
	const panel = within(await editor("North"));
	await panel.findByRole("textbox", { name: /^v_nom$/ });
	const heading = panel.getByRole("heading", { name: "Edit North" });
	expect(heading).toBeVisible();
	expect(heading.parentElement?.querySelector("svg")).not.toBeNull();
	expect(panel.queryByText("Bus")).toBeNull();
	expect(panel.getByRole("button", { name: "Close" })).toBeVisible();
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
	const panel = within(await editor("North"));

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Close" }));

	// Assert
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
	expect(router.state.location.search).toEqual({});

	// Act
	click("branch-lines", named("branches", "n-c"));
	await userEvent.click(await within(await editor("n-c")).findByText("Basics"));
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
	expect(router.state.location.search).toEqual({});
});

test("Escape in a field's help closes the help, not the inspector", async () => {
	// Arrange
	const { router } = await openMap();
	click("buses", named("buses", "North"));
	const panel = within(await inspector("North"));
	await userEvent.click(
		await panel.findByRole("button", { name: "About Nominal voltage" }),
	);
	await screen.findByRole("dialog", { name: "Nominal voltage" });

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Nominal voltage" }),
		).toBeNull(),
	);
	expect(screen.getByRole("complementary")).toBeVisible();
	expect(router.state.location.search).toEqual({ selected: "buses/North" });
	expect(
		panel.getByRole("button", { name: "About Nominal voltage" }),
	).toHaveFocus();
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

test("Back onto a selection after closing its inspector opens it again, as a link to it does", async () => {
	// Arrange
	const { router } = await openMap();
	click("buses", named("buses", "North"));
	const panel = within(await editor("North"));
	await userEvent.click(panel.getByRole("button", { name: "Close" }));
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());

	// Act
	act(() => router.history.back());

	// Assert
	expect(await inspector("North")).toBeVisible();
	expect(router.state.location.search).toEqual({ selected: "buses/North" });
});

test("a closed inspector keeps showing its component until it has slid out", async () => {
	// Arrange
	await openMap();
	click("buses", named("buses", "North"));
	const panel = within(await editor("North"));
	let finish = () => {};
	const held = vi
		.spyOn(Element.prototype, "getAnimations")
		.mockReturnValue([
			{ finished: new Promise<void>((resolve) => (finish = resolve)) },
		] as unknown as Animation[]);

	// Act
	await userEvent.click(panel.getByRole("button", { name: "Close" }));
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

	// Assert
	expect(
		screen.getByRole("heading", { name: "Edit North" }),
	).toBeInTheDocument();

	// Act
	held.mockRestore();
	act(() => finish());

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("heading", { name: "Edit North" })).toBeNull(),
	);
});

test("a component opened while the last one slides out stays open once that slide has ended", async () => {
	// Arrange
	await openMap();
	click("buses", named("buses", "North"));
	const panel = within(await editor("North"));
	let finish = () => {};
	const held = vi
		.spyOn(Element.prototype, "getAnimations")
		.mockReturnValue([
			{ finished: new Promise<void>((resolve) => (finish = resolve)) },
		] as unknown as Animation[]);
	await userEvent.click(panel.getByRole("button", { name: "Close" }));
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	held.mockRestore();

	// Act
	click("branch-lines", named("branches", "n-c"));
	act(() => finish());
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

	// Assert
	expect(await inspector("n-c")).toBeVisible();
});

// Answers whether the carriers have been served.
function serveCarriers() {
	let served = false;
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ params }) => ({
			component_type: String(params.type),
			url_token: String(params.type),
			fields: [
				field("carrier", {
					display_name: "Carrier",
					value_type: "string",
					references: {
						kind: "component",
						component_types: ["Carrier"],
						type_from_field: null,
						component_type: null,
						strength: "advisory",
						also_catalogue: false,
					},
				}),
			],
			display: {
				glyph: "node",
				rank: 0,
				visibility: "always",
				section: { slug: "other", rank: 0 },
				parent: null,
			},
			port_families: [],
			referenced_by: [],
		})),
		getListComponentsMockHandler(({ params }) => {
			served ||= params.type === "carriers";
			const items =
				params.type === "carriers"
					? [{ component_type: "Carrier", name: "AC", color: "#123456" }]
					: [{ component_type: "Bus", name: "North", carrier: "AC" }];
			return {
				version_id: "v2",
				items,
				total: items.length,
				limit: null,
				offset: 0,
			};
		}),
	);
	return () => served;
}

const dotOf = (control: HTMLElement) =>
	control.closest('[data-slot="input-group"]')?.querySelector(".rounded-full");

test("a carrier reads with its colour from the network's carriers", async () => {
	// Arrange
	serveCarriers();
	await openMap();

	// Act
	click("buses", named("buses", "North"));

	// Assert
	const panel = within(await inspector("North"));
	const carrier = await panel.findByRole("combobox", { name: /^carrier$/ });
	expect(carrier).toHaveValue("AC");
	await waitFor(() =>
		expect(dotOf(carrier)).toHaveStyle({ backgroundColor: "#123456" }),
	);
});

test.each([
	[
		"recolours",
		"AC",
		[
			{
				op: "update",
				type: "carriers",
				name: "AC",
				patch: { color: "#abcdef" },
				before: { color: "#123456" },
			},
		],
		"#abcdef",
	],
	[
		"adds",
		"DC",
		[
			{
				op: "create",
				type: "carriers",
				name: "DC",
				body: { color: "#fedcba" },
			},
			{
				op: "update",
				type: "buses",
				name: "North",
				patch: { carrier: "DC" },
				before: { carrier: "AC" },
			},
		],
		"#fedcba",
	],
	[
		"deletes",
		"AC",
		[
			{
				op: "delete",
				type: "carriers",
				name: "AC",
				cascade: false,
				referrers: [],
			},
		],
		null,
	],
])(
	"a carrier the draft %s reads with its draft colour",
	async (_, name, entries, colour) => {
		// Arrange
		const served = serveCarriers();
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
			baseVersion: "v2",
			entries,
			series: {},
		});
		await openMap();

		// Act
		click("buses", named("buses", "North"));

		// Assert
		const panel = within(await inspector("North"));
		const carrier = await panel.findByRole("combobox", { name: /^carrier$/ });
		expect(carrier).toHaveValue(name);
		await waitFor(() => expect(served()).toBe(true));
		await settle();
		if (colour === null) expect(dotOf(carrier)).toBeNull();
		else expect(dotOf(carrier)).toHaveStyle({ backgroundColor: colour });
	},
);

test("a link to a selection draws it selected, and leaving the map closes the inspector until the map is back", async () => {
	// Arrange
	const { router } = await openMap(`${NETWORK}/map?selected=lines/n-c`);

	// Assert
	expect(named("branches", "n-c")?.properties.selected).toBe(true);
	expect(named("branches", "t")?.properties.selected).toBe(false);

	// Act
	click("buses", named("buses", "North"));
	await inspector("North");
	await act(async () =>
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
		screen.getByRole("button", { name: "Zoom in" }).parentElement
			?.parentElement,
	).toHaveClass("end-3");

	// Act
	act(() => fireMapEvent("onLoad", {}));

	// Assert
	expect(await inspector("North")).toBeVisible();
});

test("a selected generator draws its marker selected, not its bus", async () => {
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
	serveMap({ ...SMALL, version_id: "v1" });
	await openMap(`${NETWORK}/versions/v1/map`);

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
	expect(await panel.findByRole("textbox", { name: /^v_nom$/ })).toHaveValue(
		"380",
	);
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
	serveMap(dense);
	await openMap(`${NETWORK}/map?selected=lines/l`);

	// Assert
	expect(features("bubbles").length).toBeGreaterThan(0);
	expect(features("buses").map((f) => f.properties.name)).toEqual([
		"b000",
		"b055",
	]);
	expect(named("branches", "l")?.properties.selected).toBe(true);
});

const items = (menu: HTMLElement) =>
	within(menu)
		.getAllByRole("menuitem")
		.map((item) => item.textContent);

test("right-clicking a bus offers Open in inspector, Select bus, Show in table and Open row in Components", async () => {
	// Arrange
	await openMap();

	// Act
	rightClick("buses", named("buses", "North"));

	// Assert
	const menu = await screen.findByRole("menu");
	expect(within(menu).getByText("North")).toBeVisible();
	expect(items(menu)).toEqual([
		"Open in inspector",
		"Select bus",
		"Show in table",
		"Open row in Components",
	]);
	expect(
		within(menu).getByRole("menuitem", { name: "Open row in Components" }),
	).toHaveAttribute("href", "/projects/gb/networks/zonal/components/buses");
});

test.each([
	["a line", "branch-hits", "branches", "n-c", "Select line", "lines"],
	[
		"a transformer",
		"branch-hits",
		"branches",
		"t",
		"Select transformer",
		"transformers",
	],
	["a link", "link-lines", "links", "hvdc", "Select link", "links"],
])(
	"right-clicking %s offers the same, for its type",
	async (_, layer, source, name, select, token) => {
		// Arrange
		await openMap();

		// Act
		rightClick(layer, named(source, name));

		// Assert
		const menu = await screen.findByRole("menu");
		expect(items(menu)).toEqual([
			"Open in inspector",
			select,
			"Open row in Components",
		]);
		expect(
			within(menu).getByRole("menuitem", { name: "Open row in Components" }),
		).toHaveAttribute(
			"href",
			`/projects/gb/networks/zonal/components/${token}`,
		);
	},
);

test("right-clicking a marker offers its largest component, and an earlier version's row link stays on that version", async () => {
	// Arrange
	serveMap({ ...SMALL, version_id: "v1" });
	await openMap(`${NETWORK}/versions/v1/map`);
	const marker = features("markers").find(
		(f) => f.properties.bus === "North" && f.properties.type === "generator",
	);

	// Act
	rightClick("markers", marker);

	// Assert
	const menu = await screen.findByRole("menu");
	expect(within(menu).getByText("big wind")).toBeVisible();
	expect(items(menu)).toContain("Select generator");
	expect(
		within(menu).getByRole("menuitem", { name: "Open row in Components" }),
	).toHaveAttribute(
		"href",
		"/projects/gb/networks/zonal/versions/v1/components/generators",
	);
});

test("Open in inspector selects the component and opens its inspector", async () => {
	// Arrange
	const { router } = await openMap();
	rightClick("branch-hits", named("branches", "n-c"));

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Open in inspector" }),
	);

	// Assert
	expect(await inspector("n-c")).toBeVisible();
	expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
	expect(screen.queryByRole("menu")).toBeNull();
});

test("Select bus selects without opening the inspector", async () => {
	// Arrange
	const { router } = await openMap();
	rightClick("buses", named("buses", "North"));

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Select bus" }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ selected: "buses/North" }),
	);
	expect(named("buses", "North")?.properties.selected).toBe(true);
	expect(screen.queryByRole("complementary", { name: "North" })).toBeNull();
});

test("right-clicking a bubble offers Zoom here, which zooms in as a click does", async () => {
	// Arrange
	mapDouble.camera.zoom = 2;
	serveMap(networkMap({ buses: DENSE_BUSES }));
	await openMap(`${NETWORK}/map`);
	const [bubble] = features("bubbles");
	rightClick("bubbles", bubble);

	// Act
	const menu = await screen.findByRole("menu");
	expect(
		within(menu).getByText(`${bubble?.properties.buses} buses`),
	).toBeVisible();
	expect(items(menu)).toEqual(["Zoom here"]);
	await userEvent.click(
		within(menu).getByRole("menuitem", { name: "Zoom here" }),
	);

	// Assert
	expect(mapDouble.ref.easeTo).toHaveBeenCalledWith({
		center: bubble?.geometry.coordinates,
		zoom: Math.min(Number(bubble?.properties.expansion), 5),
	});
});

test("right-clicking the empty map opens no menu", async () => {
	// Arrange
	await openMap();

	// Act
	rightClick("none", undefined);

	// Assert
	await act(async () => Promise.resolve());
	expect(screen.queryByRole("menu")).toBeNull();
});

test("clicking buses at one spot lists them, and each opens a submenu of that bus's actions", async () => {
	// Arrange
	const { router } = await openMap();

	// Act
	click("buses", named("buses", "Twin A"));
	const menu = await screen.findByRole("menu");
	expect(within(menu).getByText("2 buses")).toBeVisible();
	expect(items(menu)).toEqual(["Twin A", "Twin B"]);
	await userEvent.click(within(menu).getByRole("menuitem", { name: "Twin B" }));
	const actions = await waitFor(() => {
		const [, sub] = screen.getAllByRole("menu");
		if (sub === undefined) throw new Error("no submenu");
		return sub;
	});
	expect(items(actions)).toEqual([
		"Open in inspector",
		"Select bus",
		"Show in table",
		"Open row in Components",
	]);
	await userEvent.click(
		within(actions).getByRole("menuitem", { name: "Open in inspector" }),
	);

	// Assert
	expect(await inspector("Twin B")).toBeVisible();
	expect(router.state.location.search).toEqual({ selected: "buses/Twin B" });
});

test("a tap on a bus at a shared spot opens its submenu", async () => {
	// Arrange
	await openMap();
	click("buses", named("buses", "Twin A"));
	const menu = await screen.findByRole("menu");

	// Act
	await userEvent.pointer({
		keys: "[TouchA]",
		target: within(menu).getByRole("menuitem", { name: "Twin A" }),
	});

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "Open in inspector" }),
	).toBeVisible();
});

test("a bus's submenu at a shared spot opens from the keyboard, and Select bus selects only", async () => {
	// Arrange
	const { router } = await openMap();
	click("buses", named("buses", "Twin A"));
	const menu = await screen.findByRole("menu");
	await waitFor(() => expect(menu).toHaveFocus());

	// Act
	await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowRight}");
	const select = await screen.findByRole("menuitem", { name: "Select bus" });
	await waitFor(() =>
		expect(
			screen.getByRole("menuitem", { name: "Open in inspector" }),
		).toHaveFocus(),
	);
	await userEvent.keyboard("{ArrowDown}");
	expect(select).toHaveFocus();
	await userEvent.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ selected: "buses/Twin B" }),
	);
	expect(screen.queryByRole("complementary", { name: "Twin B" })).toBeNull();
});

test("right-clicking buses at one spot lists them too", async () => {
	// Arrange
	await openMap();

	// Act
	rightClick("bus-dots", named("buses", "Twin A"));

	// Assert
	expect(items(await screen.findByRole("menu"))).toEqual(["Twin A", "Twin B"]);
});

test("the menu opens inside Full view", async () => {
	// Arrange
	await openMap();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));

	// Act
	rightClick("buses", named("buses", "North"));

	// Assert
	expect(
		screen.getByRole("dialog", { name: "Map, full view" }),
	).toContainElement(await screen.findByRole("menu"));
});

test("loading a link to a selection opens its inspector once the map has loaded", async () => {
	// Arrange
	const { router } = await openMap(`${NETWORK}/map?selected=buses/North`);
	expect(screen.queryByRole("complementary", { name: "North" })).toBeNull();

	// Act
	act(() => fireMapEvent("onLoad", {}));

	// Assert
	expect(await inspector("North")).toBeVisible();
	expect(named("buses", "North")?.properties.selected).toBe(true);
	expect(router.state.location.search).toEqual({ selected: "buses/North" });
	expect(router.history.length).toBe(1);
});

test("a tiles Retry does not open an inspector the user left closed", async () => {
	// Arrange
	await openMap(`${NETWORK}/map?selected=buses/North`);
	act(() => fireMapEvent("onError", { error: new Error("style failed") }));
	act(() => fireMapEvent("onLoad", {}));
	const panel = await inspector("North");
	await userEvent.click(within(panel).getByRole("button", { name: "Close" }));
	rightClick("buses", named("buses", "North"));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Select bus" }),
	);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Retry" }));
	act(() => fireMapEvent("onLoad", {}));

	// Assert
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(screen.queryByRole("complementary", { name: "North" })).toBeNull();
});

test("clicking the drawn selection with no inspector open opens it, keeping the selection", async () => {
	// Arrange
	const { router } = await openMap();
	rightClick("buses", named("buses", "North"));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Select bus" }),
	);
	const entries = router.history.length;

	// Act
	click("buses", named("buses", "North"));

	// Assert
	expect(await inspector("North")).toBeVisible();
	expect(router.state.location.search).toEqual({ selected: "buses/North" });
	expect(router.history.length).toBe(entries);
});

test("when the network moves on, an open inspector reads the new version, and says when its component has gone", async () => {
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
		...mapHandlers(({ request }) => ({
			...SMALL,
			version_id: new URL(request.url).searchParams.get("version") ?? "v2",
		})),
		getListComponentsMockHandler(({ request }) => {
			const url = new URL(request.url);
			listed.push(url);
			const version = url.searchParams.get("version") ?? "v2";
			const items = (ROWS.buses ?? []).filter(
				(row) => version === "v2" || row.name !== "North",
			);
			return { version_id: version, items, total: 0, limit: null, offset: 0 };
		}),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await screen.findByTestId("map");
	click("buses", named("buses", "North"));
	const panel = within(await inspector("North"));
	await panel.findByRole("textbox", { name: /^v_nom$/ });

	// Act
	current = "v3";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	await settleAt(queryClient, "v3");

	// Assert
	expect(await panel.findByText("Component not found")).toBeVisible();
	expect(listed.map((url) => url.searchParams.get("version"))).toEqual([
		"v2",
		"v3",
	]);
});

test("a selection that names no map type, or no component, selects nothing and opens nothing", async () => {
	// Arrange
	const { router } = await openMap(`${NETWORK}/map?selected=__proto__/x`);
	expect(features("buses").some((f) => f.properties.selected)).toBe(false);
	click("buses", named("buses", "North"));
	await inspector("North");

	// Act
	act(() => router.history.back());

	// Assert
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ selected: "__proto__/x" }),
	);
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(screen.getByTestId("map")).toBeVisible();
	expect(screen.queryByRole("complementary", { name: "x" })).toBeNull();
	expect(screen.queryByRole("complementary", { name: "North" })).toBeNull();
	act(() => router.history.push(`${NETWORK}/map?selected=buses/`));
	await waitFor(() =>
		expect(router.state.location.search).toEqual({ selected: "buses/" }),
	);
	expect(features("buses").some((f) => f.properties.selected)).toBe(false);
});

async function inspectInFullView() {
	await openMap();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	click("buses", named("buses", "North"));
	const panel = await inspector("North");
	await within(panel).findByRole("textbox", { name: /^v_nom$/ });
	return panel;
}

test("a field's help opens inside Full view", async () => {
	// Arrange
	const panel = await inspectInFullView();

	// Act
	await userEvent.click(
		within(panel).getByRole("button", { name: "About Nominal voltage" }),
	);

	// Assert
	const card = await screen.findByRole("dialog", { name: "Nominal voltage" });
	expect(
		screen.getByRole("dialog", { name: "Map, full view" }),
	).toContainElement(card);
});

test("closing the inspector returns focus to the map, so a second Esc leaves Full view", async () => {
	// Arrange
	await inspectInFullView();

	// Act
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(screen.queryByRole("dialog", { name: "Map, full view" })).toBeNull();
});

test("Esc from a map control closes the inspector before Full view", async () => {
	// Arrange
	await inspectInFullView();
	screen.getByRole("button", { name: "Zoom in" }).focus();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBeVisible();
});

test("Tab from the inspector's last control stays inside Full view", async () => {
	// Arrange
	const panel = await inspectInFullView();
	const dialog = screen.getByRole("dialog", { name: "Map, full view" });
	const last = [
		...panel.querySelectorAll<HTMLElement>("button, input, a[href]"),
	].at(-1);
	last?.focus();

	// Act
	await userEvent.tab();

	// Assert
	expect(document.activeElement).toBe(
		within(
			within(dialog).getByRole("group", { name: "Component types" }),
		).getByRole("button", { name: /^Buses/ }),
	);
});

test("a selected generator at a crowded bus draws that bus in full, with its marker", async () => {
	// Arrange
	mapDouble.camera.zoom = 2;
	const dense = networkMap({
		buses: DENSE_BUSES,
		generators: [{ name: "g", bus: "b055", carrier: "wind", p_nom: 10 }],
	});

	// Act
	serveMap(dense);
	await openMap(`${NETWORK}/map?selected=generators/g`);

	// Assert
	expect(named("buses", "b055")?.properties.full).toBe(true);
	expect(
		features("markers")
			.filter((f) => f.properties.selected)
			.map((f) => f.properties.bus),
	).toEqual(["b055"]);
});

test("the basemap's attribution sits bottom left, clear of the inspector", async () => {
	// Act
	await openMap();

	// Assert
	expect(mapDouble.props?.attributionControl).toBe(false);
	expect(mapDouble.attribution).toMatchObject({
		position: "bottom-left",
		compact: true,
	});
});

test("an inspector read that finds no network shows the not-found page", async () => {
	// Arrange
	server.use(
		http.get("*/projects/:project/networks/:name/components/:type", () =>
			HttpResponse.json(
				{
					type: "/problems/network-not-found",
					title: "Not found",
					status: 404,
				},
				{
					status: 404,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
	await openMap();

	// Act
	click("buses", named("buses", "North"));

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("while the map still draws the last version, the inspector reads that version too", async () => {
	// Arrange
	let current = "v2";
	let release: () => void = () => undefined;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				name: String(params.name),
				version_id: current,
				framework: "pypsa",
			}),
		),
		...mapHandlers(async ({ request }) => {
			const version = new URL(request.url).searchParams.get("version") ?? "v2";
			if (version === "v3") await held;
			return { ...SMALL, version_id: version };
		}),
		getListComponentsMockHandler(({ request }) => {
			const url = new URL(request.url);
			listed.push(url);
			const version = url.searchParams.get("version") ?? "v2";
			const items = (ROWS.buses ?? []).filter(
				(row) => version === "v2" || row.name !== "North",
			);
			return { version_id: version, items, total: 0, limit: null, offset: 0 };
		}),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await screen.findByTestId("map");
	click("buses", named("buses", "North"));
	const panel = within(await inspector("North"));
	await panel.findByRole("textbox", { name: /^v_nom$/ });

	// Act
	current = "v3";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));

	// Assert
	expect(panel.getByRole("textbox", { name: /^v_nom$/ })).toHaveValue("380");
	expect(listed.map((url) => url.searchParams.get("version"))).toEqual(["v2"]);

	// Act
	await act(async () => release());
	await settle();

	// Assert
	expect(await panel.findByText("Component not found")).toBeVisible();
});

test("a selected line is drawn above the bubbles, and a click there reaches it first", async () => {
	// Arrange
	mapDouble.camera.zoom = 2;
	serveMap(
		networkMap({
			buses: DENSE_BUSES,
			lines: [{ name: "l", bus0: "b000", bus1: "b055" }],
		}),
	);
	await openMap(`${NETWORK}/map?selected=lines/l`);
	const layers = [...mapDouble.layers.keys()];
	const line = named("branches", "l");
	const [bubble] = features("bubbles");
	underAll([
		["branch-selection", line],
		["bubbles", bubble],
	]);

	// Act
	clickAt();

	// Assert
	expect(layers.indexOf("branch-selected")).toBeGreaterThan(
		layers.indexOf("bubbles"),
	);
	expect(layers.indexOf("bus-kept")).toBeGreaterThan(
		layers.indexOf("branch-selected"),
	);
	expect(
		features("buses")
			.filter((f) => f.properties.kept)
			.map((f) => f.properties.name),
	).toEqual(["b000", "b055"]);
	expect(layers.indexOf("bus-selection")).toBeGreaterThan(
		layers.indexOf("bubbles"),
	);
	expect(await inspector("l")).toBeVisible();
	expect(mapDouble.ref.easeTo).not.toHaveBeenCalled();
});

test("text reads verbatim, and only a number field decodes a non-finite value", async () => {
	// Arrange
	server.use(
		getListComponentsMockHandler({
			version_id: "v2",
			items: [
				{
					component_type: "Bus",
					name: "North",
					carrier: "Infinity",
					v_nom: "Infinity",
				},
			],
			total: 1,
			limit: null,
			offset: 0,
		}),
	);
	await openMap();

	// Act
	click("buses", named("buses", "North"));

	// Assert
	const panel = within(await editor("North"));
	expect(await panel.findByRole("textbox", { name: /^carrier$/ })).toHaveValue(
		"Infinity",
	);
	expect(panel.getByRole("textbox", { name: /^v_nom$/ })).toHaveValue("∞");
});

test("a click on a merged line does nothing", async () => {
	// Arrange
	mapDouble.camera.zoom = 2;
	serveMap(
		networkMap({
			buses: DENSE_BUSES,
			lines: [{ name: "l", bus0: "b000", bus1: "b055" }],
		}),
	);
	const { router } = await openMap(`${NETWORK}/map?selected=buses/b055`);
	click("buses", named("buses", "b055"));
	await inspector("b055");
	const [merged] = features("merged");
	expect(merged).toBeDefined();

	// Act
	click("merged-hits", merged);

	// Assert
	await act(async () => Promise.resolve());
	expect(router.state.location.search).toEqual({ selected: "buses/b055" });
	expect(await inspector("b055")).toBeVisible();
});

test("a bus under a merged line's band still takes the click", async () => {
	// Arrange
	mapDouble.camera.zoom = 2;
	serveMap(
		networkMap({
			buses: DENSE_BUSES,
			lines: [{ name: "l", bus0: "b000", bus1: "b055" }],
		}),
	);
	await openMap(`${NETWORK}/map?selected=buses/b055`);
	underAll([
		["merged-hits", features("merged")[0]],
		["buses", named("buses", "b055")],
	]);

	// Act
	clickAt();

	// Assert
	expect(await inspector("b055")).toBeVisible();
});

test("a click on a selected line's end bus opens the bus", async () => {
	// Arrange
	const { router } = await openMap(`${NETWORK}/map?selected=lines/n-c`);
	const line = named("branches", "n-c");
	underAll([
		["branch-selection", line],
		["branch-selected", line],
		["bus-kept", named("buses", "North")],
	]);

	// Act
	clickAt();

	// Assert
	expect(await inspector("North")).toBeVisible();
	expect(router.state.location.search).toEqual({ selected: "buses/North" });
});

test("an inspector first opened while the next version loads reads the version drawn", async () => {
	// Arrange
	let current = "v2";
	let release: () => void = () => undefined;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				name: String(params.name),
				version_id: current,
				framework: "pypsa",
			}),
		),
		...mapHandlers(async ({ request }) => {
			const version = new URL(request.url).searchParams.get("version") ?? "v2";
			if (version === "v3") await held;
			return { ...SMALL, version_id: version };
		}),
		getListComponentsMockHandler(({ request }) => {
			const url = new URL(request.url);
			listed.push(url);
			const version = url.searchParams.get("version") ?? "v2";
			const items = (ROWS.buses ?? []).filter(
				(row) => version === "v2" || row.name !== "North",
			);
			return { version_id: version, items, total: 0, limit: null, offset: 0 };
		}),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await screen.findByTestId("map");
	current = "v3";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	// Act
	click("buses", named("buses", "North"));

	// Assert
	const panel = within(await inspector("North"));
	expect(await panel.findByRole("textbox", { name: /^v_nom$/ })).toHaveValue(
		"380",
	);
	expect(listed.map((url) => url.searchParams.get("version"))).toEqual(["v2"]);

	// Act
	await act(async () => release());
	await settle();

	// Assert
	expect(await panel.findByText("Component not found")).toBeVisible();
});

test("Back in Full view returns focus to the map, so Esc still leaves Full view", async () => {
	// Arrange
	const { router } = await openMap();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	click("buses", named("buses", "North"));
	const panel = await inspector("North");
	await userEvent.click(await within(panel).findByText("Basics"));

	// Act
	act(() => router.history.back());
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());

	// Assert
	const dialog = screen.getByRole("dialog", { name: "Map, full view" });
	expect(document.activeElement).toBe(dialog);
	await userEvent.keyboard("{Escape}");
	expect(screen.queryByRole("dialog", { name: "Map, full view" })).toBeNull();
});

test("a selected marker is ringed, the ring centred on the marker", async () => {
	// Act
	await openMap(`${NETWORK}/map?selected=generators/wind`);

	// Assert
	const ring = mapDouble.layers.get("marker-ring") as {
		filter: unknown;
		layout: Record<string, unknown>;
	};
	expect(ring.filter).toEqual(["get", "selected"]);
	expect(JSON.stringify(ring.layout["icon-offset"])).toBe(
		JSON.stringify(
			(mapDouble.layers.get("markers") as { layout: Record<string, unknown> })
				.layout["icon-offset"],
		).replaceAll("offset", "ring"),
	);
	const marker = features("markers").find((f) => f.properties.selected);
	const properties = marker?.properties ?? {};
	const size = Number(properties.size);
	const x = Number(properties.offsetXInIconUnits);
	const y = Number(properties.offsetYInIconUnits);
	expect(Number(properties.ringXInIconUnits)).toBeCloseTo(
		(x * size) / (size + 6),
	);
	expect(Number(properties.ringYInIconUnits)).toBeCloseTo(
		(y * size) / (size + 6),
	);
});

test("Select closes an open inspector and keeps the new selection", async () => {
	// Arrange
	const { router } = await openMap();
	click("buses", named("buses", "North"));
	await inspector("North");
	rightClick("branch-hits", named("branches", "n-c"));
	const menuItem = await screen.findByRole("menuitem", { name: "Select line" });
	let finish = () => {};
	const held = vi
		.spyOn(Element.prototype, "getAnimations")
		.mockReturnValue([
			{ finished: new Promise<void>((resolve) => (finish = resolve)) },
		] as unknown as Animation[]);

	// Act
	await userEvent.click(menuItem);
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

	// Assert
	expect(screen.queryByRole("complementary", { name: "n-c" })).toBeNull();
	held.mockRestore();
	act(() => finish());
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
	expect(named("branches", "n-c")?.properties.selected).toBe(true);
});

test("a long press on a bus opens its menu", async () => {
	// Arrange
	await openMap();
	under("buses", named("buses", "North"));

	// Act
	fireEvent.touchStart(screen.getByTestId("map"), {
		touches: [{ clientX: 200, clientY: 200 }],
	});
	await act(async () => new Promise((resolve) => setTimeout(resolve, 700)));

	// Assert
	expect(
		within(await screen.findByRole("menu")).getByText("North"),
	).toBeVisible();
});

test("a right-click on the attribution keeps the browser's own menu", async () => {
	// Arrange
	await openMap();
	under("buses", named("buses", "North"));

	// Act
	const shown = fireEvent.contextMenu(
		screen.getByRole("link", { name: "OpenStreetMap" }),
		{ clientX: 200, clientY: 200 },
	);

	// Assert
	expect(shown).toBe(true);
	await act(async () => Promise.resolve());
	expect(screen.queryByRole("menu")).toBeNull();
});

test("Esc with the menu open closes only the menu, in Full view with an inspector open", async () => {
	// Arrange
	await openMap();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	click("buses", named("buses", "North"));
	await editor("North");
	rightClick("branch-hits", named("branches", "n-c"));
	const menu = await screen.findByRole("menu");
	await waitFor(() =>
		expect(menu).toContainElement(document.activeElement as HTMLElement),
	);

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	expect(
		screen.getByRole("complementary", { name: "Edit North" }),
	).toBeVisible();
	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBeVisible();
});

test("Open in inspector moves focus into the inspector", async () => {
	// Arrange
	await openMap();
	rightClick("buses", named("buses", "North"));

	// Act
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Open in inspector" }),
	);

	// Assert
	const panel = await inspector("North");
	await waitFor(() =>
		expect(panel).toContainElement(document.activeElement as HTMLElement),
	);
});

test("Esc pressed before the menu takes focus closes only the menu", async () => {
	// Arrange
	await openMap();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	click("buses", named("buses", "North"));
	await editor("North");
	const zoomIn = screen.getByRole("button", { name: "Zoom in" });
	zoomIn.focus();

	// Act
	rightClick("branch-hits", named("branches", "n-c"));
	fireEvent.keyDown(zoomIn, { key: "Escape" });

	// Assert
	await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	expect(
		screen.getByRole("complementary", { name: "Edit North" }),
	).toBeVisible();
	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBeVisible();
});

test("a touch that pans the map before the long press ends opens no menu", async () => {
	// Arrange
	await openMap();
	under("buses", named("buses", "North"));

	// Act
	fireEvent.touchStart(screen.getByTestId("map"), {
		touches: [{ clientX: 200, clientY: 200 }],
	});
	act(() => fireMapEvent("onMoveStart", {}));
	await act(async () => new Promise((resolve) => setTimeout(resolve, 700)));

	// Assert
	expect(screen.queryByRole("menu")).toBeNull();
});

test("a right-click is read at its point on the map, not on the pane around it", async () => {
	// Arrange
	await openMap();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	const canvas = screen.getByTestId("map");
	canvas.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 1 });
	under("buses", named("buses", "North"));

	// Act
	rightClick("buses", named("buses", "North"));

	// Assert
	await screen.findByRole("menu");
	expect(mapDouble.ref.queryRenderedFeatures).toHaveBeenCalledWith(
		[200, 199],
		expect.anything(),
	);
});

test("the menu's title stays above its list", async () => {
	// Arrange
	await openMap();

	// Act
	click("buses", named("buses", "Twin A"));

	// Assert
	const menu = await screen.findByRole("menu");
	expect(
		within(menu).getByText("2 buses").closest('[data-slot="scroll-area"]'),
	).toBeNull();
	expect(
		within(menu)
			.getByRole("menuitem", { name: "Twin A" })
			.closest('[data-slot="scroll-area"]'),
	).not.toBeNull();
});

test("a new version that draws the same moves an open inspector to it, with no idle fired by hand", async () => {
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
		...mapHandlers(({ request }) => ({
			...SMALL,
			version_id: new URL(request.url).searchParams.get("version") ?? "v2",
		})),
		getListComponentsMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			return {
				version_id: version ?? "v2",
				items: [
					{
						component_type: "Bus",
						name: "North",
						v_nom: version === "v3" ? 400 : 380,
					},
				],
				total: 1,
				limit: null,
				offset: 0,
			};
		}),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await screen.findByTestId("map");
	click("buses", named("buses", "North"));
	const panel = within(await inspector("North"));
	await panel.findByRole("textbox", { name: /^v_nom$/ });
	mapDouble.idleOnRedraw = true;

	// Act
	current = "v3";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	// Assert
	await waitFor(() =>
		expect(panel.getByRole("textbox", { name: /^v_nom$/ })).toHaveValue("400"),
	);
});

async function hoverStack(stack: [string, DrawnFeature | undefined][]) {
	await act(async () => {
		fireMapEvent("onMouseMove", {
			point: { x: 200, y: 200 },
			features: stack
				.filter(([, feature]) => feature !== undefined)
				.map(([layer, feature]) => ({ ...feature, layer: { id: layer } })),
			originalEvent: { buttons: 0 },
		});
	});
}

test("hover and click agree that a bubble covers a marker beneath it", async () => {
	// Arrange
	mapDouble.camera.zoom = 2;
	serveMap(
		networkMap({
			buses: DENSE_BUSES,
			generators: [{ name: "g", bus: "b055", carrier: "wind", p_nom: 10 }],
		}),
	);
	await openMap(`${NETWORK}/map?selected=buses/b055`);
	const [bubble] = features("bubbles");
	const marker = features("markers").find((f) => f.properties.bus === "b055");
	const stack: [string, DrawnFeature | undefined][] = [
		["bubbles", bubble],
		["markers", marker],
	];

	// Act
	await hoverStack(stack);
	underAll(stack);
	clickAt();

	// Assert
	expect(screen.getByRole("tooltip")).toHaveTextContent("buses");
	expect(mapDouble.ref.easeTo).toHaveBeenCalled();
	expect(screen.queryByRole("complementary", { name: "g" })).toBeNull();
});

test("hover and click agree that a selected marker drawn above a bubble wins", async () => {
	// Arrange
	mapDouble.camera.zoom = 2;
	serveMap(
		networkMap({
			buses: DENSE_BUSES,
			generators: [{ name: "g", bus: "b055", carrier: "wind", p_nom: 10 }],
		}),
	);
	await openMap(`${NETWORK}/map?selected=generators/g`);
	const [bubble] = features("bubbles");
	const marker = features("markers").find((f) => f.properties.selected);
	const stack: [string, DrawnFeature | undefined][] = [
		["markers-kept", marker],
		["bubbles", bubble],
	];

	// Act
	await hoverStack(stack);
	underAll(stack);
	clickAt();

	// Assert
	expect(screen.getByRole("tooltip")).toHaveTextContent("g");
	expect(mapDouble.ref.easeTo).not.toHaveBeenCalled();
	expect(await inspector("g")).toBeVisible();
});

test("hovering a line, a link or a bus draws it in the selection layers, lighter than a selection", async () => {
	// Arrange
	await openMap();
	const layer = (id: string) =>
		mapDouble.layers.get(id) as {
			filter: unknown;
			paint: Record<string, unknown>;
		};

	// Act
	await hoverStack([["branch-hits", named("branches", "n-c")]]);
	const line = layer("branch-selected").filter;
	await hoverStack([["link-hits", features("links")[0]]]);
	const link = layer("link-selected").filter;
	await hoverStack([["buses", named("buses", "North")]]);
	const bus = layer("bus-selection").filter;
	await hoverStack([]);

	// Assert
	expect(line).toEqual([
		"any",
		["get", "selected"],
		["all", ["==", ["get", "name"], "n-c"], ["==", ["get", "type"], "line"]],
	]);
	expect(link).toEqual([
		"any",
		["get", "selected"],
		["all", ["==", ["get", "name"], features("links")[0]?.properties.name]],
	]);
	expect(bus).toEqual([
		"all",
		["get", "shown"],
		["any", ["get", "selected"], ["all", ["==", ["get", "name"], "North"]]],
	]);
	expect(layer("branch-selected").filter).toEqual([
		"any",
		["get", "selected"],
		false,
	]);
	expect(layer("branch-selected").paint["line-opacity"]).toEqual([
		"*",
		["case", ["get", "selected"], 1, HOVER_OPACITY],
		["case", ["get", "selected"], 1, ["get", "fade"]],
	]);
});

test("hovering a bus rings it in the foreground over a halo, and only a selection rings it in the accent", async () => {
	// Arrange
	const root = document.documentElement.style;
	root.setProperty("--ring", "#3568d6");
	root.setProperty("--foreground", "#1c1917");
	root.setProperty("--card", "#ffffff");
	onTestFinished(() => {
		for (const name of ["--ring", "--foreground", "--card"])
			root.removeProperty(name);
	});
	await openMap();
	const layer = (id: string) =>
		mapDouble.layers.get(id) as {
			filter: unknown;
			paint: Record<string, unknown>;
		};

	// Act
	await hoverStack([["buses", named("buses", "North")]]);
	const casing = layer("bus-hover");
	const ring = layer("bus-selection");
	await hoverStack([]);

	// Assert
	expect(casing.filter).toEqual([
		"all",
		["get", "shown"],
		["!", ["get", "selected"]],
		["all", ["==", ["get", "name"], "North"]],
	]);
	expect(casing.paint).toMatchObject({
		"circle-radius": ring.paint["circle-radius"],
		"circle-stroke-color": "#ffffff",
		"circle-stroke-width": 4,
	});
	expect(ring.paint).toMatchObject({
		"circle-stroke-color": ["case", ["get", "selected"], "#3568d6", "#1c1917"],
		"circle-stroke-width": 2,
	});
	expect(layer("bus-hover").filter).toEqual([
		"all",
		["get", "shown"],
		["!", ["get", "selected"]],
		false,
	]);
});

test("hovering a bubble rings it in the selection colour", async () => {
	// Arrange
	mapDouble.camera.zoom = 2;
	serveMap(networkMap({ buses: DENSE_BUSES }));
	await openMap(`${NETWORK}/map`);
	const [bubble] = features("bubbles");
	const stroke = () =>
		(mapDouble.layers.get("bubbles") as { paint: Record<string, unknown> })
			.paint["circle-stroke-color"] as unknown[];

	// Act
	await hoverStack([["bubbles", bubble]]);

	// Assert
	expect(stroke()[1]).toEqual([
		"all",
		["==", ["get", "id"], bubble?.properties.id],
	]);

	// Act
	await hoverStack([]);

	// Assert
	expect(stroke()[1]).toBe(false);
});

test("the selection and its kept buses are drawn above the bubbles and their counts", async () => {
	// Arrange
	mapDouble.camera.zoom = 2;
	serveMap(
		networkMap({
			buses: DENSE_BUSES,
			generators: [{ name: "g", bus: "b055", carrier: "wind", p_nom: 10 }],
		}),
	);
	await openMap(`${NETWORK}/map?selected=generators/g`);

	// Act
	const order = [...mapDouble.layers.keys()];

	// Assert
	expect(order).toEqual(
		expect.arrayContaining(["bubbles", "bubble-counts", "marker-marks"]),
	);
	const top = Math.max(
		order.indexOf("bubbles"),
		order.indexOf("bubble-counts"),
	);
	const above = [
		"branch-selection",
		"branch-selected",
		"link-selection",
		"link-selected",
		"transformer-symbols-selected",
		"link-arrows-selected",
		"bus-dots-kept",
		"bus-dot-labels-kept",
		"bus-kept",
		"bus-selection",
		"markers-kept",
		"marker-marks-kept",
		"marker-ring",
	];
	for (const id of above) expect(order.indexOf(id)).toBeGreaterThan(top);
	expect(order.slice(top + 1)).toEqual([...ABOVE_BUBBLES, "marker-ring"]);
	expect(order.indexOf("marker-marks")).toBeLessThan(top);
	expect(
		features("markers").find((f) => f.properties.selected)?.properties.kept,
	).toBe(true);
});

test("a click on a kept bus where it overlaps a bubble picks the bus", async () => {
	// Arrange
	mapDouble.camera.zoom = 2;
	serveMap(
		networkMap({
			buses: DENSE_BUSES,
			generators: [{ name: "g", bus: "b055", carrier: "wind", p_nom: 10 }],
		}),
	);
	await openMap(`${NETWORK}/map?selected=generators/g`);
	const [bubble] = features("bubbles");
	const bus = features("buses").find((f) => f.properties.kept);
	const stack: [string, DrawnFeature | undefined][] = [
		["bus-kept", bus],
		["bubbles", bubble],
	];

	// Act
	underAll(stack);
	clickAt();

	// Assert
	expect(mapDouble.ref.easeTo).not.toHaveBeenCalled();
	expect(await inspector("b055")).toBeVisible();
});

test("hover and click agree that a selected line's halo above a bubble wins", async () => {
	// Arrange
	mapDouble.camera.zoom = 2;
	serveMap(
		networkMap({
			buses: DENSE_BUSES,
			lines: [{ name: "l", bus0: "b000", bus1: "b055" }],
		}),
	);
	await openMap(`${NETWORK}/map?selected=lines/l`);
	const stack: [string, DrawnFeature | undefined][] = [
		["branch-selection", named("branches", "l")],
		["bubbles", features("bubbles")[0]],
	];

	// Act
	await hoverStack(stack);

	// Assert
	expect(within(screen.getByRole("tooltip")).getByText("l")).toBeVisible();
});

test("a merged line is hovered but not clicked", async () => {
	// Arrange
	mapDouble.camera.zoom = 2;
	serveMap(
		networkMap({
			buses: DENSE_BUSES,
			lines: [{ name: "l", bus0: "b000", bus1: "b055" }],
		}),
	);
	const { router } = await openMap(`${NETWORK}/map?selected=buses/b055`);
	const stack: [string, DrawnFeature | undefined][] = [
		["merged-hits", features("merged")[0]],
	];

	// Act
	await hoverStack(stack);
	underAll(stack);
	clickAt();

	// Assert
	expect(screen.getByRole("tooltip")).toHaveTextContent("1 line");
	expect(router.state.location.search).toEqual({ selected: "buses/b055" });
});

test("an extra link port follows its base field, named and measured as it is", async () => {
	// Arrange
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ params }) => ({
			component_type: String(params.type),
			url_token: String(params.type),
			fields:
				params.type === "links"
					? [
							field("delay", {
								display_name: "Delay",
								unit: "h",
								value_type: "int",
							}),
						]
					: (FIELDS[String(params.type)] ?? []),
			display: {
				glyph: "link",
				rank: 0,
				visibility: "always",
				section: { slug: "other", rank: 0 },
				parent: null,
			},
			port_families:
				params.type === "links"
					? [
							{
								name: "delay",
								members: "delay2, delay3, …",
								pattern: "^delay(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
								base: "delay",
								input: true,
								references: null,
							},
						]
					: [],
			referenced_by: [],
		})),
		getListComponentsMockHandler({
			version_id: "v2",
			items: [{ component_type: "Link", name: "hvdc", delay: 1, delay2: 4000 }],
			total: 1,
			limit: null,
			offset: 0,
		}),
	);
	await openMap();

	// Act
	click("link-hits", named("links", "hvdc"));

	// Assert
	const panel = within(await editor("hvdc"));
	const port = await panel.findByRole("textbox", { name: /^delay2$/ });
	expect(port).toHaveValue("4000");
	expect(
		within(
			port.closest<HTMLElement>('[data-slot="field"]') as HTMLElement,
		).getByText("h"),
	).toBeVisible();
	expect(
		panel.getAllByRole("textbox").map((box) => box.getAttribute("id")),
	).toEqual([
		panel.getByRole("textbox", { name: "Name" }).id,
		panel.getByRole("textbox", { name: /^delay$/ }).id,
		port.id,
	]);
	expect(panel.queryByRole("button", { name: "Other" })).toBeNull();
});

test("a version route named other than by its id keeps the inspector open, and another version closes it", async () => {
	// Arrange
	const { router } = await openMap(`${NETWORK}/versions/@latest/map`);
	click("buses", named("buses", "North"));
	await inspector("North");

	// Act
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

	// Assert
	expect(screen.getByRole("complementary", { name: "North" })).toBeVisible();

	// Act
	act(() =>
		router.history.push(`${NETWORK}/versions/v1/map?selected=buses/North`),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("complementary", { name: "North" })).toBeNull(),
	);
});

test("an inspector's rows at a fixed version never go stale and are never dropped from the cache", async () => {
	// Arrange
	const { queryClient } = await openMap();

	// Act
	click("buses", named("buses", "North"));
	await within(await inspector("North")).findByRole("textbox", {
		name: /^v_nom$/,
	});

	// Assert
	// The Split table observes the same rows with its own options.
	const rows = queryClient
		.getQueryCache()
		.findAll({
			predicate: (query) =>
				String(query.queryKey[0]).includes("/components/buses"),
		})
		.find((query) =>
			query.observers.some(
				(observer) => observer.options.staleTime === "static",
			),
		);
	expect(rows?.gcTime).toBe(Number.POSITIVE_INFINITY);
});

test("the inspector takes focus when it opens, not when the selection moves", async () => {
	// Arrange
	await openMap();
	click("buses", named("buses", "North"));
	const panel = await inspector("North");
	await waitFor(() => expect(panel).toHaveFocus());
	const map = screen.getByRole("region", { name: "Network map" });
	act(() => map.focus());

	// Act
	click("branch-lines", named("branches", "n-c"));
	await inspector("n-c");

	// Assert
	expect(map).toHaveFocus();
});

test("a year reads without a thousands separator", async () => {
	// Arrange
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ params }) => ({
			component_type: String(params.type),
			url_token: String(params.type),
			fields: [
				field("build_year", {
					display_name: "Build year",
					unit: "year",
					value_type: "int",
				}),
			],
			display: {
				glyph: "node",
				rank: 0,
				visibility: "always",
				section: { slug: "other", rank: 0 },
				parent: null,
			},
			port_families: [],
			referenced_by: [],
		})),
		getListComponentsMockHandler(() => ({
			version_id: "v2",
			items: [{ component_type: "Bus", name: "North", build_year: 2030 }],
			total: 1,
			limit: null,
			offset: 0,
		})),
	);
	await openMap();

	// Act
	click("buses", named("buses", "North"));

	// Assert
	const panel = within(await inspector("North"));
	expect(
		await panel.findByRole("textbox", { name: /^build_year$/ }),
	).toHaveValue("2030");
});

test("a version the warehouse no longer holds leaves the current map in place, with Try again in the panel", async () => {
	// Arrange
	server.use(
		http.get("*/projects/:project/networks/:name/components/:type", () =>
			HttpResponse.json(
				{
					type: "/problems/version-not-found",
					title: "Version not found",
					status: 404,
				},
				{
					status: 404,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
	await openMap();

	// Act
	click("buses", named("buses", "North"));

	// Assert
	await waitFor(async () =>
		expect(
			within(await inspector("North")).getByRole("button", {
				name: "Try again",
			}),
		).toBeVisible(),
	);
	expect(
		screen.queryByRole("heading", { name: "Page not found" }),
	).not.toBeInTheDocument();
});

test("a refresh that leaves nothing to draw closes the inspector", async () => {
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
				? { ...networkMap({ buses: [] }), version_id: "v3" }
				: { ...SMALL, version_id: "v2" };
		}),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await screen.findByTestId("map");
	click("buses", named("buses", "North"));
	await inspector("North");

	// Act
	current = "v3";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);

	// Assert
	expect(await screen.findByText("This network has no buses")).toBeVisible();
	expect(useInspector.getState().target).toBeNull();
});

test("a field held only as a time series shows without opening its group, a port among them", async () => {
	// Arrange
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ params }) => ({
			component_type: String(params.type),
			url_token: String(params.type),
			fields:
				params.type === "links"
					? [
							field("efficiency", {
								display_name: "Efficiency",
								default_rank: null,
							}),
						]
					: (FIELDS[String(params.type)] ?? []),
			display: {
				glyph: "link",
				rank: 0,
				visibility: "always",
				section: { slug: "other", rank: 0 },
				parent: null,
			},
			port_families:
				params.type === "links"
					? [
							{
								name: "efficiency",
								members: "efficiency2, efficiency3, …",
								pattern: "^efficiency(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
								base: "efficiency",
								input: true,
								references: null,
							},
						]
					: [],
			referenced_by: [],
		})),
		getListComponentsMockHandler({
			version_id: "v2",
			items: [{ component_type: "Link", name: "hvdc" }],
			total: 1,
			limit: null,
			offset: 0,
		}),
		getGetNetworkSeriesIndexMockHandler({
			version_id: "v2",
			series: {
				links: { efficiency: { hvdc: 8760 }, efficiency2: { hvdc: 8760 } },
			},
		}),
	);
	await openMap();

	// Act
	click("link-hits", named("links", "hvdc"));

	// Assert
	const panel = within(await editor("hvdc"));
	for (const label of ["efficiency", "efficiency2"])
		expect(
			(await panel.findAllByText(label))[0]?.closest("div")?.parentElement,
		).toHaveTextContent("8,760 steps");
	expect(panel.getByRole("button", { name: /^Basics/ })).toHaveAttribute(
		"aria-expanded",
		"false",
	);
});

test("a selection that is not text selects nothing", async () => {
	// Arrange
	await openMap(`${NETWORK}/map?selected=123`);

	// Assert
	expect(screen.getByTestId("map")).toBeVisible();
	expect(screen.queryByRole("complementary")).toBeNull();
});

test("a hovered line does not cover a bubble it crosses", async () => {
	// Arrange
	mapDouble.camera.zoom = 2;
	serveMap(
		networkMap({
			buses: [
				...DENSE_BUSES,
				{ name: "west", x: -60, y: 47.55 },
				{ name: "east", x: 70, y: 47.55 },
			],
			lines: [{ name: "l", bus0: "west", bus1: "east" }],
		}),
	);
	await openMap();
	expect(named("branches", "l")).toBeDefined();
	const stack: [string, DrawnFeature | undefined][] = [
		["branch-selected", named("branches", "l")],
		["bubbles", features("bubbles")[0]],
	];

	// Act
	await hoverStack(stack);
	underAll(stack);
	clickAt();

	// Assert
	expect(screen.getByRole("tooltip")).toHaveTextContent("buses");
	expect(mapDouble.ref.easeTo).toHaveBeenCalled();
});

test("a click on a feature from the last drawing keeps the selection", async () => {
	// Arrange
	const { router } = await openMap(`${NETWORK}/map?selected=buses/North`);
	const north = named("buses", "North");

	// Act
	click(
		"buses",
		north && { ...north, properties: { ...north.properties, drawing: -1 } },
	);

	// Assert
	await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
	expect(router.state.location.search).toEqual({ selected: "buses/North" });
});

test("Back to another selection keeps focus in the inspector, so Esc still closes it", async () => {
	// Arrange
	const { router } = await openMap();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	click("buses", named("buses", "North"));
	await inspector("North");
	click("branch-hits", named("branches", "n-c"));
	within(await inspector("n-c"))
		.getByRole("button", { name: "Close" })
		.focus();

	// Act
	act(() => router.history.back());

	// Assert
	const north = await inspector("North");
	await waitFor(() =>
		expect(north.contains(document.activeElement)).toBe(true),
	);
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBeVisible();
});

test("a selected transformer joining buses at one spot keeps that spot out of a bubble", async () => {
	// Arrange
	mapDouble.camera.zoom = 2;
	const dense = networkMap({
		buses: [...DENSE_BUSES, { name: "twin", x: 6, y: 47.5 }],
		transformers: [{ name: "t", bus0: "b000", bus1: "twin" }],
	});

	// Act
	serveMap(dense);
	await openMap(`${NETWORK}/map?selected=transformers/t`);

	// Assert
	expect(features("bubbles").length).toBeGreaterThan(0);
	expect(features("buses")).toHaveLength(1);
});

test("when the network moves on, focus in a field moves to the inspector, so Esc still closes it", async () => {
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
		...mapHandlers(({ request }) => ({
			...SMALL,
			version_id: new URL(request.url).searchParams.get("version") ?? "v2",
		})),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await screen.findByTestId("map");
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	click("buses", named("buses", "North"));
	const panel = within(await inspector("North"));
	const voltage = await panel.findByRole("textbox", {
		name: /^v_nom$/,
	});
	act(() => voltage.focus());

	// Act
	current = "v3";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);
	await settleAt(queryClient, "v3");
	await waitFor(() =>
		expect(
			queryClient.getQueryData(
				getListComponentsQueryKey("gb", "zonal", "buses", { version: "v3" }),
			),
		).toBeDefined(),
	);

	// Assert
	expect(
		screen.getByRole("complementary").contains(document.activeElement),
	).toBe(true);
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBeVisible();
});

test("Try again that succeeds keeps focus in the inspector, so the first Esc closes it", async () => {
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
	click("buses", named("buses", "North"));
	const panel = within(await inspector("North"));
	fail = false;

	// Act
	await userEvent.click(
		await panel.findByRole("button", { name: "Try again" }),
	);
	await panel.findByRole("textbox", { name: /^v_nom$/ });
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
});

test("a refresh that turns the focused field into a time series keeps focus in the inspector, in Full view", async () => {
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
		...mapHandlers(({ request }) => ({
			...SMALL,
			version_id: new URL(request.url).searchParams.get("version") ?? "v2",
		})),
		getGetNetworkSeriesIndexMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version") ?? "v2";
			const held: Record<string, number> = version === "v3" ? { North: 1 } : {};
			return { version_id: version, series: { buses: { v_nom: held } } };
		}),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await screen.findByTestId("map");
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	click("buses", named("buses", "North"));
	const panel = within(await editor("North"));
	const voltage = await panel.findByRole("textbox", {
		name: /^v_nom$/,
	});
	act(() => voltage.focus());

	// Act
	current = "v3";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);
	await settleAt(queryClient, "v3");
	await panel.findByText("1 step");
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
	expect(screen.getByRole("dialog", { name: "Map, full view" })).toBeVisible();
});

test("a component deleted when the network moves on keeps focus in the inspector, and Esc closes it", async () => {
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
		...mapHandlers(({ request }) => ({
			...SMALL,
			version_id: new URL(request.url).searchParams.get("version") ?? "v2",
		})),
		getListComponentsMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version") ?? "v2";
			const items = (ROWS.buses ?? []).filter(
				(row) => version === "v2" || row.name !== "North",
			);
			return { version_id: version, items, total: 0, limit: null, offset: 0 };
		}),
	);
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/map`,
	});
	await screen.findByTestId("map");
	click("buses", named("buses", "North"));
	const aside = await inspector("North");
	const voltage = await within(aside).findByRole("textbox", {
		name: /^v_nom$/,
	});
	act(() => voltage.focus());

	// Act
	current = "v3";
	await act(async () =>
		queryClient.invalidateQueries({
			queryKey: getGetNetworkQueryKey("gb", "zonal"),
		}),
	);
	await settleAt(queryClient, "v3");
	await within(aside).findByText("Component not found");

	// Assert
	expect(aside).toContainElement(document.activeElement as HTMLElement);
	await userEvent.keyboard("{Escape}");
	await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
});

describe("the draft", () => {
	const seed = (entries: unknown[]) =>
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
			baseVersion: "v2",
			entries,
			series: {},
		});

	const fieldOf = (control: HTMLElement) =>
		control.closest<HTMLElement>('[data-slot="field"]') as HTMLElement;

	test("the form opens on a drafted value, marked as changed", async () => {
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
		await openMap();

		// Act
		click("branch-lines", named("branches", "n-c"));

		// Assert
		const panel = within(await editor("n-c"));
		const power = await panel.findByRole("textbox", { name: /^s_nom$/ });
		expect(power).toHaveValue("700");
		expect(
			within(fieldOf(power)).getByText("Edited in your draft"),
		).toHaveClass("sr-only");
		expect(fieldOf(power).querySelector("[data-drafted]")).not.toBeNull();
		const extendable = panel.getByRole("switch", {
			name: /^s_nom_extendable$/,
		});
		expect(fieldOf(extendable).querySelector("[data-drafted]")).toBeNull();
	});

	test("a rename elsewhere in the draft shows in the fields that name it, marked", async () => {
		// Arrange
		serveBus0Renamed();
		await openMap();

		// Act
		click("branch-lines", named("branches", "n-c"));

		// Assert
		const panel = within(await editor("n-c"));
		const bus = await panel.findByRole("combobox", { name: /^bus0$/ });
		expect(bus).toHaveValue("North2");
		expect(fieldOf(bus).querySelector("[data-drafted]")).not.toBeNull();
	});

	const RENAME_NORTH = {
		op: "update",
		type: "buses",
		name: "North",
		patch: { name: "North2" },
		before: { name: "North" },
	} as const;

	// The map waits for the framework's types to draw a draft that renames, so a test
	// of the panel's own wait drafts the rename once the map is drawn.
	function serveBus0Renamed(seeded = true) {
		serveNetwork({
			fields: {
				...FIELDS,
				lines: (FIELDS.lines ?? []).map((each) =>
					each.name === "bus0"
						? {
								...each,
								references: {
									kind: "component",
									component_types: ["Bus"],
									type_from_field: null,
									component_type: null,
									strength: null,
									also_catalogue: false,
								},
							}
						: each,
				),
			},
			rows: {
				...ROWS,
				lines: [{ component_type: "Line", name: "n-c", bus0: "North" }],
			},
		});
		if (seeded) seed([RENAME_NORTH]);
	}

	test("the form waits for the framework's types, so a field that names a renamed component opens on the rename", async () => {
		// Arrange
		serveBus0Renamed(false);
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		onTestFinished(release);
		let asked = false;
		server.use(
			getListFrameworkComponentTypesMockHandler(async () => {
				asked = true;
				await held;
				return { items: PYPSA };
			}),
		);
		await openMap();

		// Act
		click("branch-lines", named("branches", "n-c"));
		const panel = within(await inspector("n-c"));
		await waitFor(() => expect(asked).toBe(true));
		act(() => {
			writeDraft("gb", "zonal", { baseVersion: "v2", entries: [RENAME_NORTH] });
		});
		await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));

		// Assert
		expect(panel.queryAllByRole("combobox")).toEqual([]);
		expect(
			screen.queryByRole("complementary", { name: "Edit n-c" }),
		).toBeNull();

		// Act
		release();

		// Assert
		const form = within(await editor("n-c"));
		expect(form.getByRole("combobox", { name: /^bus0$/ })).toHaveValue(
			"North2",
		);
	});

	test("a failed read of the framework's types offers Try again, after which a field that names a renamed component shows the rename", async () => {
		// Arrange
		serveBus0Renamed(false);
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
		await openMap();

		// Act
		click("branch-lines", named("branches", "n-c"));
		const panel = within(await inspector("n-c"));
		await waitFor(() => expect(asked).toBe(true));
		act(() => {
			writeDraft("gb", "zonal", { baseVersion: "v2", entries: [RENAME_NORTH] });
		});
		release();
		const retry = await panel.findByRole("button", { name: "Try again" });
		failing = false;
		await userEvent.click(retry);

		// Assert
		const form = within(await editor("n-c"));
		expect(form.getByRole("combobox", { name: /^bus0$/ })).toHaveValue(
			"North2",
		);
	});

	test("the form of a component the draft renames opens on its draft name, with Saved as", async () => {
		// Arrange
		seed([
			{
				op: "update",
				type: "lines",
				name: "n-c",
				patch: { name: "n-c new" },
				before: { name: "n-c" },
			},
		]);
		await openMap();

		// Act
		click("branch-lines", named("branches", "n-c new"));

		// Assert
		const panel = within(await editor("n-c new"));
		expect(await panel.findByRole("textbox", { name: "Name" })).toHaveValue(
			"n-c new",
		);
		expect(panel.getByText("Saved as n-c")).toBeVisible();
	});

	test("a reload onto a selection the draft renamed opens it under its draft name", async () => {
		// Arrange
		seed([
			{
				op: "update",
				type: "lines",
				name: "n-c",
				patch: { name: "n-c new" },
				before: { name: "n-c" },
			},
		]);
		const { router } = await openMap(`${NETWORK}/map?selected=lines/n-c`);

		// Act
		act(() => fireMapEvent("onLoad", {}));

		// Assert
		const panel = within(await editor("n-c new"));
		expect(await panel.findByRole("textbox", { name: "Name" })).toHaveValue(
			"n-c new",
		);
		expect(panel.getByText("Saved as n-c")).toBeVisible();
		expect(named("branches", "n-c new")?.properties.selected).toBe(true);
		expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
	});

	test("a component deleted in the draft says so from its address and offers no Edit", async () => {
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
		await openMap(`${NETWORK}/map?selected=lines/n-c`);

		// Act
		act(() => fireMapEvent("onLoad", {}));

		// Assert
		const panel = within(await inspector("n-c"));
		expect(await panel.findByText("Deleted in the draft")).toBeVisible();
		expect(panel.queryByRole("button", { name: "Edit" })).toBeNull();
	});

	test("a component added in the draft opens view only from its address", async () => {
		// Arrange
		seed([
			{
				op: "create",
				type: "generators",
				name: "G9",
				body: { bus: "North", p_nom: 50 },
			},
		]);
		await openMap(`${NETWORK}/map?selected=generators/G9`);

		// Act
		act(() => fireMapEvent("onLoad", {}));

		// Assert
		const panel = within(await inspector("G9"));
		expect(await panel.findByRole("textbox", { name: /^p_nom$/ })).toHaveValue(
			"50",
		);
		expect(
			panel.getByText("Added in the draft; edit it in Components"),
		).toBeVisible();
		expect(panel.queryByText("Component not found")).toBeNull();
		expect(panel.queryByRole("button", { name: "Edit" })).toBeNull();
	});

	test("an earlier version shows no draft and says it is read-only", async () => {
		// Arrange
		seed([
			{
				op: "update",
				type: "buses",
				name: "North",
				patch: { v_nom: 400 },
				before: { v_nom: 380 },
			},
		]);
		// Read already, as after a visit to the latest version.
		await loadDraft("gb", "zonal");
		serveMap({ ...SMALL, version_id: "v1" });
		await openMap(`${NETWORK}/versions/v1/map`);

		// Act
		click("buses", named("buses", "North"));

		// Assert
		const panel = within(await inspector("North"));
		const voltage = await panel.findByRole("textbox", {
			name: /^v_nom$/,
		});
		expect(voltage).toHaveValue("380");
		expect(panel.queryByText("Edited in your draft")).toBeNull();
		expect(panel.getByText("An earlier version is read-only.")).toBeVisible();
	});
});

describe("editing", () => {
	beforeEach(() => {
		// A line names its bus, which Apply requires.
		serveNetwork({
			fields: {
				...FIELDS,
				lines: (FIELDS.lines ?? []).map((each) =>
					each.name === "bus0" ? { ...each, value_type: "string" } : each,
				),
			},
			rows: {
				...ROWS,
				lines: [
					{
						component_type: "Line",
						name: "n-c",
						bus0: "North",
						s_nom: 1490.4,
						s_nom_extendable: true,
					},
				],
			},
		});
	});

	const stored = async () => {
		await act(async () => draftsSettled());
		return storedInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"));
	};

	// Opens n-c's panel, which opens in its form, and gives the panel.
	const editLine = async () => {
		click("branch-lines", named("branches", "n-c"));
		return editor("n-c");
	};

	const typePower = async (aside: HTMLElement, text: string) => {
		const power = await within(aside).findByRole("textbox", {
			name: /^s_nom$/,
		});
		await userEvent.clear(power);
		await userEvent.type(power, text);
		return power;
	};

	const discardPrompt = () =>
		screen.findByRole("dialog", { name: "Discard your input?" });

	test("on the latest version the inspector opens in the form, with no Edit or Cancel", async () => {
		// Arrange
		await openMap();

		// Act
		click("branch-lines", named("branches", "n-c"));

		// Assert
		const panel = within(await editor("n-c"));
		expect(await panel.findByRole("textbox", { name: /^s_nom$/ })).toHaveValue(
			"1490.4",
		);
		expect(panel.queryByRole("button", { name: "Edit" })).toBeNull();
		expect(panel.queryByRole("button", { name: "Cancel" })).toBeNull();
	});

	test("Apply to draft keeps the form open, showing the applied value", async () => {
		// Arrange
		await openMap();
		const aside = await editLine();
		await typePower(aside, "700");

		// Act
		await userEvent.click(
			within(aside).getByRole("button", { name: "Apply to draft" }),
		);

		// Assert
		await stored();
		const panel = within(aside);
		expect(
			await panel.findByRole("heading", { name: "Edit n-c" }),
		).toBeVisible();
		expect(panel.getByRole("textbox", { name: /^s_nom$/ })).toHaveValue("700");
		expect(panel.queryByRole("button", { name: "Edit" })).toBeNull();
	});

	test("Escape with input asks Discard your input?, and Discard closes the inspector", async () => {
		// Arrange
		const { router } = await openMap();
		const aside = await editLine();
		await typePower(aside, "700");

		// Act
		await userEvent.keyboard("{Escape}");
		await userEvent.click(
			within(await discardPrompt()).getByRole("button", { name: "Discard" }),
		);

		// Assert
		await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
		expect(router.state.location.search).toEqual({});
		expect(await stored()).toBeUndefined();
	});

	test("with nothing typed, the form goes when the draft deletes its component", async () => {
		// Arrange
		await openMap();
		const aside = await editLine();
		await within(aside).findByRole("textbox", { name: /^s_nom$/ });

		// Act
		act(() => {
			updateDraft("gb", "zonal", "v2", (draft) => ({
				...draft,
				entries: [
					...draft.entries,
					{
						op: "delete",
						type: "lines",
						name: "n-c",
						cascade: false,
						referrers: [],
					},
				],
			}));
		});

		// Assert
		const panel = within(await inspector("n-c"));
		expect(await panel.findByText("Deleted in the draft")).toBeVisible();
		expect(
			screen.queryByRole("complementary", { name: "Edit n-c" }),
		).toBeNull();
	});

	test("with nothing typed, the form gives way to the read-only view when the same component opens at an earlier version", async () => {
		// Arrange
		await openMap();
		const aside = await editLine();
		await within(aside).findByRole("textbox", { name: /^s_nom$/ });
		const open = useInspector.getState().target;
		if (open === null) throw new Error("the inspector is closed");

		// Act
		act(() =>
			useInspector.getState().open({ ...open, version: "v1", pinned: "v1" }),
		);

		// Assert
		const panel = within(await inspector("n-c"));
		expect(
			await panel.findByRole("textbox", { name: /^s_nom$/ }),
		).toHaveAttribute("readonly");
		expect(
			screen.queryByRole("complementary", { name: "Edit n-c" }),
		).toBeNull();
	});

	test("Apply to draft keeps a group on All, and the panel where it was scrolled to", async () => {
		// Arrange
		await openMap();
		const aside = await editLine();
		await within(aside).findByRole("textbox", { name: /^s_nom$/ });
		const groups = (expanded: boolean) =>
			within(aside)
				.getAllByRole("button", { expanded })
				.filter((each) => each.querySelector("span[id]") !== null);
		const [group] = groups(false);
		const title = group?.querySelector("span[id]")?.textContent;
		if (group === undefined || !title)
			throw new Error("the form drew no group");
		await userEvent.click(group);
		await typePower(aside, "700");
		const viewport = () =>
			aside.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]');
		const scrolled = viewport();
		if (scrolled === null) throw new Error("the form has no scroll area");
		scrolled.scrollTop = 120;
		fireEvent.scroll(scrolled);

		// Act
		await userEvent.click(
			within(aside).getByRole("button", { name: "Apply to draft" }),
		);

		// Assert
		await stored();
		await waitFor(() =>
			expect(
				within(
					within(aside)
						.getByRole("textbox", { name: /^s_nom$/ })
						.closest<HTMLElement>('[data-slot="field"]') as HTMLElement,
				).getByText("Edited in your draft"),
			).toBeInTheDocument(),
		);
		expect(
			groups(true).map((each) => each.querySelector("span[id]")?.textContent),
		).toContain(title);
		expect(viewport()).not.toBe(scrolled);
		expect(viewport()?.scrollTop).toBe(120);
	});

	test("with nothing typed, a draft change to another component leaves the form and its groups as they are", async () => {
		// Arrange
		await openMap();
		const aside = await editLine();
		await within(aside).findByRole("textbox", { name: /^s_nom$/ });
		const [group] = within(aside).getAllByRole("button", { expanded: false });
		if (group === undefined) throw new Error("the form drew no group");
		await userEvent.click(group);
		expect(group).toHaveAttribute("aria-expanded", "true");

		// Act
		act(() => {
			updateDraft("gb", "zonal", "v2", (draft) => ({
				...draft,
				entries: [
					...draft.entries,
					{
						op: "update",
						type: "buses",
						name: "North",
						patch: { v_nom: 400 },
						before: { v_nom: 380 },
					},
				],
			}));
		});

		// Assert
		await waitFor(async () =>
			expect(
				((await stored()) as { entries?: unknown[] })?.entries,
			).toHaveLength(1),
		);
		expect(group).toBeInTheDocument();
		expect(group).toHaveAttribute("aria-expanded", "true");
	});

	test("a draft on a version the network has moved past keeps the inspector read-only", async () => {
		// Arrange
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
			baseVersion: "v1",
			entries: [
				{
					op: "update",
					type: "buses",
					name: "North",
					patch: { v_nom: 400 },
					before: { v_nom: 380 },
				},
			],
			series: {},
		});
		await openMap();

		// Act
		click("branch-lines", named("branches", "n-c"));

		// Assert
		const panel = within(await inspector("n-c"));
		expect(await panel.findByText("s_nom")).toBeVisible();
		await settle();
		expect(
			screen.queryByRole("complementary", { name: "Edit n-c" }),
		).toBeNull();
		expect(panel.queryByRole("button", { name: "Apply to draft" })).toBeNull();
	});

	test("an earlier version's panel has no Edit", async () => {
		// Arrange
		serveMap({ ...SMALL, version_id: "v1" });
		await openMap(`${NETWORK}/versions/v1/map`);

		// Act
		click("branch-lines", named("branches", "n-c"));

		// Assert
		const panel = within(await inspector("n-c"));
		await panel.findByRole("textbox", { name: /^s_nom$/ });
		expect(panel.getByText("An earlier version is read-only.")).toBeVisible();
		expect(panel.queryByRole("button", { name: "Edit" })).toBeNull();
	});

	test("a reader's panel has no Edit", async () => {
		// Arrange
		holdElsewhere("conductor.draft/gb/zonal");
		await openMap();
		await screen.findByText("Editing in another tab");

		// Act
		click("branch-lines", named("branches", "n-c"));

		// Assert
		const panel = within(await inspector("n-c"));
		await panel.findAllByRole("button", { name: "About Nominal power" });
		await settle();
		expect(
			screen.queryByRole("complementary", { name: "Edit n-c" }),
		).toBeNull();
		expect(panel.queryByRole("button", { name: "Edit" })).toBeNull();
	});

	test("an Edit open when another tab takes the network over leaves edit mode", async () => {
		// Arrange
		await openMap();
		const editing = await editLine();
		const aside = within(editing);
		await typePower(editing, "900");

		// Act
		await act(async () => {
			void anotherTab()
				.locks.request(
					"conductor.draft/gb/zonal",
					{ steal: true },
					() => new Promise<void>(() => {}),
				)
				.catch(() => undefined);
		});

		// Assert
		await waitFor(() =>
			expect(aside.queryByRole("heading", { name: "Edit n-c" })).toBeNull(),
		);
		expect(aside.queryByRole("button", { name: "Edit" })).toBeNull();
		click("buses", named("buses", "North"));
		expect(await inspector("North")).toBeVisible();
		expect(
			screen.queryByRole("dialog", { name: "Discard your input?" }),
		).toBeNull();
	});

	test("a navigation held by Discard your input? goes ahead when another tab takes the network over", async () => {
		// Arrange
		const { router } = await openMap();
		const editing = await editLine();
		await typePower(editing, "900");
		const going = router.navigate({ href: `${NETWORK}/components/lines` });
		await discardPrompt();

		// Act
		await act(async () => {
			void anotherTab()
				.locks.request(
					"conductor.draft/gb/zonal",
					{ steal: true },
					() => new Promise<void>(() => {}),
				)
				.catch(() => undefined);
		});

		// Assert
		await act(async () => going);
		expect(router.state.location.pathname).toBe(`${NETWORK}/components/lines`);
		expect(
			screen.queryByRole("dialog", { name: "Discard your input?" }),
		).toBeNull();
	});

	test("a field holding a series has Open in Edit, which opens that component's series on the Components tab", async () => {
		// Arrange
		server.use(
			getGetNetworkSeriesIndexMockHandler({
				version_id: "v2",
				series: { buses: { v_nom: { North: 8760 } } },
			}),
		);
		const { router } = await openMap();
		click("buses", named("buses", "North"));
		const aside = within(await editor("North"));
		expect(await aside.findByText("8,760 steps")).toBeVisible();

		// Act
		await userEvent.click(
			aside.getByRole("button", { name: "Open Nominal voltage, 8,760 steps" }),
		);

		// Assert
		await waitFor(() =>
			expect(router.history.location.pathname).toBe(
				`${NETWORK}/components/buses/series`,
			),
		);
		expect(
			Object.fromEntries(new URLSearchParams(router.history.location.search)),
		).toEqual({ attribute: "v_nom", name: "North", component: "North" });
	});

	const AXIS = ["2030-01-01T00:00:00", "2030-01-01T01:00:00"];
	// The unpinned read and the one pinned to a version answer with different axes, so
	// a query at the wrong version shows in what the form offers.
	const serveTimesteps = (axes: { current: string[]; pinned: string[] }) => {
		const served = { pinned: false };
		return {
			served,
			handler: getGetNetworkMockHandler(({ params, request }) => {
				const version = new URL(request.url).searchParams.get("version");
				if (version !== null) served.pinned = true;
				return getGetNetworkResponseMock({
					name: String(params.name),
					version_id: version ?? "v2",
					framework: "pypsa",
					timesteps: version === null ? axes.current : axes.pinned,
				});
			}),
		};
	};

	test("a field with a static value has Add series in Edit, which opens that component's series on the Components tab", async () => {
		// Arrange
		server.use(
			serveTimesteps({ current: [], pinned: AXIS }).handler,
			getGetFrameworkComponentTypeMockHandler(({ params }) => ({
				component_type: String(params.type),
				url_token: String(params.type),
				fields: (FIELDS[String(params.type)] ?? []).map((each) =>
					each.name === "v_nom"
						? { ...each, series_support: "optional" }
						: each,
				),
				display: {
					glyph: "link",
					rank: 0,
					visibility: "always",
					section: { slug: "other", rank: 0 },
					parent: null,
				},
				port_families: [],
				referenced_by: [],
			})),
		);
		const { router } = await openMap();
		click("buses", named("buses", "North"));
		const aside = within(await editor("North"));

		// Act
		await userEvent.click(
			await aside.findByRole("button", {
				name: "Add series for v_nom of North",
			}),
		);

		// Assert
		await waitFor(() =>
			expect(router.history.location.pathname).toBe(
				`${NETWORK}/components/buses/series`,
			),
		);
		expect(
			Object.fromEntries(new URLSearchParams(router.history.location.search)),
		).toEqual({ attribute: "v_nom", name: "North", component: "North" });
		await waitFor(() => expect(screen.queryByTestId("map")).toBeNull());
		await settle();
	});

	test("Edit offers no Add series once the draft deletes its component", async () => {
		// Arrange
		server.use(
			serveTimesteps({ current: [], pinned: AXIS }).handler,
			getGetFrameworkComponentTypeMockHandler(({ params }) => ({
				component_type: String(params.type),
				url_token: String(params.type),
				fields: (FIELDS[String(params.type)] ?? []).map((each) =>
					each.name === "v_nom"
						? { ...each, series_support: "optional" }
						: each,
				),
				display: {
					glyph: "link",
					rank: 0,
					visibility: "always",
					section: { slug: "other", rank: 0 },
					parent: null,
				},
				port_families: [],
				referenced_by: [],
			})),
		);
		const { router } = await openMap();
		click("buses", named("buses", "North"));
		const aside = within(await editor("North"));

		await aside.findByRole("button", {
			name: "Add series for v_nom of North",
		});
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
			baseVersion: "v2",
			entries: [
				{
					op: "delete",
					type: "buses",
					name: "North",
					cascade: false,
					referrers: [],
				},
			],
			series: {},
			stamp: "another-tab",
		});
		// Act
		const otherTab = new BroadcastChannel("conductor.drafts");
		otherTab.postMessage(draftKey("gb", "zonal"));
		otherTab.close();

		// Assert
		await waitFor(() =>
			expect(
				aside.queryByRole("button", { name: "Add series for v_nom of North" }),
			).toBeNull(),
		);
		expect(router.history.location.pathname).toBe(`${NETWORK}/map`);
		await settle();
	});

	test("a field with a static value has no Add series in Edit while the network has no timesteps", async () => {
		// Arrange
		const axes = serveTimesteps({ current: AXIS, pinned: [] });
		server.use(
			axes.handler,
			getGetFrameworkComponentTypeMockHandler(({ params }) => ({
				component_type: String(params.type),
				url_token: String(params.type),
				fields: (FIELDS[String(params.type)] ?? []).map((each) =>
					each.name === "v_nom"
						? { ...each, series_support: "optional" }
						: each,
				),
				display: {
					glyph: "link",
					rank: 0,
					visibility: "always",
					section: { slug: "other", rank: 0 },
					parent: null,
				},
				port_families: [],
				referenced_by: [],
			})),
		);
		await openMap();
		click("buses", named("buses", "North"));
		const aside = within(await editor("North"));

		// Assert
		await aside.findByRole("textbox", { name: /^v_nom$/ });
		await waitFor(() => expect(axes.served.pinned).toBe(true));
		await settle();
		expect(
			aside.queryByRole("button", { name: /^Add series for v_nom/ }),
		).toBeNull();
	});

	test("Apply to draft writes the draft and keeps the form open on it, and Undo takes it and the form back", async () => {
		// Arrange
		await openMap();
		const aside = await editLine();
		await typePower(aside, "700");

		// Act
		await userEvent.click(
			within(aside).getByRole("button", { name: "Apply to draft" }),
		);

		// Assert
		expect(await stored()).toMatchObject({
			entries: [
				{
					op: "update",
					type: "lines",
					name: "n-c",
					patch: { s_nom: 700 },
					before: { s_nom: 1490.4 },
				},
			],
		});
		expect(
			screen.getByRole("button", { name: /Draft · 1 change/ }),
		).toBeVisible();
		expect(
			screen.getByRole("button", { name: "Save and solve" }),
		).toBeVisible();
		await waitFor(() =>
			expect(
				within(
					within(aside)
						.getByRole("textbox", { name: /^s_nom$/ })
						.closest<HTMLElement>('[data-slot="field"]') as HTMLElement,
				).getByText("Edited in your draft"),
			).toBeInTheDocument(),
		);

		// Act
		await userEvent.click(
			screen.getByRole("button", { name: "Undo last edit" }),
		);

		// Assert
		expect(
			((await stored()) as { entries?: unknown[] } | undefined)?.entries ?? [],
		).toEqual([]);
		await waitFor(() =>
			expect(
				within(aside).getByRole("textbox", { name: /^s_nom$/ }),
			).toHaveValue("1490.4"),
		);
	});

	test("Undo from the top bar leaves focus outside the inspector while the form seeds again", async () => {
		// Arrange
		await openMap();
		const aside = await editLine();
		await typePower(aside, "700");
		await userEvent.click(
			within(aside).getByRole("button", { name: "Apply to draft" }),
		);
		const undo = screen.getByRole("button", { name: "Undo last edit" });
		await waitFor(() => expect(undo).toBeEnabled());

		// Act
		await userEvent.click(undo);

		// Assert
		await waitFor(() =>
			expect(
				within(aside).getByRole("textbox", { name: /^s_nom$/ }),
			).toHaveValue("1490.4"),
		);
		expect(aside).not.toContainElement(document.activeElement as HTMLElement);
	});

	test("a rename keeps the selection on the saved name, and the form shows the new name with Saved as", async () => {
		// Arrange
		const { router } = await openMap();
		const aside = await editLine();
		const name = within(aside).getByRole("textbox", { name: "Name" });
		await waitFor(() => expect(name).toBeEnabled());
		await userEvent.clear(name);
		await userEvent.type(name, "n-c new");

		// Act
		await userEvent.click(
			within(aside).getByRole("button", { name: "Apply to draft" }),
		);

		// Assert
		const panel = within(aside);
		expect(
			await panel.findByRole("heading", { name: "Edit n-c new" }),
		).toBeVisible();
		expect(panel.getByText("Saved as n-c")).toBeVisible();
		expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
		await waitFor(() =>
			expect(named("branches", "n-c new")?.properties.selected).toBe(true),
		);
	});

	test("a rename and a field change applied together are one Undo step, which the form follows", async () => {
		// Arrange
		await openMap();
		const aside = await editLine();
		const name = within(aside).getByRole("textbox", { name: "Name" });
		await waitFor(() => expect(name).toBeEnabled());
		await userEvent.clear(name);
		await userEvent.type(name, "n-c new");
		await typePower(aside, "700");
		await userEvent.click(
			within(aside).getByRole("button", { name: "Apply to draft" }),
		);
		const panel = within(aside);
		await panel.findByRole("heading", { name: "Edit n-c new" });
		await waitFor(() =>
			expect(panel.getByRole("textbox", { name: /^s_nom$/ })).toHaveValue(
				"700",
			),
		);

		// Act
		await userEvent.click(
			screen.getByRole("button", { name: "Undo last edit" }),
		);

		// Assert
		expect(
			((await stored()) as { entries?: unknown[] } | undefined)?.entries ?? [],
		).toEqual([]);
		expect(
			await panel.findByRole("heading", { name: "Edit n-c" }),
		).toBeVisible();
		await waitFor(() =>
			expect(
				within(aside).getByRole("textbox", { name: /^s_nom$/ }),
			).toHaveValue("1490.4"),
		);
	});

	test("an Apply that empties the draft is one Undo step, which puts the drafted value back in the draft and the form", async () => {
		// Arrange
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
			baseVersion: "v2",
			entries: [
				{
					op: "update",
					type: "lines",
					name: "n-c",
					patch: { s_nom: 700 },
					before: { s_nom: 1490.4 },
				},
			],
			series: {},
		});
		await openMap();
		const aside = await editLine();
		await typePower(aside, "1490.4");
		await userEvent.click(
			within(aside).getByRole("button", { name: "Apply to draft" }),
		);
		await waitFor(async () =>
			expect(
				((await stored()) as { entries?: unknown[] } | undefined)?.entries ??
					[],
			).toEqual([]),
		);

		// Act
		await userEvent.click(
			screen.getByRole("button", { name: "Undo last edit" }),
		);

		// Assert
		expect(await stored()).toMatchObject({
			entries: [{ name: "n-c", patch: { s_nom: 700 } }],
		});
		await waitFor(() =>
			expect(
				within(aside).getByRole("textbox", { name: /^s_nom$/ }),
			).toHaveValue("700"),
		);
	});

	test("Escape with input asks Discard your input? and Keep editing keeps it", async () => {
		// Arrange
		await openMap();
		const aside = await editLine();
		const power = await typePower(aside, "700");

		// Act
		await userEvent.keyboard("{Escape}");

		// Assert
		const prompt = await discardPrompt();

		// Act
		await userEvent.click(
			within(prompt).getByRole("button", { name: "Keep editing" }),
		);

		// Assert
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", { name: "Discard your input?" }),
			).toBeNull(),
		);
		expect(power).toHaveValue("700");
		expect(
			within(aside).getByRole("heading", { name: "Edit n-c" }),
		).toBeVisible();

		// Act
		await userEvent.keyboard("{Escape}");
		await userEvent.click(
			within(await discardPrompt()).getByRole("button", { name: "Discard" }),
		);

		// Assert
		await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
	});

	test("selecting another component with input asks first, and Discard moves on", async () => {
		// Arrange
		const { router } = await openMap();
		const aside = await editLine();
		const power = await typePower(aside, "700");

		// Act
		click("buses", named("buses", "North"));

		// Assert
		const prompt = await discardPrompt();
		expect(power).toBeVisible();
		expect(power).toHaveValue("700");
		expect(router.state.location.search).toEqual({ selected: "lines/n-c" });

		// Act
		await userEvent.click(
			within(prompt).getByRole("button", { name: "Discard" }),
		);

		// Assert
		expect(await inspector("North")).toBeVisible();
		expect(router.state.location.search).toEqual({ selected: "buses/North" });
	});

	test("a selection held by Discard your input? goes ahead when another tab takes the network over", async () => {
		// Arrange
		const { router } = await openMap();
		const aside = await editLine();
		await typePower(aside, "700");
		click("buses", named("buses", "North"));
		await discardPrompt();

		// Act
		await act(async () => {
			void anotherTab()
				.locks.request(
					"conductor.draft/gb/zonal",
					{ steal: true },
					() => new Promise<void>(() => {}),
				)
				.catch(() => undefined);
		});

		// Assert
		expect(await inspector("North")).toBeVisible();
		expect(router.state.location.search).toEqual({ selected: "buses/North" });
		expect(
			screen.queryByRole("dialog", { name: "Discard your input?" }),
		).toBeNull();
	});

	test("Back with input asks first", async () => {
		// Arrange
		const { router } = await openMap(`${NETWORK}/map`, true);
		click("buses", named("buses", "North"));
		await inspector("North");
		const aside = await editLine();
		const power = await typePower(aside, "700");

		// Act
		act(() => router.history.back());

		// Assert
		const prompt = await discardPrompt();
		expect(power).toBeVisible();
		expect(power).toHaveValue("700");
		expect(router.state.location.search).toEqual({ selected: "lines/n-c" });

		// Act
		await userEvent.click(
			within(prompt).getByRole("button", { name: "Discard" }),
		);

		// Assert
		expect(await inspector("North")).toBeVisible();
		expect(router.state.location.search).toEqual({ selected: "buses/North" });
	});

	test("moving to an earlier version with input asks first", async () => {
		// Arrange
		const { router } = await openMap();
		const aside = await editLine();
		const power = await typePower(aside, "700");
		serveMap({ ...SMALL, version_id: "v1" });

		// Act
		act(() =>
			router.history.push(`${NETWORK}/versions/v1/map?selected=lines/n-c`),
		);

		// Assert
		const prompt = await discardPrompt();
		expect(power).toBeVisible();
		expect(power).toHaveValue("700");
		expect(router.state.location.pathname).toBe(`${NETWORK}/map`);

		// Act
		await userEvent.click(
			within(prompt).getByRole("button", { name: "Discard" }),
		);

		// Assert
		await waitFor(() =>
			expect(router.state.location.pathname).toBe(`${NETWORK}/versions/v1/map`),
		);
		await screen.findByTestId("map");
		act(() => fireMapEvent("onLoad", {}));
		const earlier = within(await inspector("n-c"));
		expect(
			await earlier.findByText("An earlier version is read-only."),
		).toBeVisible();
		expect(earlier.queryByRole("button", { name: "Edit" })).toBeNull();
		expect(earlier.queryByRole("heading", { name: "Edit n-c" })).toBeNull();
	});

	test("flying to a row from the Split table with input asks first, and Keep editing keeps it", async () => {
		// Arrange
		const { router } = await openMap();
		const aside = await editLine();
		const power = await typePower(aside, "700");
		await userEvent.click(screen.getByRole("button", { name: "Split" }));
		await userEvent.click(
			within(screen.getByRole("group", { name: "Component types" })).getByRole(
				"button",
				{ name: /^Buses/ },
			),
		);
		const grid = await screen.findByRole("grid", { name: "Buses" });

		// Act
		await userEvent.click(
			await within(grid).findByRole("button", { name: "North" }),
		);

		// Assert
		const prompt = await discardPrompt();
		expect(router.state.location.search).toEqual({ selected: "lines/n-c" });

		// Act
		await userEvent.click(
			within(prompt).getByRole("button", { name: "Keep editing" }),
		);

		// Assert
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", { name: "Discard your input?" }),
			).toBeNull(),
		);
		expect(power).toBeVisible();
		expect(power).toHaveValue("700");
		expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
	});

	// Serves v2 as SMALL and v3 with North moved, and gives the step to v3.
	const moveNorthAtV3 = () => {
		let current = "v2";
		const moved = networkMap({
			buses: [
				{ name: "North", x: 20, y: 60, v_nom: 380 },
				{ name: "Capital", x: 11, y: 51 },
				{ name: "South", x: 11.5, y: 48 },
			],
			lines: [{ name: "n-c", bus0: "North", bus1: "Capital", s_nom: 500 }],
		});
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
					? { ...moved, version_id: "v3" }
					: { ...SMALL, version_id: version ?? "v2" };
			}),
		);
		return async (queryClient: QueryClient) => {
			current = "v3";
			await act(async () =>
				queryClient.invalidateQueries({
					queryKey: getGetNetworkQueryKey("gb", "zonal"),
				}),
			);
			await settleAt(queryClient, "v3");
		};
	};

	test("a fly confirmed after the map moves to a new version flies to the row's place on it", async () => {
		// Arrange
		const toV3 = moveNorthAtV3();
		const { queryClient } = await openMap();
		const aside = await editLine();
		await typePower(aside, "700");
		await userEvent.click(screen.getByRole("button", { name: "Split" }));
		await userEvent.click(
			within(screen.getByRole("group", { name: "Component types" })).getByRole(
				"button",
				{ name: /^Buses/ },
			),
		);
		const grid = await screen.findByRole("grid", { name: "Buses" });
		await userEvent.click(
			await within(grid).findByRole("button", { name: "North" }),
		);
		const prompt = await discardPrompt();
		await toV3(queryClient);
		mapDouble.ref.fitBounds.mockClear();

		// Act
		await userEvent.click(
			within(prompt).getByRole("button", { name: "Discard" }),
		);

		// Assert
		expect(mapDouble.ref.fitBounds).toHaveBeenCalledExactlyOnceWith(
			[
				[20, 60],
				[20, 60],
			],
			expect.anything(),
		);
	});

	test("a fly confirmed after the draft takes the row off the canvas does not fly", async () => {
		// Arrange
		const { router } = await openMap();
		const aside = await editLine();
		await typePower(aside, "700");
		await userEvent.click(screen.getByRole("button", { name: "Split" }));
		await userEvent.click(
			within(screen.getByRole("group", { name: "Component types" })).getByRole(
				"button",
				{ name: /^Lines/ },
			),
		);
		const grid = await screen.findByRole("grid", { name: "Lines" });
		await userEvent.click(
			await within(grid).findByRole("button", { name: "n-c" }),
		);
		const prompt = await discardPrompt();
		act(() => {
			writeDraft("gb", "zonal", {
				baseVersion: "v2",
				entries: [
					{
						op: "update",
						type: "buses",
						name: "Capital",
						patch: { x: null, y: null },
						before: { x: 11, y: 51 },
					},
				],
			});
		});
		await waitFor(() =>
			expect(
				features("branches").map((each) => each.properties.name),
			).not.toContain("n-c"),
		);
		mapDouble.ref.fitBounds.mockClear();

		// Act
		await userEvent.click(
			within(prompt).getByRole("button", { name: "Discard" }),
		);

		// Assert
		expect(mapDouble.ref.fitBounds).not.toHaveBeenCalled();
		expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
	});

	test("a fly confirmed after a stale draft strikes the row does not fly", async () => {
		// Arrange
		await openMap();
		const aside = await editLine();
		await typePower(aside, "700");
		await userEvent.click(screen.getByRole("button", { name: "Split" }));
		await userEvent.click(
			within(screen.getByRole("group", { name: "Component types" })).getByRole(
				"button",
				{ name: /^Lines/ },
			),
		);
		const grid = await screen.findByRole("grid", { name: "Lines" });
		await userEvent.click(
			await within(grid).findByRole("button", { name: "n-c" }),
		);
		const prompt = await discardPrompt();
		act(() => {
			writeDraft("gb", "zonal", {
				baseVersion: "v1",
				entries: [
					{
						op: "delete",
						type: "lines",
						name: "n-c",
						cascade: false,
						referrers: [],
					},
				],
			});
		});
		await screen.findByRole("region", { name: "Draft behind" });
		mapDouble.ref.fitBounds.mockClear();

		// Act
		await userEvent.click(
			within(prompt).getByRole("button", { name: "Discard" }),
		);

		// Assert
		expect(features("branches").map((each) => each.properties.name)).toContain(
			"n-c",
		);
		expect(mapDouble.ref.fitBounds).not.toHaveBeenCalled();
	});

	test("a fly from a bus the draft adds, confirmed after a new version saves another bus by its name, does not fly", async () => {
		// Arrange
		let current = "v2";
		const saved = networkMap({
			buses: [
				{ name: "North", x: 10, y: 54, v_nom: 380 },
				{ name: "Capital", x: 11, y: 51 },
				{ name: "East", x: 20, y: 60 },
			],
			lines: [{ name: "n-c", bus0: "North", bus1: "Capital", s_nom: 500 }],
		});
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
					? { ...saved, version_id: "v3" }
					: { ...SMALL, version_id: version ?? "v2" };
			}),
		);
		const { queryClient, router } = await openMap();
		act(() => {
			writeDraft("gb", "zonal", {
				baseVersion: "v2",
				entries: [
					{
						op: "create",
						type: "buses",
						name: "East",
						id: "east",
						body: { x: 14, y: 52 },
					},
				],
			});
		});
		const aside = await editLine();
		await typePower(aside, "700");
		await userEvent.click(screen.getByRole("button", { name: "Split" }));
		await userEvent.click(
			within(screen.getByRole("group", { name: "Component types" })).getByRole(
				"button",
				{ name: /^Buses/ },
			),
		);
		const grid = await screen.findByRole("grid", { name: "Buses" });
		await userEvent.click(
			await within(grid).findByRole("button", { name: "East" }),
		);
		const prompt = await discardPrompt();
		current = "v3";
		await act(async () =>
			queryClient.invalidateQueries({
				queryKey: getGetNetworkQueryKey("gb", "zonal"),
			}),
		);
		await screen.findByRole("region", { name: "Draft behind" });
		await settle();
		mapDouble.ref.fitBounds.mockClear();

		// Act
		await userEvent.click(
			within(prompt).getByRole("button", { name: "Discard" }),
		);

		// Assert
		expect(mapDouble.ref.fitBounds).not.toHaveBeenCalled();
		expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
	});

	test("a component opened after the map moves to a new version opens at that version", async () => {
		// Arrange
		const toV3 = moveNorthAtV3();
		const { queryClient } = await openMap();
		const aside = await editLine();
		await typePower(aside, "700");
		click("buses", named("buses", "Capital"));
		const prompt = await discardPrompt();
		await toV3(queryClient);

		// Act
		await userEvent.click(
			within(prompt).getByRole("button", { name: "Discard" }),
		);

		// Assert
		await inspector("Capital");
		expect(useInspector.getState().target).toMatchObject({
			component: "Capital",
			version: "v3",
		});
	});

	test("Select in the map menu with input asks first", async () => {
		// Arrange
		const { router } = await openMap();
		const aside = await editLine();
		const power = await typePower(aside, "700");
		rightClick("buses", named("buses", "North"));

		// Act
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Select bus" }),
		);

		// Assert
		await discardPrompt();
		expect(power).toBeVisible();
		expect(power).toHaveValue("700");
		expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
	});

	test("the panel keeps its input while the network moves past the rows, and Apply waits for them", async () => {
		// Arrange
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		server.use(
			...mapHandlers(({ request }) => ({
				...SMALL,
				version_id: new URL(request.url).searchParams.get("version") ?? "v2",
			})),
		);
		const { queryClient } = await openMap();
		const aside = await editLine();
		const power = await typePower(aside, "700");
		server.use(
			getListComponentsMockHandler(async ({ request, params }) => {
				const version = new URL(request.url).searchParams.get("version");
				if (params.type === "lines" && version === "v3") await held;
				const items = ROWS[String(params.type)] ?? [];
				return {
					version_id: version ?? "v2",
					items,
					total: items.length,
					limit: null,
					offset: 0,
				};
			}),
		);

		// Act
		act(() => {
			queryClient.setQueryData(
				getGetNetworkQueryKey("gb", "zonal"),
				(was: { version_id: string } | undefined) =>
					was && { ...was, version_id: "v3" },
			);
		});
		await settleAt(queryClient, "v3");

		// Assert
		const apply = within(aside).getByRole("button", { name: "Apply to draft" });
		await waitFor(() => expect(apply).toBeDisabled());

		// Act
		release();

		// Assert
		await waitFor(() => expect(apply).toBeEnabled());
		expect(power).toHaveValue("700");
	});

	const editNorth = async () => {
		click("buses", named("buses", "North"));
		const aside = await editor("North");
		const voltage = await within(aside).findByRole("textbox", {
			name: /^v_nom$/,
		});
		await userEvent.clear(voltage);
		await userEvent.type(voltage, "400");
		return aside;
	};

	test("Discard on Show in table for the component being edited puts its saved value back", async () => {
		// Arrange
		await openMap();
		const aside = await editNorth();
		rightClick("buses", named("buses", "North"));
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Show in table" }),
		);

		// Act
		await userEvent.click(
			within(await discardPrompt()).getByRole("button", { name: "Discard" }),
		);

		// Assert
		await waitFor(() =>
			expect(
				within(aside).getByRole("textbox", { name: /^v_nom$/ }),
			).toHaveValue("380"),
		);
	});

	test("Discard on a Split map click on the component being edited puts its saved value back", async () => {
		// Arrange
		await openMap();
		const aside = await editNorth();
		await userEvent.click(screen.getByRole("button", { name: "Split" }));
		click("buses", named("buses", "North"));

		// Act
		await userEvent.click(
			within(await discardPrompt()).getByRole("button", { name: "Discard" }),
		);

		// Assert
		await waitFor(() =>
			expect(
				within(aside).getByRole("textbox", { name: /^v_nom$/ }),
			).toHaveValue("380"),
		);
	});

	test("Show in table with input asks first", async () => {
		// Arrange
		const { router } = await openMap();
		const aside = await editLine();
		const power = await typePower(aside, "700");
		rightClick("buses", named("buses", "North"));

		// Act
		await userEvent.click(
			await screen.findByRole("menuitem", { name: "Show in table" }),
		);

		// Assert
		await discardPrompt();
		expect(power).toHaveValue("700");
		expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
		expect(useMapLayout.getState().split).toBe(false);
	});

	test("clicking the empty map with input asks first", async () => {
		// Arrange
		const { router } = await openMap();
		const aside = await editLine();
		const power = await typePower(aside, "700");

		// Act
		click("none", undefined);

		// Assert
		await discardPrompt();
		expect(power).toHaveValue("700");
		expect(router.state.location.search).toEqual({ selected: "lines/n-c" });
	});

	test("Back while the map's prompt is open runs only Back on Discard", async () => {
		// Arrange
		const { router } = await openMap(`${NETWORK}/map`, true);
		click("buses", named("buses", "North"));
		await inspector("North");
		const aside = await editLine();
		await typePower(aside, "700");
		click("buses", named("buses", "Capital"));
		await discardPrompt();
		act(() => router.history.back());
		const visited: unknown[] = [];
		const stop = router.history.subscribe(() =>
			visited.push(router.history.location.search),
		);

		// Act
		await userEvent.click(
			within(await discardPrompt()).getByRole("button", { name: "Discard" }),
		);

		// Assert
		expect(await inspector("North")).toBeVisible();
		await settle();
		expect(router.state.location.search).toEqual({ selected: "buses/North" });
		expect(visited).toHaveLength(1);
		stop();
	});

	// The network moves on to v3, whose series index cannot be read.
	const moveOnWithoutSeries = async (queryClient: QueryClient) => {
		current = "v3";
		await act(async () =>
			queryClient.invalidateQueries({
				queryKey: getGetNetworkQueryKey("gb", "zonal"),
			}),
		);
		await settleAt(queryClient, "v3");
	};
	let current = "v2";
	const serveMovingNetwork = ({ seriesFail = true } = {}) => {
		current = "v2";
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
				return { ...SMALL, version_id: version ?? "v2" };
			}),
			http.get(
				"*/projects/:project/networks/:name/series\\:index",
				({ request }) =>
					seriesFail &&
					new URL(request.url).searchParams.get("version") === "v3"
						? HttpResponse.json(
								{ type: "/problems/internal", title: "Failed", status: 500 },
								{ status: 500 },
							)
						: HttpResponse.json({
								version_id:
									new URL(request.url).searchParams.get("version") ?? "v2",
								series: {},
							}),
			),
		);
	};

	test("with nothing typed, a draft that goes stale while the form is open leaves it read-only", async () => {
		// Arrange
		serveMovingNetwork({ seriesFail: false });
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
			baseVersion: "v2",
			entries: [
				{
					op: "update",
					type: "buses",
					name: "North",
					patch: { v_nom: 400 },
					before: { v_nom: 380 },
				},
			],
			series: {},
		});
		const { queryClient } = await openMap();
		const aside = await editLine();
		await within(aside).findByRole("textbox", { name: /^s_nom$/ });

		// Act
		await moveOnWithoutSeries(queryClient);

		// Assert
		await waitFor(() =>
			expect(
				screen.queryByRole("complementary", { name: "Edit n-c" }),
			).toBeNull(),
		);
		expect(screen.queryByRole("button", { name: "Apply to draft" })).toBeNull();
	});

	test("with nothing typed, a refresh that fails shows Try again in place of the form", async () => {
		// Arrange
		serveMovingNetwork();
		const { queryClient } = await openMap();
		const aside = await editLine();
		await within(aside).findByRole("textbox", { name: /^s_nom$/ });

		// Act
		await moveOnWithoutSeries(queryClient);

		// Assert
		expect(
			await within(aside).findByRole("button", { name: "Try again" }),
		).toBeVisible();
		expect(
			within(aside).queryByRole("textbox", { name: /^s_nom$/ }),
		).toBeNull();
	});

	test("a refresh that leaves nothing to draw keeps the map and the input until it is discarded, with Apply waiting", async () => {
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
					? { ...networkMap({ buses: [] }), version_id: "v3" }
					: { ...SMALL, version_id: version ?? "v2" };
			}),
		);
		const { queryClient } = await openMap();
		const aside = await editLine();
		const power = await typePower(aside, "700");

		// Act
		current = "v3";
		await act(async () =>
			queryClient.invalidateQueries({
				queryKey: getGetNetworkQueryKey("gb", "zonal"),
			}),
		);
		await settleAt(queryClient, "v3");

		// Assert
		expect(power).toBeVisible();
		expect(power).toHaveValue("700");
		await waitFor(() =>
			expect(
				within(aside).getByRole("button", { name: "Apply to draft" }),
			).toBeDisabled(),
		);
		expect(screen.queryByText("This network has no buses")).toBeNull();

		// Act
		await userEvent.keyboard("{Escape}");
		await userEvent.click(
			within(await discardPrompt()).getByRole("button", { name: "Discard" }),
		);

		// Assert
		expect(await screen.findByText("This network has no buses")).toBeVisible();
		expect(useInspector.getState().target).toBeNull();
	});

	test("a refresh whose map is not found keeps the map and the input until it is discarded, with Apply waiting", async () => {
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
				if (version === "v3")
					throw HttpResponse.json(
						{
							type: "/problems/version-not-found",
							title: "Version not found",
							status: 404,
						},
						{
							status: 404,
							headers: { "content-type": "application/problem+json" },
						},
					);
				return { ...SMALL, version_id: version ?? "v2" };
			}),
		);
		const { queryClient } = await openMap();
		const aside = await editLine();
		const power = await typePower(aside, "700");

		// Act
		current = "v3";
		await act(async () =>
			queryClient.invalidateQueries({
				queryKey: getGetNetworkQueryKey("gb", "zonal"),
			}),
		);
		await waitFor(() =>
			expect(queryClient.getQueryState(mapKeyAt("v3"))?.status).toBe("error"),
		);
		await settle();

		// Assert
		expect(power).toBeVisible();
		expect(power).toHaveValue("700");
		await waitFor(() =>
			expect(
				within(aside).getByRole("button", { name: "Apply to draft" }),
			).toBeDisabled(),
		);
		expect(
			screen.queryByRole("heading", { name: "Page not found" }),
		).not.toBeInTheDocument();

		// Act
		await userEvent.keyboard("{Escape}");
		await userEvent.click(
			within(await discardPrompt()).getByRole("button", { name: "Discard" }),
		);

		// Assert
		expect(
			await screen.findByRole("heading", { name: "Page not found" }),
		).toBeVisible();
		expect(useInspector.getState().target).toBeNull();
	});

	test("a refresh whose map read fails keeps the map and the input, and offers to read the map again", async () => {
		// Arrange
		let current = "v2";
		let failing = true;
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
				if (version === "v3" && failing)
					throw HttpResponse.json(
						{ type: "about:blank", title: "Unavailable", status: 503 },
						{ status: 503 },
					);
				return { ...SMALL, version_id: version ?? "v2" };
			}),
		);
		const { queryClient } = await openMap();
		const aside = await editLine();
		const power = await typePower(aside, "700");
		current = "v3";
		await act(async () =>
			queryClient.invalidateQueries({
				queryKey: getGetNetworkQueryKey("gb", "zonal"),
			}),
		);
		const retry = await screen.findByRole("button", {
			name: "Retry the map refresh",
		});
		expect(screen.getByRole("status")).toHaveTextContent(
			"The map didn't refresh",
		);
		failing = false;

		// Act
		await userEvent.click(retry);

		// Assert
		await waitFor(() =>
			expect(queryClient.getQueryData(mapKeyAt("v3"))).toBeDefined(),
		);
		await waitFor(() =>
			expect(
				screen.queryByRole("button", { name: "Retry the map refresh" }),
			).toBeNull(),
		);
		expect(power).toBeVisible();
		expect(power).toHaveValue("700");
	});

	test("Apply waits for the new version's series as well as its rows", async () => {
		// Arrange
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		server.use(
			...mapHandlers(({ request }) => ({
				...SMALL,
				version_id: new URL(request.url).searchParams.get("version") ?? "v2",
			})),
		);
		const { queryClient } = await openMap();
		const aside = await editLine();
		await typePower(aside, "700");
		const seriesAsked: string[] = [];
		server.use(
			getListComponentsMockHandler(({ request, params }) => {
				const version =
					new URL(request.url).searchParams.get("version") ?? "v2";
				const items = ROWS[String(params.type)] ?? [];
				return {
					version_id: version,
					items,
					total: items.length,
					limit: null,
					offset: 0,
				};
			}),
			getGetNetworkSeriesIndexMockHandler(async ({ request }) => {
				const version = new URL(request.url).searchParams.get("version");
				seriesAsked.push(version ?? "v2");
				if (version !== "v3")
					return { version_id: version ?? "v2", series: {} };
				await held;
				const series = { lines: { s_nom: { "n-c": 8760 } } };
				return { version_id: "v3", series };
			}),
		);

		// Act
		act(() => {
			queryClient.setQueryData(
				getGetNetworkQueryKey("gb", "zonal"),
				(was: { version_id: string } | undefined) =>
					was && { ...was, version_id: "v3" },
			);
		});
		await settleAt(queryClient, "v3");
		await waitFor(() => {
			expect(queryClient.getQueryData(linesKeyAt("v3"))).toBeDefined();
			expect(seriesAsked).toContain("v3");
		});
		await settle();

		// Assert
		const apply = within(aside).getByRole("button", { name: "Apply to draft" });
		expect(apply).toBeDisabled();

		// Act
		release();
		await waitFor(() => expect(apply).toBeEnabled());
		await userEvent.click(apply);

		// Assert
		expect(
			await within(aside).findByText(
				"These now hold a series, which the panel does not edit: Nominal power. Put back their values to apply the rest.",
			),
		).toBeVisible();
	});

	test("the form waits for the new version's series, so a field that is no longer a series opens editable", async () => {
		// Arrange
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		server.use(
			...mapHandlers(({ request }) => ({
				...SMALL,
				version_id: new URL(request.url).searchParams.get("version") ?? "v2",
			})),
			getGetNetworkSeriesIndexMockHandler(async ({ request }) => {
				const version = new URL(request.url).searchParams.get("version");
				seriesAsked.push(version ?? "v2");
				if (version === "v3") {
					await held;
					return { version_id: "v3", series: {} };
				}
				const series = { lines: { s_nom: { "n-c": 8760 } } };
				return { version_id: version ?? "v2", series };
			}),
		);
		const seriesAsked: string[] = [];
		server.use(
			getListComponentsMockHandler(({ request, params }) => {
				const version =
					new URL(request.url).searchParams.get("version") ?? "v2";
				const items = ROWS[String(params.type)] ?? [];
				return {
					version_id: version,
					items,
					total: items.length,
					limit: null,
					offset: 0,
				};
			}),
		);
		const { queryClient } = await openMap();
		click("branch-lines", named("branches", "n-c"));
		const aside = await editor("n-c");
		await within(aside).findByText("8,760 steps");

		// Act
		act(() => {
			queryClient.setQueryData(
				getGetNetworkQueryKey("gb", "zonal"),
				(was: { version_id: string } | undefined) =>
					was && { ...was, version_id: "v3" },
			);
		});
		await settleAt(queryClient, "v3");
		await waitFor(() => {
			expect(queryClient.getQueryData(linesKeyAt("v3"))).toBeDefined();
			expect(seriesAsked).toContain("v3");
		});
		await settle();

		// Assert
		expect(
			within(aside).queryByRole("textbox", { name: /^s_nom$/ }),
		).toBeNull();

		// Act
		release();

		// Assert
		expect(
			await within(aside).findByRole("textbox", { name: /^s_nom$/ }),
		).not.toHaveAttribute("readonly");
	});

	test("a component clicked while a rename's Apply waits opens once the Apply lands, with no prompt left", async () => {
		// Arrange
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		server.use(
			getGetFrameworkComponentTypeMockHandler(async ({ params }) => {
				if (params.type === "generators") await held;
				return {
					component_type: String(params.type),
					url_token: String(params.type),
					fields:
						params.type === "generators"
							? [field("bus", { value_type: "string" })]
							: (FIELDS[String(params.type)] ?? []),
					display: {
						glyph: "node",
						rank: 0,
						visibility: "always",
						section: { slug: "other", rank: 0 },
						parent: null,
					},
					port_families: [],
					referenced_by:
						params.type === "buses"
							? [{ component_type: "Generator", field: "bus", pattern: null }]
							: [],
				};
			}),
		);
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
			baseVersion: "v2",
			entries: [
				{
					op: "create",
					type: "generators",
					name: "solar",
					body: { bus: "North" },
				},
			],
			series: {},
		});
		const { router } = await openMap();
		click("buses", named("buses", "North"));
		const aside = await editor("North");
		const name = await within(aside).findByRole("textbox", { name: "Name" });
		await waitFor(() => expect(name).toBeEnabled());
		await userEvent.clear(name);
		await userEvent.type(name, "North2");
		await userEvent.click(
			within(aside).getByRole("button", { name: "Apply to draft" }),
		);
		click("buses", named("buses", "Capital"));
		await discardPrompt();

		// Act
		release();

		// Assert
		expect(await inspector("Capital")).toBeVisible();
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", { name: "Discard your input?" }),
			).toBeNull(),
		);
		expect(router.state.location.search).toEqual({ selected: "buses/Capital" });
		expect(await stored()).toMatchObject({
			entries: [
				{ op: "create", name: "solar", body: { bus: "North2" } },
				{ op: "update", name: "North", patch: { name: "North2" } },
			],
		});
	});

	test("Back pressed while a rename's Apply waits goes back once the Apply lands, with no prompt left", async () => {
		// Arrange
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		server.use(
			getGetFrameworkComponentTypeMockHandler(async ({ params }) => {
				if (params.type === "generators") await held;
				return {
					component_type: String(params.type),
					url_token: String(params.type),
					fields:
						params.type === "generators"
							? [field("bus", { value_type: "string" })]
							: (FIELDS[String(params.type)] ?? []),
					display: {
						glyph: "node",
						rank: 0,
						visibility: "always",
						section: { slug: "other", rank: 0 },
						parent: null,
					},
					port_families: [],
					referenced_by:
						params.type === "buses"
							? [{ component_type: "Generator", field: "bus", pattern: null }]
							: [],
				};
			}),
		);
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
			baseVersion: "v2",
			entries: [
				{
					op: "create",
					type: "generators",
					name: "solar",
					body: { bus: "North" },
				},
			],
			series: {},
		});
		const { router } = await openMap(`${NETWORK}/map`, true);
		click("buses", named("buses", "North"));
		const aside = await editor("North");
		const name = await within(aside).findByRole("textbox", { name: "Name" });
		await waitFor(() => expect(name).toBeEnabled());
		await userEvent.clear(name);
		await userEvent.type(name, "North2");
		await userEvent.click(
			within(aside).getByRole("button", { name: "Apply to draft" }),
		);
		act(() => router.history.back());
		await discardPrompt();

		// Act
		release();

		// Assert
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", { name: "Discard your input?" }),
			).toBeNull(),
		);
		expect(router.state.location.search).toEqual({});
		expect(await stored()).toMatchObject({
			entries: [
				{ op: "create", name: "solar", body: { bus: "North2" } },
				{ op: "update", name: "North", patch: { name: "North2" } },
			],
		});
	});

	test("a component clicked and then Back while a rename's Apply waits: Back wins once the Apply lands", async () => {
		// Arrange
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		server.use(
			getGetFrameworkComponentTypeMockHandler(async ({ params }) => {
				if (params.type === "generators") await held;
				return {
					component_type: String(params.type),
					url_token: String(params.type),
					fields:
						params.type === "generators"
							? [field("bus", { value_type: "string" })]
							: (FIELDS[String(params.type)] ?? []),
					display: {
						glyph: "node",
						rank: 0,
						visibility: "always",
						section: { slug: "other", rank: 0 },
						parent: null,
					},
					port_families: [],
					referenced_by:
						params.type === "buses"
							? [{ component_type: "Generator", field: "bus", pattern: null }]
							: [],
				};
			}),
		);
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
			baseVersion: "v2",
			entries: [
				{
					op: "create",
					type: "generators",
					name: "solar",
					body: { bus: "North" },
				},
			],
			series: {},
		});
		const { router } = await openMap(`${NETWORK}/map`, true);
		click("buses", named("buses", "North"));
		const aside = await editor("North");
		const name = await within(aside).findByRole("textbox", { name: "Name" });
		await waitFor(() => expect(name).toBeEnabled());
		await userEvent.clear(name);
		await userEvent.type(name, "North2");
		await userEvent.click(
			within(aside).getByRole("button", { name: "Apply to draft" }),
		);
		click("buses", named("buses", "Capital"));
		await discardPrompt();
		act(() => router.history.back());

		// Act
		release();

		// Assert
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", { name: "Discard your input?" }),
			).toBeNull(),
		);
		expect(router.state.location.search).toEqual({});
		expect(await stored()).toMatchObject({
			entries: [
				{ op: "create", name: "solar", body: { bus: "North2" } },
				{ op: "update", name: "North", patch: { name: "North2" } },
			],
		});
	});

	test("Escape with focus on the panel's frame, not a control, asks before discarding input", async () => {
		// Arrange
		await openMap();
		const aside = await editLine();
		await typePower(aside, "700");
		aside.focus();

		// Act
		await userEvent.keyboard("{Escape}");

		// Assert
		await discardPrompt();
		expect(aside).toBeInTheDocument();
	});

	test("Escape in view mode closes the drawer", async () => {
		// Arrange
		const { router } = await openEarlier();
		click("branch-lines", named("branches", "n-c"));
		const aside = await inspector("n-c");
		await within(aside).findByText("An earlier version is read-only.");

		// Act
		await userEvent.keyboard("{Escape}");

		// Assert
		await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull());
		expect(router.state.location.search).toEqual({});
	});
});
