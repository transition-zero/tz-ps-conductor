import { getListComponentsMockHandler } from "@tz-ps-composer/sdk/generated/components/components.msw";
import type { ExtendedFloat } from "@tz-ps-composer/sdk/generated/model/extendedFloat";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-composer/sdk/generated/registry/registry.msw";
import { delay, HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import {
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	fieldReference,
	network,
	networkPage,
} from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { LABELS, serveTypeSeries } from "#/test/series";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

const PAGE =
	"/projects/Iberia%202035/networks/iberia-base/components/generators/series";

const GENERATOR = componentTypeDescription("Generator", "generators", {
	fields: [
		field("bus", {
			display_name: "Bus",
			value_type: "string",
			references: fieldReference("Bus"),
		}),
		field("control", { display_name: "Control", value_type: "string" }),
		field("committable", { display_name: "Committable", value_type: "bool" }),
		field("carrier", {
			display_name: "Carrier",
			value_type: "string",
			references: fieldReference("Carrier"),
		}),
		field("p_nom", { display_name: "P Nom", unit: "MW", default: 0 }),
		field("p_max_pu", {
			display_name: "P Max Pu",
			unit: "per unit",
			default: 1,
			series_support: "optional",
		}),
		field("p_set", {
			display_name: "P Set",
			unit: "MW",
			series_support: "optional",
		}),
		field("p", {
			display_name: "P",
			unit: "MW",
			is_output: true,
			series_support: "optional",
		}),
	],
});

const NAMES = [
	"ES1-solar",
	"ES1-wind",
	"ES2-solar",
	"ES2-wind",
	"PT1-solar",
	"PT1-wind",
	"PT2-solar",
	"PT2-wind",
	"PT3-ccgt",
	"PT3-wind",
];

const WITHOUT = new Set(["ES2-wind", "PT3-ccgt"]);

const GENERATORS = NAMES.map((name) => {
	const [bus, carrier] = name.split("-");
	return component("Generator", name, {
		bus,
		carrier,
		control: "PQ",
		...(carrier === "ccgt"
			? { committable: true }
			: bus === "ES1"
				? { committable: false }
				: {}),
	});
});

const HELD: Record<string, ExtendedFloat[]> = Object.fromEntries(
	NAMES.filter((name) => !WITHOUT.has(name)).map((name, index) => [
		name,
		[index / 10, index / 10 + 0.01, index / 10 + 0.02],
	]),
);

function arrangeSet() {
	const iberia = network("Iberia 2035", "iberia-base", {
		version_id: "v-7",
		timesteps: LABELS,
		component_counts: { generators: GENERATORS.length },
	});
	server.use(
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(GENERATOR),
		getListComponentsMockHandler(componentPage(GENERATORS)),
		getGetNetworkSeriesIndexMockHandler({
			version_id: "v-7",
			series: {
				generators: {
					p_max_pu: Object.fromEntries(
						Object.keys(HELD).map((name) => [name, LABELS.length]),
					),
				},
			},
		}),
	);
	return serveTypeSeries(HELD);
}

async function renderSet(search = "?attribute=p_max_pu") {
	const rendered = await renderWithRouter({
		initialLocation: `${PAGE}${search}`,
	});
	await screen.findByRole("heading", { level: 1, name: /p_max_pu/ });
	return rendered;
}

const shownSearch = (router: { state: { matches: { search: unknown }[] } }) =>
	router.state.matches.at(-1)?.search;

const header = (component: string) =>
	screen.findByTestId(gridTestId.headerCell(component));

async function cell(row: number, component: string) {
	return screen.findByTestId(gridTestId.cell(String(row), component));
}

function pager() {
	return within(
		screen.getByRole("navigation", { name: "Pages of generators" }),
	);
}

function matched() {
	return screen.getByText(/generators? match$/);
}

async function choose(label: string, option: string | RegExp) {
	await userEvent.click(screen.getByRole("combobox", { name: label }));
	await userEvent.click(await screen.findByRole("option", { name: option }));
}

async function closeList() {
	await userEvent.keyboard("{Escape}");
}

test("the first page shows eight generators and reads only the series of those that hold one", async () => {
	// Arrange
	const reads = arrangeSet();

	// Act
	await renderSet();

	// Assert
	expect(await cell(1, "ES1-solar")).toHaveTextContent("0.01");
	for (const name of NAMES.slice(0, 8)) {
		expect(await header(name)).toBeInTheDocument();
	}
	expect(screen.queryByTestId(gridTestId.headerCell("PT3-ccgt"))).toBeNull();
	expect(reads.length).toBeGreaterThan(0);
	for (const read of reads) {
		expect(read.components).toEqual(
			NAMES.slice(0, 8).filter((name) => !WITHOUT.has(name)),
		);
	}
	expect(matched()).toHaveTextContent("10 of 10 generators match");
	expect(
		pager().getByText("Generators 1 to 8 of 10 · 7 hold a series"),
	).toBeInTheDocument();
	expect(pager().getByText("Page 1 of 2")).toBeInTheDocument();
	expect(
		pager().getByRole("button", { name: "Previous 8 generators" }),
	).toBeDisabled();
});

test("a value shows rounded as the grid rounds it", async () => {
	// Arrange
	arrangeSet();
	serveTypeSeries({ ...HELD, "ES1-solar": [25.483073507895668, 1, 2] });

	// Act
	await renderSet();

	// Assert
	expect(await cell(0, "ES1-solar")).toHaveTextContent(/^25\.483074$/);
});

test("Next shows the next eight, reading only theirs, and the page is in the URL and survives a reload", async () => {
	// Arrange
	const reads = arrangeSet();
	const { router, unmount } = await renderSet();
	await cell(1, "ES1-solar");
	reads.length = 0;

	// Act
	await userEvent.click(
		pager().getByRole("button", { name: "Next 8 generators" }),
	);

	// Assert
	expect(await cell(1, "PT3-wind")).toHaveTextContent("0.71");
	expect(await header("PT3-ccgt")).toBeInTheDocument();
	expect(screen.queryByTestId(gridTestId.headerCell("ES1-solar"))).toBeNull();
	expect(reads.map((read) => read.components)).toEqual([["PT3-wind"]]);
	expect(shownSearch(router)).toMatchObject({ page: 2 });
	expect(
		pager().getByText("Generators 9 to 10 of 10 · 1 holds a series"),
	).toBeInTheDocument();
	unmount();
	await renderSet("?attribute=p_max_pu&page=2");
	expect(await cell(1, "PT3-wind")).toHaveTextContent("0.71");
	expect(pager().getByText("Page 2 of 2")).toBeInTheDocument();
});

test("a page whose generators hold no series reads none, and shows each one's value", async () => {
	// Arrange
	const reads = arrangeSet();

	// Act
	await renderSet("?attribute=p_max_pu&series=without");

	// Assert
	expect(await cell(1, "ES2-wind")).toHaveTextContent("1");
	expect(await cell(1, "PT3-ccgt")).toHaveTextContent("1");
	expect(
		await within(await header("PT3-ccgt")).findByText("PT3 · 1, no series"),
	).toBeInTheDocument();
	expect(matched()).toHaveTextContent("2 of 10 generators match");
	expect(reads).toEqual([]);
});

test("the name search and a multi-select narrow the count, live in the URL and survive a reload, and Clear filters drops them", async () => {
	// Arrange
	arrangeSet();
	const { router, unmount } = await renderSet();
	await cell(1, "ES1-solar");

	// Act
	await userEvent.type(screen.getByRole("searchbox", { name: "Name" }), "wind");
	await waitFor(() =>
		expect(matched()).toHaveTextContent("5 of 10 generators match"),
	);
	await choose("Bus", "PT1");
	await userEvent.click(await screen.findByRole("option", { name: "PT2" }));
	await closeList();

	// Assert
	await waitFor(() =>
		expect(matched()).toHaveTextContent("2 of 10 generators match"),
	);
	expect(shownSearch(router)).toMatchObject({
		name: "wind",
		filter: { bus: ["PT1", "PT2"] },
	});
	expect(await header("PT2-wind")).toBeInTheDocument();
	expect(screen.queryByTestId(gridTestId.headerCell("PT1-solar"))).toBeNull();
	const search = router.state.location.searchStr;
	unmount();
	await renderSet(search);
	expect(matched()).toHaveTextContent("2 of 10 generators match");
	expect(screen.getByRole("searchbox", { name: "Name" })).toHaveValue("wind");
	await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
	await waitFor(() =>
		expect(matched()).toHaveTextContent("10 of 10 generators match"),
	);
	expect(screen.getByRole("searchbox", { name: "Name" })).toHaveValue("");
});

test("the filters are the text and true/false inputs, references first, leaving out a field with one value across the type", async () => {
	// Arrange
	arrangeSet();

	// Act
	await renderSet();

	// Assert
	const form = within(screen.getByLabelText("Filter generators"));
	expect(
		form.getAllByRole("combobox").map((box) => box.getAttribute("aria-label")),
	).toEqual(["Bus", "Carrier", "Committable", "Series"]);
	expect(form.queryByRole("combobox", { name: "Control" })).toBeNull();
	await choose("Committable", "Not set");
	await closeList();
	await waitFor(() =>
		expect(matched()).toHaveTextContent("7 of 10 generators match"),
	);
});

test("With a series and Without a series narrow the count, and a change of filter returns to the first page", async () => {
	// Arrange
	arrangeSet();
	const { router } = await renderSet("?attribute=p_max_pu&page=2");
	await cell(1, "PT3-wind");

	// Act
	await choose("Series", "With a series");

	// Assert
	await waitFor(() =>
		expect(matched()).toHaveTextContent("8 of 10 generators match"),
	);
	expect(shownSearch(router)).toMatchObject({ series: "with" });
	expect(shownSearch(router)).not.toHaveProperty("page");
	expect(pager().getByText("Page 1 of 1")).toBeInTheDocument();
});

test("while a page's series are read, the page says so", async () => {
	// Arrange
	arrangeSet();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.get("*/projects/:project/networks/:name/series", async () => {
			await held;
			return HttpResponse.json({
				version_id: "v-7",
				timesteps: LABELS,
				series: { generators: { p_max_pu: { "ES1-solar": [5, 6, 7] } } },
			});
		}),
	);

	// Act
	await renderSet();

	// Assert
	expect(await screen.findByRole("status")).toHaveTextContent(
		"Loading 7 series…",
	);
	await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
	expect(screen.getByRole("status")).toHaveTextContent("Loading 7 series…");
	expect(screen.queryByTestId(gridTestId.cell("1", "ES1-solar"))).toBeNull();
	await act(async () => release());
	expect(await cell(1, "ES1-solar")).toHaveTextContent("6");
	expect(screen.queryByText("Loading 7 series…")).toBeNull();
});

function holdComponentRows() {
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getListComponentsMockHandler(async () => {
			await held;
			return componentPage(GENERATORS);
		}),
	);
	return () => act(async () => release());
}

test("on a cold open the page shows its header, the attribute picker and a loading status while the component rows are held, then fills in", async () => {
	// Arrange
	arrangeSet();
	const release = holdComponentRows();

	// Act
	await renderSet();

	// Assert
	expect(screen.getByRole("combobox", { name: "Attribute" })).toBeVisible();
	expect(await screen.findByRole("status")).toHaveTextContent(
		"Loading generators…",
	);
	expect(screen.queryByText(/generators? match$/)).toBeNull();
	expect(
		screen.queryByRole("navigation", { name: "Pages of generators" }),
	).toBeNull();
	await release();
	expect(await cell(1, "ES1-solar")).toHaveTextContent("0.01");
	expect(matched()).toHaveTextContent("10 of 10 generators match");
	expect(pager().getByText("Page 1 of 2")).toBeInTheDocument();
	expect(screen.queryByText("Loading generators…")).toBeNull();
});

test("the route does not wait for the component rows before it renders the page", async () => {
	// Arrange
	arrangeSet();
	const release = holdComponentRows();

	// Act
	const { router } = await renderSet();

	// Assert
	expect(router.state.status).toBe("idle");
	expect(screen.queryByRole("status", { name: "Loading" })).toBeNull();
	await release();
	expect(await cell(1, "ES1-solar")).toBeInTheDocument();
});

test("the component rows are requested while the type's description and the series index are still being read", async () => {
	// Arrange
	arrangeSet();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let rowsRequested = false;
	server.use(
		getGetFrameworkComponentTypeMockHandler(async () => {
			await held;
			return GENERATOR;
		}),
		getGetNetworkSeriesIndexMockHandler(async () => {
			await held;
			return { version_id: "v-7", series: {} };
		}),
		getListComponentsMockHandler(() => {
			rowsRequested = true;
			return componentPage(GENERATORS);
		}),
	);

	// Act
	const rendering = renderWithRouter({
		initialLocation: `${PAGE}?attribute=p_max_pu`,
	});

	// Assert
	await waitFor(() => expect(rowsRequested).toBe(true));
	release();
	await rendering;
});

test("the attribute picker counts each attribute's series, and choosing one keeps the filters and returns to the first page", async () => {
	// Arrange
	arrangeSet();
	const { router } = await renderSet(
		"?attribute=p_max_pu&page=2&series=without",
	);
	await cell(1, "PT3-ccgt");

	// Act
	await userEvent.click(screen.getByRole("combobox", { name: "Attribute" }));
	const options = (await screen.findAllByRole("option")).map(
		(option) => option.textContent,
	);
	await userEvent.click(screen.getByRole("option", { name: "p_set · none" }));

	// Assert
	expect(options).toEqual(["p_max_pu · 8 series", "p_set · none"]);
	expect(
		await screen.findByRole("heading", { level: 1, name: /p_set/ }),
	).toBeInTheDocument();
	expect(shownSearch(router)).toEqual({
		attribute: "p_set",
		series: "without",
	});
});

test("with no attribute chosen and no series held, the page opens on the attribute the grid ranks first, not the first declared", async () => {
	// Arrange
	arrangeSet();
	server.use(
		getGetFrameworkComponentTypeMockHandler(
			componentTypeDescription("Generator", "generators", {
				fields: [
					field("q_set", {
						display_name: "Q Set",
						unit: "MVAr",
						series_support: "optional",
					}),
					field("p_set", {
						display_name: "P Set",
						unit: "MW",
						series_support: "optional",
						default_rank: 1,
					}),
				],
			}),
		),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v-7", series: {} }),
	);

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: /p_set/ }),
	).toBeInTheDocument();
});

test("the page's chart draws a line for each generator on it that holds a series", async () => {
	// Arrange
	arrangeSet();

	// Act
	await renderSet();
	await cell(1, "ES1-solar");

	// Assert
	const legend = await screen.findByRole("list", { name: "Lines" });
	expect(
		within(legend)
			.getAllByRole("listitem")
			.map((item) => item.textContent),
	).toEqual(NAMES.slice(0, 8).filter((name) => !WITHOUT.has(name)));
});

test("Add series on a generator without one opens the load dialog for it", async () => {
	// Arrange
	arrangeSet();
	await renderSet();

	// Act
	await userEvent.click(
		await within(await header("ES2-wind")).findByRole("button", {
			name: "Add series for p_max_pu of ES2-wind",
		}),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Load p_max_pu for ES2-wind" }),
	).toBeInTheDocument();
});

test("the toolbar counts the cell the arrow keys moved to, with no range selected, and Set selected cells is enabled for it", async () => {
	// Arrange
	arrangeSet();
	await renderSet();
	const user = userEvent.setup();
	await user.click(await cell(0, "ES1-solar"));

	// Act
	await user.keyboard("{ArrowDown}{ArrowRight}");

	// Assert
	expect(await screen.findByText("1 cell selected")).toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: "Set selected cells" }),
	).toBeEnabled();
});

test("Fill down above the grid writes the selected range into the series draft, and Undo takes it back", async () => {
	// Arrange
	arrangeSet();
	await renderSet();
	const user = userEvent.setup();
	await user.click(await cell(0, "ES1-solar"));
	await user.keyboard("{Shift>}");
	await user.click(await cell(2, "ES1-wind"));
	await user.keyboard("{/Shift}");
	expect(await screen.findByText("6 cells selected")).toBeInTheDocument();

	// Act
	await user.click(screen.getByRole("button", { name: "Fill down" }));

	// Assert
	await waitFor(async () =>
		expect(await cell(2, "ES1-wind")).toHaveTextContent("0.1"),
	);
	expect(await cell(2, "ES1-solar")).toHaveTextContent("0");
	expect(
		await screen.findByRole("region", { name: "Series draft" }),
	).toHaveTextContent("2 series changed");
	await user.click(
		within(screen.getByRole("toolbar", { name: "Range tools" })).getByRole(
			"button",
			{ name: "Undo" },
		),
	);
	await waitFor(async () =>
		expect(await cell(2, "ES1-wind")).toHaveTextContent("0.12"),
	);
});

test("the breadcrumbs end at Series, after a link back to the type", async () => {
	// Arrange
	arrangeSet();

	// Act
	await renderSet();

	// Assert
	const crumbs = within(
		await screen.findByRole("navigation", { name: "breadcrumb" }),
	);
	expect(crumbs.getByText("Series")).toHaveAttribute("aria-current", "page");
	expect(crumbs.getByRole("link", { name: /Generator/ })).toHaveAttribute(
		"href",
		"/projects/Iberia%202035/networks/iberia-base/components/generators",
	);
});

test("a cell that is not a number on another page is counted, not listed with a Go to", async () => {
	// Arrange
	arrangeSet();
	await renderSet();
	await userEvent.dblClick(await cell(0, "ES1-solar"));
	const input = await screen.findByRole("textbox", {
		name: `ES1-solar at ${LABELS[0]}`,
	});
	await userEvent.clear(input);
	await userEvent.type(input, "abc{Enter}");
	await screen.findByRole("alert");

	// Act
	await userEvent.click(
		pager().getByRole("button", { name: "Next 8 generators" }),
	);

	// Assert
	await cell(1, "PT3-wind");
	const problem = await screen.findByRole("alert");
	expect(problem).toHaveTextContent("1 cell is not a number");
	expect(problem).toHaveTextContent("1 cell in other series of the draft.");
	expect(problem).not.toHaveTextContent("ES1-solar");
	expect(
		within(problem).queryByRole("button", { name: "Go to" }),
	).not.toBeInTheDocument();
});

test("the old series grid URL of an input lands here with the attribute and version kept", async () => {
	// Arrange
	arrangeSet();

	// Act
	const { router } = await renderWithRouter({
		initialLocation: `${PAGE}/p_max_pu?version=v-7`,
	});

	// Assert
	await screen.findByRole("heading", { level: 1, name: /p_max_pu/ });
	expect(decodeURI(router.state.location.pathname)).toBe(
		"/projects/Iberia 2035/networks/iberia-base/components/generators/series",
	);
	expect(shownSearch(router)).toEqual({
		attribute: "p_max_pu",
		version: "v-7",
	});
	expect(await screen.findByLabelText("Filter generators")).toBeInTheDocument();
});

test("a cold open starts the reads that need no earlier answer while the network and the type list are held", async () => {
	// Arrange
	arrangeSet();
	const iberia = network("Iberia 2035", "iberia-base", {
		version_id: "v-7",
		timesteps: LABELS,
		component_counts: { generators: GENERATORS.length },
	});
	const started: string[] = [];
	let releaseNetwork = () => {};
	let releaseTypes = () => {};
	const networkHeld = new Promise<void>((resolve) => {
		releaseNetwork = resolve;
	});
	const typesHeld = new Promise<void>((resolve) => {
		releaseTypes = resolve;
	});
	server.use(
		getGetNetworkMockHandler(async () => {
			started.push("network");
			await networkHeld;
			return iberia;
		}),
		getListFrameworkComponentTypesMockHandler(async () => {
			started.push("types");
			await typesHeld;
			return componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]);
		}),
		getGetFrameworkComponentTypeMockHandler(() => {
			started.push("fields");
			return GENERATOR;
		}),
		getListComponentsMockHandler(() => {
			started.push("rows");
			return componentPage(GENERATORS);
		}),
		getGetNetworkSeriesIndexMockHandler(() => {
			started.push("index");
			return { version_id: "v-7", series: {} };
		}),
	);

	// Act
	const rendered = renderWithRouter({
		initialLocation: `${PAGE}?attribute=p_max_pu`,
	});

	// Assert
	await waitFor(() =>
		expect(started).toEqual(expect.arrayContaining(["rows", "index"])),
	);
	releaseNetwork();
	await waitFor(() =>
		expect(started).toEqual(expect.arrayContaining(["types", "fields"])),
	);
	releaseTypes();
	await rendered;
	await screen.findByRole("heading", { level: 1, name: /p_max_pu/ });
});

test("an unknown type whose own reads fail before the type list arrives still renders not-found", async () => {
	// Arrange
	arrangeSet();
	server.use(
		getListFrameworkComponentTypesMockHandler(async () => {
			await delay(100);
			return componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]);
		}),
		http.get("*/frameworks/:framework/component-types/:type", () =>
			problemResponse(500, "internal-error", "The type could not be read."),
		),
	);

	// Act
	await renderWithRouter({
		initialLocation: PAGE.replace("/generators/", "/widgets/"),
	});

	// Assert
	expect(await screen.findByText("Page not found")).toBeInTheDocument();
});

test("opening the series view sends series_view_opened once", async () => {
	// Arrange
	const track = startUserpilot();
	arrangeSet();

	// Act
	await renderSet();
	await cell(1, "ES1-solar");

	// Assert
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("series_view_opened");
});
