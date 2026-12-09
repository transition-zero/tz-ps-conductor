import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	ComponentOutputs,
	ExtendedFloat,
	FieldDescription,
	NetworkSeries,
	SeriesCsvSelection,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkOutputSeriesCsvMockHandler,
	getGetNetworkOutputSeriesMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesCsvMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import axe from "axe-core";
import { delay, HttpResponse } from "msw";
import { beforeEach, expect, onTestFinished, test } from "vitest";
import { handles, setWindow, stubPlotRect } from "@/components/chart/testing";
import { gridTestId, watchScroll } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
import { seriesQueryOptions } from "@/features/series/series-read";
import { seriesColours } from "@/features/series/utils";
import { arrange, field, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import { storeInIndexedDb } from "@/test/indexed-db";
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

const FIELDS: FieldDescription[] = [
	{
		...field("bus", { value_type: "string", required: true, rank: 1 }),
		references: {
			kind: "component",
			component_types: ["Bus"],
			type_from_field: null,
			component_type: null,
			strength: null,
			also_catalogue: false,
		},
	},
	field("carrier", { value_type: "string", rank: 2 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
	field("p_max_pu", {
		group: "operation",
		unit: "p.u.",
		default: 1,
		series: "optional",
		rank: 4,
	}),
	field("marginal_cost", {
		group: "costs",
		default: 0,
		series: "optional",
		rank: 5,
	}),
	field("p", {
		group: "operation",
		unit: "MW",
		rank: 2,
		series: "optional",
		pairedInput: null,
	}),
	field("p_set", {
		group: "operation",
		unit: "MW",
		rank: 3,
		pairedInput: null,
	}),
];

const generator = (name: string, body: Record<string, unknown>) =>
	({ component_type: "Generator", name, ...body }) as ComponentBody;

// Ten generators: a page of 8 and a page of 2. G02, G05 and G09 hold a series.
const GENERATORS = Array.from({ length: 10 }, (_, index) => {
	const number = String(index + 1).padStart(2, "0");
	return generator(`G${number}`, {
		bus: index < 5 ? "Z1" : "Z2",
		carrier: index % 2 === 0 ? "wind" : "solar",
		p_max_pu: 0.5,
	});
});

const LABELS = [
	"2019-01-07 00:00",
	"2019-01-07 01:00",
	"2019-01-07 02:00",
	"2019-01-07 03:00",
];

const HELD = { G02: 4, G05: 4, G09: 4 };

// Each series read the page sends, answered with every named component's values.
function countReads(handler = getGetNetworkSeriesMockHandler, labels = LABELS) {
	const reads: URL[] = [];
	server.use(
		handler(({ request }) => {
			const url = new URL(request.url);
			reads.push(url);
			const attribute = url.searchParams.get("attribute") ?? "";
			const series: Record<string, ExtendedFloat[]> = {};
			for (const name of url.searchParams.getAll("component")) {
				series[name] = labels.map(
					(_, index) => Number(name.slice(1)) / 10 + index / 100,
				);
			}
			return {
				version_id: url.searchParams.get("version") ?? "v7",
				timesteps: labels,
				series: { generators: { [attribute]: series } },
			} satisfies NetworkSeries;
		}),
	);
	return reads;
}

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: HELD } },
		timesteps: LABELS,
	});
});

const downloads = captureDownloads();

const PAGE = `${NETWORK}/components/generators/series`;

async function open(location = `${PAGE}?attribute=p_max_pu`) {
	const shown = await renderWithRouter({ initialLocation: location });
	await screen.findByRole("grid", { name: "Values" });
	return shown;
}

const values = () => screen.getByRole("grid", { name: "Values" });

const headers = () =>
	[...values().querySelectorAll(".ag-header-cell")].map((cell) =>
		(
			cell.querySelector(".column-header-name") ??
			cell.querySelector(".ag-header-cell-text")
		)?.textContent?.trim(),
	);

// A component's column; the pinned timestep column is `timestep`.
const cell = (row: string, column: string) =>
	within(values()).getByTestId(
		gridTestId.cell(row, column === "timestep" ? column : `c:${column}`),
	);

const searchOf = (router: { history: { location: { search: string } } }) =>
	new URLSearchParams(router.history.location.search);

test("the page shows 8 components and reads only those of them that hold a series", async () => {
	// Arrange
	const reads = countReads();

	// Act
	await open();

	// Assert
	await waitFor(() => expect(cell("1", "G05")).toHaveTextContent("0.51"));
	expect(headers()).toEqual([
		"timestep",
		"G01",
		"G02",
		"G03",
		"G04",
		"G05",
		"G06",
		"G07",
		"G08",
	]);
	expect(reads).toHaveLength(1);
	expect(reads[0]?.searchParams.getAll("component")).toEqual(["G02", "G05"]);
	expect(reads[0]?.searchParams.get("version")).toBe("v7");
	expect(cell("0", "timestep")).toHaveTextContent("2019-01-07 00:00");
	expect(cell("0", "G01")).toHaveTextContent("0.5");
	expect(screen.getByText("1–8 of 10")).toBeVisible();
});

test("Next page shows the last 2 and reads only their series", async () => {
	// Arrange
	const user = userEvent.setup();
	const reads = countReads();
	const { router } = await open();
	await waitFor(() => expect(reads).toHaveLength(1));

	// Act
	await user.click(screen.getByRole("button", { name: "Next page" }));

	// Assert
	await waitFor(() => expect(headers()).toEqual(["timestep", "G09", "G10"]));
	expect(searchOf(router).get("page")).toBe("2");
	expect(reads.at(-1)?.searchParams.getAll("component")).toEqual(["G09"]);
	expect(screen.getByText("9–10 of 10")).toBeVisible();
	expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
	expect(screen.getByRole("button", { name: "Previous page" })).toBeEnabled();
});

test("the pager reserves the width of its widest label with a hidden twin", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();

	// Act
	const twin = screen.getByText("10–10 of 10");
	await user.click(screen.getByRole("button", { name: "Next page" }));
	await screen.findByText("9–10 of 10");

	// Assert
	expect(twin).toBeInTheDocument();
	expect(twin).toHaveAttribute("aria-hidden", "true");
	expect(twin).toHaveClass("invisible");
});

test("a component with no series reads as its static value, and its line is dashed", async () => {
	// Arrange
	countReads();
	stubPlotRect(600, 280);

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G0`);

	// Assert
	expect(
		await screen.findByRole("button", { name: "G01 (static)" }),
	).toBeVisible();
	expect(screen.getByRole("button", { name: "G02" })).toBeVisible();
	expect(cell("3", "G01")).toHaveTextContent("0.5");
	const [g01, g02] = seriesColours(9);
	const lines = (colour: string | undefined) => [
		...document.querySelectorAll(`svg path[stroke="${colour}"]`),
	];
	expect(lines(g01).length).toBeGreaterThan(0);
	expect(
		lines(g01).every((path) => path.getAttribute("stroke-dasharray")),
	).toBe(true);
	expect(lines(g02).length).toBeGreaterThan(0);
	expect(lines(g02).some((path) => path.getAttribute("stroke-dasharray"))).toBe(
		false,
	);
});

test("a name typed just before Next page is clicked still applies", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	const { router } = await open();
	await user.click(screen.getByRole("button", { name: "Add filter" }));
	await user.click(
		await screen.findByRole("menuitem", { name: "Name contains" }),
	);
	await user.type(
		await screen.findByRole("textbox", { name: "Name contains" }),
		"G1",
	);

	// Act
	await user.click(screen.getByRole("button", { name: "Next page" }));

	// Assert
	await waitFor(() => expect(searchOf(router).get("name")).toBe("G1"));
	await waitFor(() => expect(headers()).toEqual(["timestep", "G10"]));
});

test("Name contains narrows the page by part of a name, and Clear brings every one back", async () => {
	// Arrange
	const user = userEvent.setup();
	const reads = countReads();
	const { router } = await open();
	await waitFor(() => expect(reads).toHaveLength(1));

	// Act
	await user.click(screen.getByRole("button", { name: "Add filter" }));
	await user.click(
		await screen.findByRole("menuitem", { name: "Name contains" }),
	);
	await user.type(
		await screen.findByRole("textbox", { name: "Name contains" }),
		"G1",
	);

	// Assert
	await waitFor(() => expect(headers()).toEqual(["timestep", "G10"]));
	expect(searchOf(router).get("name")).toBe("G1");
	expect(searchOf(router).has("component")).toBe(false);
	expect(
		screen.getByRole("button", { name: "Name contains G1" }),
	).toBeVisible();
	expect(screen.getByText("1–1 of 1")).toBeVisible();
	await user.click(screen.getByRole("button", { name: "Clear" }));
	await waitFor(() => expect(headers()).toHaveLength(9));
	expect(searchOf(router).has("name")).toBe(false);
});

test("Name is keeps the one component of that exact name, beside a Name contains chip", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	const { router } = await open(`${PAGE}?attribute=p_max_pu&name=G`);

	// Act
	await user.click(screen.getByRole("button", { name: "Add filter" }));
	await user.click(await screen.findByRole("menuitem", { name: "Name is" }));
	await user.type(
		await screen.findByRole("textbox", { name: "Name is" }),
		"G01",
	);

	// Assert
	await waitFor(() => expect(headers()).toEqual(["timestep", "G01"]));
	expect(searchOf(router).get("component")).toBe("G01");
	expect(searchOf(router).get("name")).toBe("G");
	expect(screen.getByRole("button", { name: "Name is G01" })).toBeVisible();
	expect(screen.getByRole("button", { name: "Name contains G" })).toBeVisible();
});

test.each([
	["Name contains", "name", "Name contains G1"],
	["Name is", "component", "Name is G1"],
])(
	"%s sends text typed just before Enter and focuses its chip",
	async (menu, param, chip) => {
		// Arrange
		const user = userEvent.setup();
		countReads();
		const { router } = await open();
		await user.click(screen.getByRole("button", { name: "Add filter" }));
		await user.click(await screen.findByRole("menuitem", { name: menu }));
		await user.type(await screen.findByRole("textbox", { name: menu }), "G1");

		// Act
		await user.keyboard("{Enter}");

		// Assert
		await waitFor(() => expect(searchOf(router).get(param)).toBe("G1"));
		await waitFor(() =>
			expect(screen.getByRole("button", { name: chip })).toHaveFocus(),
		);
	},
);

test("closing a name chip's popover with nothing typed takes the chip away and focuses Add filter", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(screen.getByRole("button", { name: "Add filter" }));
	await user.click(await screen.findByRole("menuitem", { name: "Name is" }));
	await user.click(await screen.findByRole("textbox", { name: "Name is" }));

	// Act
	await user.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: /^Name is/ })).toBeNull(),
	);
	expect(screen.getByRole("button", { name: "Add filter" })).toHaveFocus();
});

test("a name chip reopens its text on a click, and Remove takes its filter away", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	const { router } = await open(`${PAGE}?attribute=p_max_pu&name=G1`);

	// Act
	await user.click(screen.getByRole("button", { name: "Name contains G1" }));

	// Assert
	expect(
		await screen.findByRole("textbox", { name: "Name contains" }),
	).toHaveValue("G1");
	expect(screen.getByRole("dialog", { name: "Name contains" })).toBeVisible();
	await user.keyboard("{Escape}");
	await user.click(
		screen.getByRole("button", { name: "Remove the Name contains filter" }),
	);
	await waitFor(() => expect(searchOf(router).has("name")).toBe(false));
	expect(screen.getByRole("button", { name: "Add filter" })).toHaveFocus();
});

test("the series filter keeps those with or without a series", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();

	// Act
	await user.click(screen.getByRole("button", { name: "Add filter" }));
	await user.click(await screen.findByRole("menuitem", { name: "Series" }));
	await user.click(await screen.findByRole("radio", { name: "With a series" }));

	// Assert
	await waitFor(() =>
		expect(headers()).toEqual(["timestep", "G02", "G05", "G09"]),
	);
	expect(screen.getByText("1–3 of 3")).toBeVisible();
});

test("a reference's filter keeps the components naming a chosen value", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	const { router } = await open();

	// Act
	await user.click(screen.getByRole("button", { name: "Add filter" }));
	await user.click(await screen.findByRole("menuitem", { name: "bus" }));
	await user.click(await screen.findByRole("checkbox", { name: "Z2" }));
	await user.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(headers()).toEqual(["timestep", "G06", "G07", "G08", "G09", "G10"]),
	);
	expect(JSON.parse(searchOf(router).get("filter") ?? "{}")).toEqual({
		bus: ["Z2"],
	});
});

test("with nothing set, the filter bar holds only Add filter, and no Clear", async () => {
	// Arrange
	countReads();

	// Act
	await open();

	// Assert
	const bar = screen.getByLabelText("Filter generators");
	expect(within(bar).queryByRole("searchbox")).toBeNull();
	expect(within(bar).getByRole("button", { name: "Add filter" })).toBeVisible();
	expect(within(bar).queryByRole("button", { name: "Clear" })).toBeNull();
});

test("Add filter lists the name filters, Series and each filterable field, and a field in use leaves the menu", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	const { router } = await open();

	// Act
	await user.click(screen.getByRole("button", { name: "Add filter" }));
	const offered = (await screen.findAllByRole("menuitem")).map(
		(each) => each.textContent,
	);
	await user.click(screen.getByRole("menuitem", { name: "carrier" }));
	await user.click(await screen.findByRole("checkbox", { name: "wind" }));
	await user.keyboard("{Escape}");

	// Assert
	expect(offered).toEqual([
		"Name contains",
		"Name is",
		"Series",
		"bus",
		"carrier",
	]);
	await waitFor(() =>
		expect(JSON.parse(searchOf(router).get("filter") ?? "{}")).toEqual({
			carrier: ["wind"],
		}),
	);
	expect(
		await screen.findByRole("button", { name: "carrier is wind" }),
	).toBeVisible();
	await waitFor(() =>
		expect(headers()).toEqual(["timestep", "G01", "G03", "G05", "G07", "G09"]),
	);
	await user.click(screen.getByRole("button", { name: "Add filter" }));
	expect(
		(await screen.findAllByRole("menuitem")).map((each) => each.textContent),
	).toEqual(["Name contains", "Name is", "Series", "bus"]);
});

test("a chip's remove button takes its filter away", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	const { router } = await open(
		`${PAGE}?attribute=p_max_pu&filter=${encodeURIComponent('{"carrier":["wind"]}')}&series=with`,
	);

	// Act
	await user.click(
		screen.getByRole("button", { name: "Remove the carrier filter" }),
	);

	// Assert
	await waitFor(() => expect(searchOf(router).has("filter")).toBe(false));
	expect(screen.queryByRole("button", { name: "carrier is wind" })).toBeNull();
	expect(screen.getByRole("button", { name: "with a series" })).toBeVisible();
	expect(searchOf(router).get("series")).toBe("with");
});

test("Clear shows once a filter is set and takes the name and every filter away", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	const { router } = await open(
		`${PAGE}?attribute=p_max_pu&name=G0&filter=${encodeURIComponent('{"carrier":["wind"]}')}&series=without`,
	);

	// Act
	await user.click(screen.getByRole("button", { name: "Clear" }));

	// Assert
	await waitFor(() => expect(headers()).toHaveLength(9));
	expect(searchOf(router).has("name")).toBe(false);
	expect(searchOf(router).has("filter")).toBe(false);
	expect(searchOf(router).has("series")).toBe(false);
	expect(screen.queryByRole("button", { name: /^Name contains/ })).toBeNull();
	expect(screen.queryByRole("button", { name: /^carrier is/ })).toBeNull();
	expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
	expect(screen.getByRole("button", { name: "Add filter" })).toHaveFocus();
});

test("a link with a filter opens with its chip shown", async () => {
	// Arrange
	countReads();

	// Act
	await open(
		`${PAGE}?attribute=p_max_pu&filter=${encodeURIComponent('{"carrier":["wind"]}')}`,
	);

	// Assert
	expect(screen.getByRole("button", { name: "carrier is wind" })).toBeVisible();
	expect(screen.getByRole("button", { name: "Clear" })).toBeVisible();
});

test("a chip whose every value is cleared goes when its picker closes, and its filter leaves the URL", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	const { router } = await open(
		`${PAGE}?attribute=p_max_pu&filter=${encodeURIComponent('{"carrier":["wind"]}')}`,
	);

	// Act
	await user.click(screen.getByRole("button", { name: "carrier is wind" }));
	await user.click(await screen.findByRole("checkbox", { name: "wind" }));

	// Assert
	expect(screen.getByRole("checkbox", { name: "wind" })).not.toBeChecked();
	await user.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: /^carrier is/ })).toBeNull(),
	);
	expect(searchOf(router).has("filter")).toBe(false);
});

test("unticking a value no component holds keeps its picker open, and Escape then focuses Add filter", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: GENERATORS.map((row) => ({ ...row, carrier: "wind" })),
		},
		series: { generators: { p_max_pu: HELD } },
		timesteps: LABELS,
	});
	countReads();
	await renderWithRouter({
		initialLocation: `${PAGE}?attribute=p_max_pu&filter=${encodeURIComponent('{"carrier":["coal"]}')}`,
	});
	await user.click(
		await screen.findByRole("button", { name: "carrier is coal" }),
	);

	// Act
	await user.click(await screen.findByRole("checkbox", { name: "coal" }));

	// Assert
	expect(screen.getByRole("checkbox", { name: "coal" })).not.toBeChecked();
	await user.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: /^carrier/ })).toBeNull(),
	);
	expect(screen.getByRole("button", { name: "Add filter" })).toHaveFocus();
});

test("a value no component holds stays in its open picker while another value is ticked, and keeps focus when unticked", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await renderWithRouter({
		initialLocation: `${PAGE}?attribute=p_max_pu&filter=${encodeURIComponent('{"carrier":["coal"]}')}`,
	});
	await user.click(
		await screen.findByRole("button", { name: "carrier is coal" }),
	);
	const coal = await screen.findByRole("checkbox", { name: "coal" });
	coal.focus();

	// Act
	await user.keyboard(" ");

	// Assert
	expect(screen.getByRole("checkbox", { name: "coal" })).toHaveFocus();
	expect(screen.getByRole("checkbox", { name: "coal" })).not.toBeChecked();
	await user.click(screen.getByRole("checkbox", { name: "wind" }));
	expect(screen.getByRole("checkbox", { name: "coal" })).not.toBeChecked();
	await user.click(screen.getByRole("checkbox", { name: "coal" }));
	expect(screen.getByRole("checkbox", { name: "coal" })).toBeChecked();
});

test("a value the URL brings back while its picker is open stays ticked when another is ticked, and stays listed once unticked", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	const { router } = await open();
	await user.click(screen.getByRole("button", { name: "Add filter" }));
	await user.click(await screen.findByRole("menuitem", { name: "carrier" }));
	await screen.findByRole("checkbox", { name: "wind" });
	await act(async () => {
		await router.navigate({
			to: "/projects/$project/networks/$name/components/$type/series",
			params: { project: "gb", name: "zonal", type: "generators" },
			search: { attribute: "p_max_pu", filter: { carrier: ["coal"] } },
		});
	});
	await waitFor(() =>
		expect(screen.getByRole("checkbox", { name: "coal" })).toBeChecked(),
	);

	// Act
	await user.click(screen.getByRole("checkbox", { name: "wind" }));

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("checkbox", { name: "wind" })).toBeChecked(),
	);
	expect(screen.getByRole("checkbox", { name: "coal" })).toBeChecked();
	await user.click(screen.getByRole("checkbox", { name: "coal" }));
	await waitFor(() =>
		expect(screen.getByRole("checkbox", { name: "coal" })).not.toBeChecked(),
	);
});

test("Enter that accepts an input method's text leaves a name picker open", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(screen.getByRole("button", { name: "Add filter" }));
	await user.click(
		await screen.findByRole("menuitem", { name: "Name contains" }),
	);
	const input = await screen.findByRole("textbox", { name: "Name contains" });
	await user.type(input, "G0");

	// Act
	fireEvent.keyDown(input, { key: "Enter", isComposing: true });

	// Assert
	expect(
		await screen.findByRole("button", { name: "Name contains G0" }),
	).toBeVisible();
	await act(async () => new Promise((resolve) => setTimeout(resolve, 400)));
	expect(
		screen.getByRole("textbox", { name: "Name contains" }),
	).toBeInTheDocument();
});

test("a filter on a field the page does not offer shows no Clear", async () => {
	// Arrange
	countReads();

	// Act
	await open(
		`${PAGE}?attribute=p_max_pu&filter=${encodeURIComponent('{"old_field":["x"]}')}`,
	);

	// Assert
	expect(screen.getByRole("button", { name: "Add filter" })).toBeVisible();
	expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
});

test("Clear waits for a value when a new filter's picker is open", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(screen.getByRole("button", { name: "Add filter" }));

	// Act
	await user.click(await screen.findByRole("menuitem", { name: "carrier" }));

	// Assert
	await screen.findByRole("checkbox", { name: "wind" });
	expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
	await user.click(screen.getByRole("checkbox", { name: "wind" }));
	expect(await screen.findByRole("button", { name: "Clear" })).toBeVisible();
});

test("closing a picker puts focus on its chip, or on Add filter when the chip goes", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(screen.getByRole("button", { name: "Add filter" }));
	await user.click(await screen.findByRole("menuitem", { name: "carrier" }));
	await screen.findByRole("checkbox", { name: "wind" });

	// Act
	await user.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Add filter" })).toHaveFocus(),
	);
	await user.click(screen.getByRole("button", { name: "Add filter" }));
	await user.click(await screen.findByRole("menuitem", { name: "carrier" }));
	await user.click(await screen.findByRole("checkbox", { name: "wind" }));
	await user.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.getByRole("button", { name: "carrier is wind" }),
		).toHaveFocus(),
	);
});

test("Escape from the Add filter menu returns focus to Add filter", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open();
	await user.click(screen.getByRole("button", { name: "Add filter" }));
	const item = await screen.findByRole("menuitem", { name: "carrier" });
	await user.hover(item);
	await waitFor(() => expect(item).toHaveFocus());

	// Act
	await user.keyboard("{Escape}");

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Add filter" })).toHaveFocus(),
	);
});

const EVERY_FILTER = `${PAGE}?attribute=p_max_pu&name=G&component=G02&series=with&filter=${encodeURIComponent('{"bus":["Z1"],"carrier":["solar"]}')}`;

test("with every filter in use, removing a chip puts focus on Add filter once it returns", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open(EVERY_FILTER);
	expect(screen.queryByRole("button", { name: "Add filter" })).toBeNull();

	// Act
	await user.click(
		screen.getByRole("button", { name: "Remove the carrier filter" }),
	);

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Add filter" })).toHaveFocus(),
	);
});

test("with every filter in use, Clear puts focus on Add filter once it returns", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	await open(EVERY_FILTER);

	// Act
	await user.click(screen.getByRole("button", { name: "Clear" }));

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Add filter" })).toHaveFocus(),
	);
});

test("a field of many values finds one by typing in its picker", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: Array.from({ length: 50 }, (_, index) =>
				generator(`G${index}`, {
					bus: `B${String(index).padStart(2, "0")}`,
					carrier: "wind",
					p_max_pu: 0.5,
				}),
			),
		},
		series: { generators: { p_max_pu: {} } },
		timesteps: LABELS,
	});
	countReads();
	const { router } = await open();
	await user.click(screen.getByRole("button", { name: "Add filter" }));
	await user.click(await screen.findByRole("menuitem", { name: "bus" }));

	// Act
	await user.type(
		await screen.findByRole("searchbox", { name: "Search bus values" }),
		"B37",
	);
	await user.click(screen.getByRole("checkbox", { name: "B37" }));

	// Assert
	expect(screen.getAllByRole("checkbox")).toHaveLength(1);
	await waitFor(() =>
		expect(JSON.parse(searchOf(router).get("filter") ?? "{}")).toEqual({
			bus: ["B37"],
		}),
	);
});

test("choosing another attribute shows its series from the first page", async () => {
	// Arrange
	const user = userEvent.setup();
	const reads = countReads();
	const { router } = await open(`${PAGE}?attribute=p_max_pu&page=2`);

	// Act
	await user.click(screen.getByRole("combobox", { name: "Attribute" }));
	await user.click(
		await screen.findByRole("option", { name: "marginal_cost" }),
	);

	// Assert
	await waitFor(() =>
		expect(searchOf(router).get("attribute")).toBe("marginal_cost"),
	);
	expect(searchOf(router).has("page")).toBe(false);
	await waitFor(() => expect(headers()).toHaveLength(9));
	expect(cell("0", "G01")).toHaveTextContent("0");
	expect(reads.at(-1)?.searchParams.get("attribute")).toBe("p_max_pu");
});

test("without an attribute, the page shows the first holding a series", async () => {
	// Arrange
	countReads();

	// Act
	await open(PAGE);

	// Assert
	expect(screen.getByRole("combobox", { name: "Attribute" })).toHaveTextContent(
		/^p_max_pu\W*$/,
	);
	expect(screen.getByText("3 series")).toBeVisible();
	expect(screen.getByRole("combobox", { name: "Attribute" })).toHaveAttribute(
		"aria-current",
		"page",
	);
});

test("the attribute's list names each attribute, with no counts", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeSolved();
	countReads();
	await open(`${PAGE}?attribute=p_max_pu`);

	// Act
	await user.click(screen.getByRole("combobox", { name: "Attribute" }));

	// Assert
	expect(
		(await screen.findAllByRole("option")).map((each) => each.textContent),
	).toEqual(["p_max_pu", "marginal_cost", "p"]);
});

test("Import a sheet is the primary action", async () => {
	// Arrange
	countReads();

	// Act
	await open();

	// Assert
	expect(screen.getByRole("button", { name: "Import a sheet" })).toHaveClass(
		"bg-primary",
	);
});

test("an attribute that takes no series is not found", async () => {
	// Arrange
	countReads();

	// Act
	await renderWithRouter({ initialLocation: `${PAGE}?attribute=p_nom` });

	// Assert
	expect(await screen.findByText(/not found/i)).toBeVisible();
	expect(screen.queryByRole("grid", { name: "Values" })).toBeNull();
});

test("a page of series reading says so, with the count it waits on", async () => {
	// Arrange
	server.use(
		getGetNetworkSeriesMockHandler(async () => {
			await delay("infinite");
			return new HttpResponse(null) as never;
		}),
	);

	// Act
	await renderWithRouter({ initialLocation: `${PAGE}?attribute=p_max_pu` });

	// Assert
	expect(await screen.findByText("Loading 2 series…")).toHaveAttribute(
		"role",
		"status",
	);
	expect(screen.queryByRole("grid", { name: "Values" })).toBeNull();
});

test("a failed read says so with the server's detail, and Try again reads again", async () => {
	// Arrange
	const user = userEvent.setup();
	let answered = 0;
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			answered += 1;
			if (answered === 1)
				throw HttpResponse.json(
					{
						type: "/problems/timeout",
						title: "Timeout",
						status: 504,
						detail: "The server did not answer in time.",
					},
					{
						status: 504,
						headers: { "content-type": "application/problem+json" },
					},
				);
			const url = new URL(request.url);
			return {
				version_id: "v7",
				timesteps: LABELS,
				series: {
					generators: {
						p_max_pu: Object.fromEntries(
							url.searchParams
								.getAll("component")
								.map((name) => [name, LABELS.map(() => 0.3)]),
						),
					},
				},
			};
		}),
	);
	await renderWithRouter({ initialLocation: `${PAGE}?attribute=p_max_pu` });
	const alert = await screen.findByRole("alert");
	expect(alert).toHaveTextContent("Could not read the series.");
	expect(alert).toHaveTextContent("The server did not answer in time.");

	// Act
	await user.click(within(alert).getByRole("button", { name: "Try again" }));

	// Assert
	expect(await screen.findByRole("grid", { name: "Values" })).toBeVisible();
	await waitFor(() => expect(cell("0", "G02")).toHaveTextContent("0.3"));
	expect(answered).toBe(2);
});

const DAYS = Array.from({ length: 48 }, (_, index) =>
	new Date(Date.UTC(2019, 0, 7) + index * 3_600_000)
		.toISOString()
		.slice(0, 16)
		.replace("T", " "),
);

function arrangeTwoDays() {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { G02: 48 } } },
		timesteps: DAYS,
	});
	return countReads(getGetNetworkSeriesMockHandler, DAYS);
}

test("the time window sets the grid's rows to the window", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeTwoDays();
	stubPlotRect(600, 280);
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);
	await waitFor(() => expect(cell("0", "G02")).toHaveTextContent("0.2"));
	await user.click(screen.getByRole("button", { name: /^Time window/ }));

	// Act
	setWindow("2019-01-08T00:00", "2019-01-08T23:00");

	// Assert
	await waitFor(() =>
		expect(
			within(values()).queryByTestId(gridTestId.cell("0", "c:G02")),
		).toBeNull(),
	);
	expect(cell("24", "timestep")).toHaveTextContent("2019-01-08 00:00");
	expect(
		screen.getByText("24 of 48 timesteps · 8 Jan 00:00 to 8 Jan 23:00"),
	).toBeVisible();
});

test("the readout scrolls the grid to the hovered bucket, highlights its hours, and marks the first's cell the current time", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeTwoDays();
	stubPlotRect(600, 280);
	// A chart this narrow buckets the two days' hours by day.
	Object.defineProperty(HTMLElement.prototype, "clientWidth", {
		configurable: true,
		get(this: HTMLElement) {
			return this.matches('[data-slot="series-chart"]') ? 100 : 0;
		},
	});
	onTestFinished(() => {
		Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
	});
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);
	await waitFor(() => expect(cell("0", "G02")).toHaveTextContent("0.2"));
	const scrolled = watchScroll();
	screen.getByRole("img", { name: "p_max_pu of G02" }).focus();

	// Act
	await user.keyboard("{End}");

	// Assert
	await waitFor(() => expect(scrolled.at(-1) ?? 0).toBeGreaterThan(0));
	await waitFor(() =>
		expect(
			[...values().querySelectorAll('[role="row"].bg-brand-soft\\!')].map(
				(row) => row.getAttribute("row-id"),
			),
		).toEqual(Array.from({ length: 24 }, (_, hour) => String(24 + hour))),
	);
	expect([...values().querySelectorAll('[aria-current="time"]')]).toEqual([
		cell("24", "timestep"),
	]);
	expect(cell("24", "timestep")).toHaveRole("gridcell");
	expect(cell("24", "timestep")).toHaveAccessibleDescription(
		"The chart readout covers 2019-01-08 00:00 to 2019-01-08 23:00",
	);
});

test("the grid's selected timesteps shade the chart until Escape, and a selection of every row shades nothing", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeTwoDays();
	stubPlotRect(600, 280);
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);
	await waitFor(() => expect(cell("0", "G02")).toHaveTextContent("0.2"));
	const shade = () => document.querySelector("[data-slot=chart-shade]");

	// Act
	await user.click(cell("2", "G02"));
	await user.keyboard("{Shift>}");
	await user.click(cell("12", "G02"));
	await user.keyboard("{/Shift}");

	// Assert
	await waitFor(() => expect(shade()).not.toBeNull());

	// Act
	await user.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(shade()).toBeNull());

	// Act
	await user.click(cell("2", "G02"));
	await waitFor(() => expect(shade()).not.toBeNull());
	await user.keyboard("{Control>}a{/Control}");

	// Assert
	await waitFor(() => expect(shade()).toBeNull());
});

test("a timestep's cell stops being the current time when the readout moves off it", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeTwoDays();
	stubPlotRect(600, 280);
	Object.defineProperty(HTMLElement.prototype, "clientWidth", {
		configurable: true,
		get(this: HTMLElement) {
			return this.matches('[data-slot="series-chart"]') ? 100 : 0;
		},
	});
	onTestFinished(() => {
		Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
	});
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);
	await waitFor(() => expect(cell("0", "G02")).toHaveTextContent("0.2"));
	screen.getByRole("img", { name: "p_max_pu of G02" }).focus();
	await user.keyboard("{End}");
	await waitFor(() =>
		expect(cell("24", "timestep")).toHaveAttribute("aria-current", "time"),
	);

	// Act
	await user.keyboard("{Home}");

	// Assert
	await waitFor(() =>
		expect([...values().querySelectorAll('[aria-current="time"]')]).toEqual([
			cell("0", "timestep"),
		]),
	);
	expect(cell("0", "timestep")).toHaveAccessibleDescription(
		"The chart readout covers 2019-01-07 00:00 to 2019-01-07 23:00",
	);
	expect(cell("24", "timestep")).not.toHaveAttribute("aria-describedby");
});

test("an earlier version reads at that version and is read-only", async () => {
	// Arrange
	const reads = countReads();

	// Act
	await open(
		`${NETWORK}/versions/v3/components/generators/series?attribute=p_max_pu`,
	);

	// Assert
	expect(screen.getByText("Read-only")).toBeVisible();
	expect(await screen.findByText("Version 3")).toBeVisible();
	await waitFor(() => expect(reads).toHaveLength(1));
	expect(reads[0]?.searchParams.get("version")).toBe("v3");
	expect(screen.getByRole("link", { name: "Generators" })).toHaveAttribute(
		"href",
		`${NETWORK}/versions/v3/components/generators`,
	);
});

const SOLVED: ComponentOutputs = {
	status: "succeeded",
	values: {},
	series: Object.fromEntries(GENERATORS.map(({ name }) => [name, { p: 4 }])),
};

const Z1 = `filter=${encodeURIComponent('{"bus":["Z1"]}')}`;

function arrangeSolved() {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: HELD } },
		outputs: { generators: SOLVED },
		resultsRunId: "run-1234567890",
		timesteps: LABELS,
	});
	return countReads(getGetNetworkOutputSeriesMockHandler);
}

test("an output is read from the solve's results, read-only and without the series filter", async () => {
	// Arrange
	const reads = arrangeSolved();

	// Act
	await open(`${PAGE}?attribute=p&${Z1}`);

	// Assert
	await waitFor(() => expect(reads).toHaveLength(1));
	expect(reads[0]?.searchParams.getAll("component")).toEqual([
		"G01",
		"G02",
		"G03",
		"G04",
		"G05",
	]);
	expect(screen.getByText("Read-only")).toBeVisible();
	expect(await screen.findByText(/^Output of run /)).toBeVisible();
	await userEvent.click(screen.getByRole("button", { name: "Add filter" }));
	expect(
		(await screen.findAllByRole("menuitem")).map((each) => each.textContent),
	).toEqual(["Name contains", "Name is", "carrier"]);
	await userEvent.keyboard("{Escape}");
	expect(screen.getByRole("combobox", { name: "Attribute" })).toHaveTextContent(
		/^p\W*$/,
	);
	expect(screen.getByText("1–5 of 5")).toBeVisible();
});

test("Download writes the CSV of every matched component at the shown version", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	const asked: SeriesCsvSelection[] = [];
	server.use(
		getGetNetworkSeriesCsvMockHandler(async ({ request }) => {
			asked.push((await request.json()) as SeriesCsvSelection);
			return new HttpResponse("timestep,G02\n", {
				headers: { "content-type": "text/csv" },
			}) as never;
		}),
	);
	await open(
		`${PAGE}?attribute=p_max_pu&filter=${encodeURIComponent('{"bus":["Z1","Z2"]}')}`,
	);

	// Act
	await user.click(screen.getByRole("button", { name: "Download CSV" }));

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(asked).toEqual([
		{
			type: "generators",
			attribute: "p_max_pu",
			components: GENERATORS.map((row) => row.name),
			version: "v7",
		},
	]);
	expect(headers()).not.toContain("G09");
	expect(downloads[0]?.fileName).toBe("generators-p_max_pu.csv");
});

test("Download sends results_exported once the file is saved, and nothing when the CSV cannot be written", async () => {
	// Arrange
	const track = startUserpilot();
	const user = userEvent.setup();
	countReads();
	server.use(
		getGetNetworkSeriesCsvMockHandler(() => {
			throw HttpResponse.json(
				{ type: "/problems/unavailable", title: "Down", status: 503 },
				{ status: 503 },
			);
		}),
	);
	await open(`${PAGE}?attribute=p_max_pu`);

	// Act
	await user.click(screen.getByRole("button", { name: "Download CSV" }));

	// Assert
	expect(
		await screen.findByText("Could not download the series."),
	).toBeVisible();
	expect(track).not.toHaveBeenCalled();
	server.use(
		getGetNetworkSeriesCsvMockHandler(
			() =>
				new HttpResponse("timestep,G01\n", {
					headers: { "content-type": "text/csv" },
				}) as never,
		),
	);
	await user.click(screen.getByRole("button", { name: "Download CSV" }));
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(track.mock.calls).toEqual([
		["results_exported", { what: "series", table: "generator.p_max_pu" }],
	]);
});

test("an output named with dimensions is tabled under its base name", async () => {
	// Arrange
	const track = startUserpilot();
	const user = userEvent.setup();
	const attribute = "flow_out[carriers=power]";
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field(attribute, {
					group: "operation",
					rank: 9,
					series: "optional",
					pairedInput: null,
				}),
			],
		},
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: HELD } },
		outputs: {
			generators: {
				...SOLVED,
				series: Object.fromEntries(
					GENERATORS.map(({ name }) => [name, { [attribute]: 4 }]),
				),
			},
		},
		resultsRunId: "run-1234567890",
		timesteps: LABELS,
	});
	countReads(getGetNetworkOutputSeriesMockHandler);
	server.use(
		getGetNetworkOutputSeriesCsvMockHandler(
			() =>
				new HttpResponse("timestep,G01\n", {
					headers: { "content-type": "text/csv" },
				}) as never,
		),
	);
	await open(`${PAGE}?attribute=${encodeURIComponent(attribute)}&${Z1}`);

	// Act
	await user.click(screen.getByRole("button", { name: "Download CSV" }));

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(track.mock.calls).toEqual([
		["results_exported", { what: "series", table: "generator.flow_out" }],
	]);
});

test("an output's Download writes the solve's CSV", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeSolved();
	const asked: SeriesCsvSelection[] = [];
	server.use(
		getGetNetworkOutputSeriesCsvMockHandler(async ({ request }) => {
			asked.push((await request.json()) as SeriesCsvSelection);
			return new HttpResponse("timestep,G01\n", {
				headers: { "content-type": "text/csv" },
			}) as never;
		}),
	);
	await open(`${PAGE}?attribute=p&${Z1}`);

	// Act
	await user.click(screen.getByRole("button", { name: "Download CSV" }));

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(asked[0]?.components).toEqual(["G01", "G02", "G03", "G04", "G05"]);
	expect(asked[0]?.attribute).toBe("p");
});

test("the draft's edits show on the page, and its Download waits for them to be saved", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G02: { "1": "0.9" } } } },
	});

	// Act
	await open();

	// Assert
	await waitFor(() => expect(cell("1", "G02")).toHaveTextContent("0.9"));
	expect(cell("0", "G02")).toHaveTextContent("0.2");
	const download = screen.getByRole("button", { name: "Download CSV" });
	expect(download).toHaveAttribute("aria-disabled", "true");
	expect(download).toHaveAccessibleDescription(
		"Save the draft before downloading.",
	);
	await user.hover(download);
	await waitFor(() =>
		expect(
			screen.getAllByText("Save the draft before downloading."),
		).toHaveLength(2),
	);
});

test("axe finds nothing on the page", async () => {
	// Arrange
	countReads();
	stubPlotRect(600, 280);
	const { container } = await open();
	await waitFor(() => expect(cell("1", "G05")).toHaveTextContent("0.51"));

	// Act
	const results = await axe.run(container);

	// Assert
	expect(results.violations).toEqual([]);
});

test("a page number past the last shows the last page", async () => {
	// Arrange
	countReads();

	// Act
	await open(`${PAGE}?attribute=p_max_pu&page=99`);

	// Assert
	await waitFor(() => expect(headers()).toEqual(["timestep", "G09", "G10"]));
	expect(screen.getByText("9–10 of 10")).toBeVisible();
});

test("a filter given as JSON text in the URL narrows the page", async () => {
	// Arrange
	countReads();

	// Act
	await open(
		`${PAGE}?attribute=p_max_pu&filter={"carrier":["solar"],"bus":["Z1"]}`,
	);

	// Assert
	await waitFor(() => expect(headers()).toEqual(["timestep", "G02", "G04"]));
});

test("a series the side panel read first leaves the page its own read", async () => {
	// Arrange
	const reads = countReads();
	const { router, queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("G01", "name"));
	queryClient.setQueryData(
		seriesQueryOptions({
			project: "gb",
			network: "zonal",
			type: "generators",
			attribute: "p_max_pu",
			component: "G02",
			version: "v7",
			steps: 4,
		}).queryKey,
		{ version_id: "v7", timesteps: LABELS, values: [1, 2, 3, 4] },
	);

	// Act
	await router.navigate({
		to: "/projects/$project/networks/$name/components/$type/series",
		params: { project: "gb", name: "zonal", type: "generators" },
		search: { attribute: "p_max_pu", name: "G02" },
	});

	// Assert
	await waitFor(() => expect(cell("1", "G02")).toHaveTextContent("0.21"));
	expect(reads).toHaveLength(1);
});

test("labels that are not dates are shown as they are", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { G02: 2 } } },
		timesteps: ["peak", "offpeak"],
	});
	countReads(getGetNetworkSeriesMockHandler, ["peak", "offpeak"]);

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);

	// Assert
	expect(
		await screen.findByText("2 timesteps · peak to offpeak"),
	).toBeVisible();
	expect(cell("1", "timestep")).toHaveTextContent("offpeak");
});

test("a network with no time axis shows an empty grid", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		timesteps: [],
	});

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G01`);

	// Assert
	expect(screen.getByText("0 timesteps")).toBeVisible();
});

test("the read is sized by the time axis at the rows' version, not the network's newer one", async () => {
	// Arrange
	const reads = countReads();
	const longer = [...LABELS, "2019-01-07 04:00", "2019-01-07 05:00"];
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			const asked = new URL(request.url).searchParams.get("version");
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				framework: "pypsa",
				version_id: asked ?? "v8",
				status: "not_run",
				timesteps: asked === "v7" ? LABELS : longer,
				component_counts: { generators: 10 },
				derived_values: [],
				results_run_id: null,
				constraints: [],
			});
		}),
	);

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);

	// Assert
	await waitFor(() => expect(reads).toHaveLength(1));
	expect(reads[0]?.searchParams.get("limit")).toBe("4");
	expect(screen.getByText(/^4 timesteps/)).toBeVisible();
});

test("a series the draft removes is unset: not counted, not read, and blank", async () => {
	// Arrange
	const reads = countReads();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { G02: true } } },
	});

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G0`);

	// Assert
	await waitFor(() => expect(reads).toHaveLength(1));
	expect(reads[0]?.searchParams.getAll("component")).toEqual(["G05"]);
	expect(screen.getByRole("combobox", { name: "Attribute" })).toHaveTextContent(
		/^p_max_pu\W*$/,
	);
	expect(screen.getByText("2 series")).toBeVisible();
	expect(cell("0", "G02")).toHaveAttribute(
		"title",
		"Type or paste to give G02 a series.",
	);
	const shown = cell("0", "G02").cloneNode(true) as HTMLElement;
	for (const hidden of shown.querySelectorAll("[hidden]")) hidden.remove();
	expect(shown).toHaveTextContent(/^$/);
	expect(screen.getByText("1–8 of 9")).toBeVisible();
});

test("a static value the draft edits shows as edited", async () => {
	// Arrange
	countReads();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "G01",
				patch: { p_max_pu: 0.7 },
				before: { p_max_pu: 0.5 },
			},
		],
		series: {},
	});

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G01`);

	// Assert
	await waitFor(() => expect(cell("0", "G01")).toHaveTextContent("0.7"));
});

test("a component the draft renames keeps Download off until saved", async () => {
	// Arrange
	countReads();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "G06",
				patch: { name: "G06b" },
				before: { name: "G06" },
			},
		],
		series: {},
	});

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G06`);

	// Assert
	expect(screen.getByRole("button", { name: "Download CSV" })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
});

test("an output that is a single value has no page, whatever its results hold", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		outputs: {
			generators: {
				...SOLVED,
				series: { G01: { p: 4, p_set: 4 } },
			},
		},
		resultsRunId: "run-1234567890",
		timesteps: LABELS,
	});

	// Act
	await renderWithRouter({ initialLocation: `${PAGE}?attribute=p_set` });

	// Assert
	expect(await screen.findByText(/not found/i)).toBeVisible();
});

test("an output with no results has no page", async () => {
	// Arrange
	countReads(getGetNetworkOutputSeriesMockHandler);

	// Act
	await renderWithRouter({ initialLocation: `${PAGE}?attribute=p` });

	// Assert
	expect(await screen.findByText(/not found/i)).toBeVisible();
});

test("a port-family member's series has its page", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("efficiency", { default: 1, series: "optional", rank: 6 }),
			],
		},
		families: {
			generators: [
				{
					name: "efficiency",
					members: "efficiency2, efficiency3, …",
					pattern: "^efficiency\\d+$",
					base: "efficiency",
					input: true,
					references: null,
				},
			],
		},
		rows: { generators: GENERATORS },
		series: { generators: { efficiency2: { G02: 4 } } },
		timesteps: LABELS,
	});
	const reads = countReads();

	// Act
	await open(`${PAGE}?attribute=efficiency2&name=G02`);

	// Assert
	await waitFor(() => expect(reads).toHaveLength(1));
	expect(reads[0]?.searchParams.get("attribute")).toBe("efficiency2");
	expect(screen.getByRole("combobox", { name: "Attribute" })).toHaveTextContent(
		/^efficiency2\W*$/,
	);
	expect(screen.getByText("1 series")).toBeVisible();
});

const YEAR = Array.from({ length: 8760 }, (_, index) =>
	new Date(Date.UTC(2019, 0, 1) + index * 3_600_000)
		.toISOString()
		.slice(0, 16)
		.replace("T", " "),
);

test("over a year, moving the strip sets the grid's rows and the readout highlights its own hour", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { G02: 8760 } } },
		timesteps: YEAR,
	});
	countReads(getGetNetworkSeriesMockHandler, YEAR);
	stubPlotRect(600, 280);
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);
	await user.click(screen.getByRole("button", { name: /^Time window/ }));
	setWindow("2019-01-14T00:00", "2019-01-20T23:00");
	await user.keyboard("{Escape}");

	// Act
	handles().start.focus();
	await user.keyboard("{ArrowRight}");

	// Assert
	await waitFor(() =>
		expect(screen.getByText(/^144 of 8,760 timesteps/)).toBeVisible(),
	);
	await waitFor(() =>
		expect(
			within(values()).queryByTestId(gridTestId.cell("335", "c:G02")),
		).toBeNull(),
	);
	expect(cell("336", "timestep")).toHaveTextContent("2019-01-15 00:00");

	// Act
	screen.getByRole("img", { name: "p_max_pu of G02" }).focus();
	await user.keyboard("{Home}");

	// Assert
	await waitFor(() =>
		expect(cell("336", "G02").closest('[role="row"]')).toHaveClass(
			"bg-brand-soft!",
		),
	);
});

test("on a page of several, an edited series draws as one line of its own", async () => {
	// Arrange
	countReads();
	stubPlotRect(600, 280);
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { G02: { "1": "0.9" } } } },
	});

	// Act
	await open();

	// Assert
	expect(await screen.findByRole("button", { name: "G02" })).toBeVisible();
	expect(screen.queryByRole("button", { name: "G02 edited" })).toBeNull();
	expect(screen.queryByRole("button", { name: "G02 saved" })).toBeNull();
});

test("a timestep with zero seconds reads in the app's form", async () => {
	// Arrange
	const withSeconds = LABELS.map((label) => `${label}:00`);
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { G02: 4 } } },
		timesteps: withSeconds,
	});
	countReads(getGetNetworkSeriesMockHandler, withSeconds);

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);

	// Assert
	await waitFor(() =>
		expect(cell("1", "timestep")).toHaveTextContent(/^2019-01-07 01:00$/),
	);
});

test("Download waits for the series index the matches depend on", async () => {
	// Arrange
	countReads();
	server.use(
		getGetNetworkSeriesIndexMockHandler(async () => {
			await delay("infinite");
			return { version_id: "v7", series: {} };
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: `${PAGE}?attribute=p_max_pu&series=without`,
	});
	await screen.findByRole("combobox", { name: "Attribute" });

	// Assert
	expect(screen.getByRole("button", { name: "Download CSV" })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
});

test("Download stays off when the series index cannot be read", async () => {
	// Arrange
	countReads();
	server.use(
		getGetNetworkSeriesIndexMockHandler(() => {
			throw HttpResponse.json(
				{ type: "/problems/boom", title: "Boom", status: 500, detail: "No." },
				{
					status: 500,
					headers: { "content-type": "application/problem+json" },
				},
			);
		}),
	);

	// Act
	await renderWithRouter({
		initialLocation: `${PAGE}?attribute=p_max_pu&series=without`,
	});
	await screen.findByRole("alert");

	// Assert
	expect(screen.getByRole("button", { name: "Download CSV" })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
});

test("components named constructor and __proto__ keep their own values", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: [
				generator("constructor", { bus: "Z1", carrier: "wind", p_max_pu: 0.5 }),
				generator("__proto__", { bus: "Z2", carrier: "solar", p_max_pu: 0.5 }),
			],
		},
		series: { generators: { p_max_pu: { ["__proto__"]: 4 } } },
		timesteps: LABELS,
	});
	server.use(
		getGetNetworkSeriesMockHandler(() => ({
			version_id: "v7",
			timesteps: LABELS,
			series: {
				generators: {
					p_max_pu: JSON.parse('{"__proto__": [0.11, 0.12, 0.13, 0.14]}'),
				},
			},
		})),
	);

	// Act
	await open(`${PAGE}?attribute=p_max_pu`);

	// Assert
	await waitFor(() => expect(cell("1", "__proto__")).toHaveTextContent("0.12"));
	expect(cell("1", "constructor")).toHaveTextContent("0.5");
	expect(screen.getByText("1–2 of 2")).toBeVisible();
});

test("a port-family member the index holds is offered and chosen by default", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				...FIELDS.filter((each) => each.name !== "p_max_pu"),
				field("efficiency", { default: 1, series: "optional", rank: 6 }),
			],
		},
		families: {
			generators: [
				{
					name: "efficiency",
					members: "efficiency2, efficiency3, …",
					pattern: "^efficiency\\d+$",
					base: "efficiency",
					input: true,
					references: null,
				},
			],
		},
		rows: { generators: GENERATORS },
		series: { generators: { efficiency2: { G02: 4 } } },
		timesteps: LABELS,
	});
	const reads = countReads();

	// Act
	await open(`${PAGE}?name=G02`);

	// Assert
	await waitFor(() => expect(reads).toHaveLength(1));
	expect(reads[0]?.searchParams.get("attribute")).toBe("efficiency2");
	await userEvent.click(screen.getByRole("combobox", { name: "Attribute" }));
	expect(
		await screen.findByRole("option", { name: "efficiency2" }),
	).toBeVisible();
});

test("an attribute whose every series the draft removes is not the default", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: {
			generators: { p_max_pu: { G02: 4 }, marginal_cost: { G05: 4 } },
		},
		timesteps: LABELS,
	});
	countReads();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { G02: true } } },
	});

	// Act
	await open(PAGE);

	// Assert
	await waitFor(() =>
		expect(
			screen.getByRole("combobox", { name: "Attribute" }),
		).toHaveTextContent(/^marginal_cost\W*$/),
	);
	expect(screen.getByText("1 series")).toBeVisible();
});

test("a label that starts with a date but is no timestep is shown as it is", async () => {
	// Arrange
	const labels = ["2019-01-07 peak", "2019-01-07 offpeak"];
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { G02: 2 } } },
		timesteps: labels,
	});
	countReads(getGetNetworkSeriesMockHandler, labels);

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);

	// Assert
	expect(
		await screen.findByText(
			"2 timesteps · 2019-01-07 peak to 2019-01-07 offpeak",
		),
	).toBeVisible();
});

test("a label with seconds and a T keeps its time in the extent", async () => {
	// Arrange
	const labels = ["2019-01-07T03:00:00", "2019-01-07T04:00:00"];
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { G02: 2 } } },
		timesteps: labels,
	});
	countReads(getGetNetworkSeriesMockHandler, labels);

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);

	// Assert
	expect(
		await screen.findByText("2 timesteps · 7 Jan 03:00 to 7 Jan 04:00"),
	).toBeVisible();
});

test("one timestep reads in the singular", async () => {
	// Arrange
	const labels = ["2019-01-07 00:00"];
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { G02: 1 } } },
		timesteps: labels,
	});
	countReads(getGetNetworkSeriesMockHandler, labels);

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);

	// Assert
	expect(
		await screen.findByText("1 timestep · 7 Jan 00:00 to 7 Jan 00:00"),
	).toBeVisible();
});

test("an unset series is not called static", async () => {
	// Arrange
	countReads();
	stubPlotRect(600, 280);
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { G02: true } } },
	});

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G0`);

	// Assert
	expect(
		await screen.findByRole("button", { name: "G01 (static)" }),
	).toBeVisible();
	expect(screen.getByRole("button", { name: "G02" })).toBeVisible();
	expect(screen.queryByRole("button", { name: "G02 (static)" })).toBeNull();
});

test("an output whose results go after a solve falls back to the default attribute", async () => {
	// Arrange
	arrangeSolved();
	const { queryClient, router, unmount } = await open(
		`${PAGE}?attribute=p&page=2`,
	);
	expect(screen.getByRole("combobox", { name: "Attribute" })).toHaveTextContent(
		/^p\W*$/,
	);
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: HELD } },
		timesteps: LABELS,
	});
	countReads();

	// Act
	await act(async () => queryClient.invalidateQueries());

	// Assert
	await waitFor(() =>
		expect(
			screen.getByRole("combobox", { name: "Attribute" }),
		).toHaveTextContent(/^p_max_pu\W*$/),
	);
	await waitFor(() => expect(searchOf(router).has("attribute")).toBe(false));
	expect(searchOf(router).has("page")).toBe(false);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Add filter" }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Name contains" }),
	);
	await userEvent.type(
		await screen.findByRole("textbox", { name: "Name contains" }),
		"G1",
	);

	// Assert
	await waitFor(() => expect(searchOf(router).get("name")).toBe("G1"));
	expect(searchOf(router).has("attribute")).toBe(false);

	// Act
	unmount();
	await renderWithRouter({
		initialLocation: `${router.history.location.pathname}${router.history.location.search}`,
	});

	// Assert
	expect(
		await screen.findByRole("grid", { name: "Values" }),
	).toBeInTheDocument();
});

test("a draft on another version and axis leaves the saved values", async () => {
	// Arrange
	countReads();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v6",
		entries: [],
		series: { generators: { p_max_pu: { G02: { "1": "0.9" } } } },
		seriesBaseAxis: {
			count: 3,
			first: "2019-01-01 00:00",
			last: "2019-01-01 02:00",
			digest: "x",
		},
	});

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);

	// Assert
	await waitFor(() => expect(cell("1", "G02")).toHaveTextContent("0.21"));
});

test("a series only the draft holds is not read, and shows the draft's values", async () => {
	// Arrange
	const reads = countReads();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: {
				p_max_pu: { G01: new Float64Array([0.7, 0.7, 0.7, 0.7]) },
			},
		},
	});

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G0`);

	// Assert
	await waitFor(() => expect(cell("1", "G01")).toHaveTextContent("0.7"));
	expect(
		reads.every(
			(read) => !read.searchParams.getAll("component").includes("G01"),
		),
	).toBe(true);
});

test("a readout over a day's bucket highlights every hour of it", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { G02: 8760 } } },
		timesteps: YEAR,
	});
	countReads(getGetNetworkSeriesMockHandler, YEAR);
	stubPlotRect(600, 280);
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);
	await waitFor(() => expect(cell("0", "G02")).toHaveTextContent("0.2"));

	// Act
	screen.getByRole("img", { name: "p_max_pu of G02" }).focus();
	await userEvent.keyboard("{Home}");

	// Assert
	const row = (step: string) => cell(step, "timestep").closest('[role="row"]');
	await waitFor(() => expect(row("0")).toHaveClass("bg-brand-soft!"));
	await waitFor(() => expect(row("1")).toHaveClass("bg-brand-soft!"));
});

test("an output's Download counts only the matched components that hold it", async () => {
	// Arrange
	const user = userEvent.setup();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		outputs: {
			generators: {
				...SOLVED,
				series: { G01: { p: 4 }, G03: { p: 4 } },
			},
		},
		resultsRunId: "run-1234567890",
		timesteps: LABELS,
	});
	countReads(getGetNetworkOutputSeriesMockHandler);
	const asked: SeriesCsvSelection[] = [];
	server.use(
		getGetNetworkOutputSeriesCsvMockHandler(async ({ request }) => {
			asked.push((await request.json()) as SeriesCsvSelection);
			return new HttpResponse("timestep,G01\n", {
				headers: { "content-type": "text/csv" },
			}) as never;
		}),
	);
	await open(`${PAGE}?attribute=p&name=G0`);

	// Act
	await user.click(screen.getByRole("button", { name: "Download CSV" }));

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(asked[0]?.components).toEqual(["G01", "G03"]);
	expect(screen.getByText("2 series")).toBeVisible();
});

test("an output's Download is off when no matched component holds it", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		outputs: {
			generators: { ...SOLVED, series: { G01: { p: 4 } } },
		},
		resultsRunId: "run-1234567890",
		timesteps: LABELS,
	});
	countReads(getGetNetworkOutputSeriesMockHandler);

	// Act
	await open(`${PAGE}?attribute=p&name=G1`);

	// Assert
	expect(screen.getByRole("button", { name: "Download CSV" })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
});

test("a component the draft deletes counts toward no attribute", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: {
			generators: { p_max_pu: { G02: 4 }, marginal_cost: { G05: 4 } },
		},
		timesteps: LABELS,
	});
	countReads();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "generators",
				name: "G02",
				cascade: false,
				referrers: [],
			},
		],
		series: {},
	});

	// Act
	await open(PAGE);

	// Assert
	await waitFor(() =>
		expect(
			screen.getByRole("combobox", { name: "Attribute" }),
		).toHaveTextContent(/^marginal_cost\W*$/),
	);
	await userEvent.click(screen.getByRole("combobox", { name: "Attribute" }));
	await userEvent.click(
		await screen.findByRole("option", { name: "p_max_pu" }),
	);
	expect(await screen.findByText("0 series")).toBeVisible();
});

test("one series' key in the grid is the chart line's colour", async () => {
	// Arrange
	countReads();
	stubPlotRect(600, 280);

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);

	// Assert
	const key = await waitFor(() => {
		const found = values().querySelector('[data-slot="series-key"]');
		if (found === null) throw new Error("no key");
		return found;
	});
	expect(key.getAttribute("style")).toContain("var(--chart-1)");
});

test("a zoned label reads the same in the extent as in the grid", async () => {
	// Arrange
	const labels = ["2019-01-07T03:00+01:00", "2019-01-07T04:00+01:00"];
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { G02: 2 } } },
		timesteps: labels,
	});
	countReads(getGetNetworkSeriesMockHandler, labels);

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);

	// Assert
	await waitFor(() => expect(cell("0", "G02")).toHaveTextContent("0.2"));
	const first = cell("0", "timestep").textContent ?? "";
	const last = cell("1", "timestep").textContent ?? "";
	expect(screen.getByText(`2 timesteps · ${first} to ${last}`)).toBeVisible();
});

test("a page step that first finds the output gone shows the default attribute, not a missing page", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeSolved();
	const { router, queryClient } = await open(`${PAGE}?attribute=p`);
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: HELD } },
		timesteps: LABELS,
	});
	countReads();
	// As time passing does: the next navigation reads them again.
	await act(async () => queryClient.invalidateQueries({ refetchType: "none" }));

	// Act
	await user.click(screen.getByRole("button", { name: "Next page" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.getByRole("combobox", { name: "Attribute" }),
		).toHaveTextContent(/^p_max_pu\W*$/),
	);
	expect(searchOf(router).has("attribute")).toBe(false);
	expect(searchOf(router).has("page")).toBe(false);
	expect(screen.queryByText(/not found/i)).toBeNull();
});

test("a filter on a value no component holds any more matches none, and stays shown to clear", async () => {
	// Arrange
	countReads();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: GENERATORS.slice(0, 5).map(({ name }) => ({
			op: "delete",
			type: "generators",
			name,
			cascade: false,
			referrers: [],
		})),
		series: {},
	});

	// Act
	await renderWithRouter({
		initialLocation: `${PAGE}?attribute=p_max_pu&filter=${encodeURIComponent('{"bus":["Z1"]}')}`,
	});

	// Assert
	expect(await screen.findByText("No generators match.")).toBeVisible();
	expect(screen.getByRole("button", { name: "bus is Z1" })).toBeVisible();
	expect(screen.getByRole("button", { name: "Download CSV" })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
});

test("a label with a timestep's start and more after it is shown as it is", async () => {
	// Arrange
	const labels = ["2019-01-07 03:00 peak", "2019-01-07 04:00 offpeak"];
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { G02: 2 } } },
		timesteps: labels,
	});
	countReads(getGetNetworkSeriesMockHandler, labels);

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);

	// Assert
	expect(
		await screen.findByText(
			"2 timesteps · 2019-01-07 03:00 peak to 2019-01-07 04:00 offpeak",
		),
	).toBeVisible();
});

test("a label's seconds stay in the extent", async () => {
	// Arrange
	const labels = ["2019-01-07 03:00:30", "2019-01-07 04:00:30"];
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { G02: 2 } } },
		timesteps: labels,
	});
	countReads(getGetNetworkSeriesMockHandler, labels);

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);

	// Assert
	expect(
		await screen.findByText("2 timesteps · 7 Jan 03:00:30 to 7 Jan 04:00:30"),
	).toBeVisible();
});

test("an earlier version's page whose output goes falls back there, keeping the version", async () => {
	// Arrange
	arrangeSolved();
	const { queryClient, router } = await open(
		`${NETWORK}/versions/v3/components/generators/series?attribute=p`,
	);
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: HELD } },
		timesteps: LABELS,
	});
	countReads();

	// Act
	await act(async () => queryClient.invalidateQueries());

	// Assert
	await waitFor(() => expect(searchOf(router).has("attribute")).toBe(false));
	expect(router.state.location.pathname).toBe(
		`${NETWORK}/versions/v3/components/generators/series`,
	);
});

test("another version's page for an output that version's solve does not hold is not found", async () => {
	// Arrange
	arrangeSolved();
	server.use(
		getListComponentsMockHandler(({ request }) => {
			const version = new URL(request.url).searchParams.get("version");
			return {
				version_id: version ?? "v7",
				items: GENERATORS,
				total: GENERATORS.length,
				limit: null,
				offset: 0,
				outputs:
					version === "v4"
						? { status: "not_run", values: {}, series: {} }
						: SOLVED,
			};
		}),
	);
	const { router } = await open(
		`${NETWORK}/versions/v3/components/generators/series?attribute=p`,
	);

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name/versions/$version/components/$type/series",
			params: {
				project: "gb",
				name: "zonal",
				version: "v4",
				type: "generators",
			},
			search: { attribute: "p" },
		}),
	);

	// Assert
	expect(await screen.findByText(/not found/i)).toBeVisible();
});

test("a filter given as null is left out", async () => {
	// Arrange
	countReads();
	const { router } = await open(`${PAGE}?attribute=p_max_pu&name=G0`);

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name/components/$type/series",
			params: { project: "gb", name: "zonal", type: "generators" },
			search: { attribute: "p_max_pu", filter: null } as never,
		}),
	);

	// Assert
	await waitFor(() => expect(headers()).toHaveLength(9));
	expect(screen.getByText("1–8 of 10")).toBeVisible();
});

test("a page that is no number opens page 1", async () => {
	// Arrange
	countReads();
	const { router } = await open(`${PAGE}?attribute=p_max_pu&name=G0`);

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name/components/$type/series",
			params: { project: "gb", name: "zonal", type: "generators" },
			search: { attribute: "p_max_pu", page: { toString: 0 } } as never,
		}),
	);

	// Assert
	await waitFor(() => expect(headers()).toHaveLength(9));
});

test("a filter keeps only the values that are text or numbers", async () => {
	// Arrange
	countReads();
	const { router } = await open(`${PAGE}?attribute=p_max_pu&name=G0`);

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name/components/$type/series",
			params: { project: "gb", name: "zonal", type: "generators" },
			search: {
				attribute: "p_max_pu",
				filter: { bus: [{ toString: 0 }, "Z2"], carrier: [{}] },
			} as never,
		}),
	);

	// Assert
	await waitFor(() =>
		expect(headers()).toEqual(["timestep", "G06", "G07", "G08", "G09", "G10"]),
	);
	expect(JSON.parse(searchOf(router).get("filter") ?? "null")).toEqual({
		bus: ["Z2"],
	});
});

test("a label that is no real date is shown as it is", async () => {
	// Arrange
	const labels = ["2030-13-05 10:00", "2030-02-30 10:00"];
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { G02: 2 } } },
		timesteps: labels,
	});
	countReads(getGetNetworkSeriesMockHandler, labels);

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);

	// Assert
	expect(
		await screen.findByText(
			"2 timesteps · 2030-13-05 10:00 to 2030-02-30 10:00",
		),
	).toBeVisible();
});

test("a component the draft moves into the matches keeps Download off until saved", async () => {
	// Arrange
	countReads();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "G02",
				patch: { bus: "Z2" },
				before: { bus: "Z1" },
			},
		],
		series: {},
	});

	// Act
	await open(
		`${PAGE}?attribute=p_max_pu&filter=${encodeURIComponent('{"bus":["Z2"]}')}`,
	);

	// Assert
	expect(screen.getByRole("button", { name: "Download CSV" })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
});

test("a reference's filter names a component the draft renames by its new name", async () => {
	// Arrange
	const user = userEvent.setup();
	countReads();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "buses",
				name: "Z1",
				patch: { name: "Z1b" },
				before: { name: "Z1" },
			},
		],
		series: {},
	});
	await open();

	// Act
	await user.click(screen.getByRole("button", { name: "Add filter" }));
	await user.click(await screen.findByRole("menuitem", { name: "bus" }));

	// Assert
	expect(await screen.findByRole("checkbox", { name: "Z1b" })).toBeVisible();
	expect(screen.queryByRole("checkbox", { name: "Z1" })).toBeNull();
});

test("a true/false filter given as JSON booleans keeps them", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				...FIELDS,
				field("committable", { value_type: "bool", rank: 9 }),
			],
		},
		rows: {
			generators: GENERATORS.map((row, index) => ({
				...row,
				committable: index < 3,
			})),
		},
		series: { generators: { p_max_pu: HELD } },
		timesteps: LABELS,
	});
	countReads();

	// Act
	await open(
		`${PAGE}?attribute=p_max_pu&filter=${encodeURIComponent('{"committable":[true]}')}`,
	);

	// Assert
	await waitFor(() =>
		expect(headers()).toEqual(["timestep", "G01", "G02", "G03"]),
	);
});

test("a label whose time is no real time is shown as it is", async () => {
	// Arrange
	const labels = ["2030-01-05 25:00", "2030-01-05 26:00"];
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { G02: 2 } } },
		timesteps: labels,
	});
	countReads(getGetNetworkSeriesMockHandler, labels);

	// Act
	await open(`${PAGE}?attribute=p_max_pu&name=G02`);

	// Assert
	expect(
		await screen.findByText(
			"2 timesteps · 2030-01-05 25:00 to 2030-01-05 26:00",
		),
	).toBeVisible();
});

test("the time window holds as Next page steps to the next components", async () => {
	// Arrange
	const user = userEvent.setup();
	arrangeTwoDays();
	stubPlotRect(600, 280);
	await open(`${PAGE}?attribute=p_max_pu`);
	await user.click(screen.getByRole("button", { name: /^Time window/ }));
	setWindow("2019-01-08T00:00", "2019-01-08T23:00");
	await user.keyboard("{Escape}");
	await waitFor(() =>
		expect(cell("24", "timestep")).toHaveTextContent("2019-01-08 00:00"),
	);

	// Act
	await user.click(screen.getByRole("button", { name: "Next page" }));

	// Assert
	await waitFor(() => expect(headers()).toEqual(["timestep", "G09", "G10"]));
	expect(
		screen.getByText("24 of 48 timesteps · 8 Jan 00:00 to 8 Jan 23:00"),
	).toBeVisible();
});

test("a cascade from another type that takes matched components keeps Download off until saved", async () => {
	// Arrange
	countReads();
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "delete",
				type: "buses",
				name: "Z1",
				cascade: true,
				referrers: ["G01", "G02", "G03", "G04", "G05"].map((name) => ({
					type: "generators",
					name,
				})),
			},
		],
		series: {},
	});

	// Act
	await open(`${PAGE}?attribute=p_max_pu`);

	// Assert
	expect(screen.getByRole("button", { name: "Download CSV" })).toHaveAttribute(
		"aria-disabled",
		"true",
	);
});

test("an output is read again after another solve of the same version", async () => {
	// Arrange
	const reads = arrangeSolved();
	const { queryClient } = await open(`${PAGE}?attribute=p`);
	await waitFor(() => expect(reads).toHaveLength(1));
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: HELD } },
		outputs: { generators: SOLVED },
		resultsRunId: "run-2",
		timesteps: LABELS,
	});
	const again = countReads(getGetNetworkOutputSeriesMockHandler);

	// Act
	await act(async () => queryClient.invalidateQueries());

	// Assert
	await waitFor(() => expect(again).toHaveLength(1));
});
