import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { filterOf } from "@/features/components/column-filters";
import { readOnlyNames } from "@/features/components/utils";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { arrange, field, NETWORK } from "@/test/components";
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

const CARRIER = {
	...field("carrier", { value_type: "string", rank: 2 }),
	references: {
		kind: "component",
		component_type: "Carrier",
		component_types: ["Carrier"],
		type_from_field: null,
		strength: null,
		also_catalogue: false,
	},
} as FieldDescription;

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	CARRIER,
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 3 }),
	field("committable", { value_type: "bool", default: false, rank: 4 }),
	field("note", { value_type: "string", series: "optional", rank: 5 }),
	field("hidden_text", { value_type: "string" }),
	field("status_out", {
		value_type: "string",
		default: "1",
		pairedInput: null,
	}),
];

const generator = (name: string, body: Record<string, unknown> = {}) =>
	({
		component_type: "Generator",
		name,
		bus: name.split(" ")[0],
		...body,
	}) as ComponentBody;

const GENERATORS = [
	generator("Z1 coal", { carrier: "coal", p_nom: 10, committable: true }),
	generator("Z1 wind", { carrier: "wind", p_nom: 20, committable: false }),
	generator("Z2 wind", { carrier: "wind", p_nom: 30 }),
	generator("Z2 solar", { carrier: "solar", p_nom: 40 }),
	generator("Z3 none", { p_nom: 50 }),
];
const ALL = GENERATORS.map(({ name }) => name);

const PAGE = `${NETWORK}/components/generators`;
const DRAFT = draftKey("gb", "zonal");

const arrangeGenerators = (given: Parameters<typeof arrange>[0] = {}) =>
	arrange({
		fields: { generators: FIELDS },
		rows: {
			generators: GENERATORS,
			carriers: [
				{ component_type: "Carrier", name: "wind", color: "#123456" },
			] as ComponentBody[],
		},
		...given,
	});

beforeEach(() => {
	localStorage.clear();
	arrangeGenerators();
});

const withFilter = (filter: unknown, rest = "") =>
	`${PAGE}?filter=${encodeURIComponent(JSON.stringify(filter))}${rest}`;

async function open(path = PAGE) {
	const rendered = await renderWithRouter({ initialLocation: path });
	await screen.findByRole("columnheader", { name: /^carrier/ });
	return rendered;
}

// In the order the grid shows them, which a filter changes without moving the rows' DOM.
function shownNames() {
	const at = (cell: HTMLElement) =>
		Number(cell.closest("[role=row]")?.getAttribute("aria-rowindex"));
	return screen
		.queryAllByRole("gridcell")
		.filter((cell) => cell.getAttribute("col-id") === "name")
		.sort((a, b) => at(a) - at(b))
		.map((cell) => cell.textContent);
}

const shows = (...names: string[]) =>
	waitFor(() => expect(shownNames()).toEqual(names));

const filterButton = (column: string) =>
	screen.getByRole("button", { name: new RegExp(`^Filter ${column}\\b`) });

async function openFilter(column: string) {
	await userEvent.click(filterButton(column));
	return within(
		await screen.findByRole("dialog", { name: `Filter ${column}` }),
	);
}

type Popover = Awaited<ReturnType<typeof openFilter>>;

const entries = (popover: Popover) =>
	popover
		.getAllByRole("checkbox")
		.map((box) => box.closest("label")?.textContent);

const toggle = (popover: Popover, name: string | RegExp) =>
	userEvent.click(popover.getByRole("checkbox", { name }));

const removeFilter = async (column: string) =>
	userEvent.click(
		await screen.findByRole("button", { name: `Remove the ${column} filter` }),
	);

// The count the title shows, which screen readers hear in words of their own.
const titleCount = () =>
	screen
		.getByRole("heading", { level: 1, name: /^Generators/ })
		.querySelector("span.tabular-nums")?.textContent;

const filterIn = (router: {
	history: { location: { search: string } };
}): unknown =>
	JSON.parse(
		new URLSearchParams(router.history.location.search).get("filter") ?? "null",
	);

describe("the checklist", () => {
	test("unticking values hides their rows without sorting, and ticking one brings its rows back", async () => {
		// Arrange
		await open();
		const popover = await openFilter("carrier");

		// Act
		await toggle(popover, /^wind/);
		await toggle(popover, /^Empty/);

		// Assert
		await shows("Z1 coal", "Z2 solar");
		expect(popover.getByText("2 of 5 rows")).toBeVisible();
		expect(
			screen.getByRole("columnheader", { name: /^carrier/, hidden: true }),
		).toHaveAttribute("aria-sort", "none");

		// Act
		await toggle(popover, /^wind/);

		// Assert
		await shows("Z1 coal", "Z1 wind", "Z2 wind", "Z2 solar");
	});

	test("lists each value with its count, then Empty", async () => {
		// Arrange
		await open();

		// Act
		const popover = await openFilter("carrier");

		// Assert
		expect(entries(popover)).toEqual([
			"Select all5",
			"coal1",
			"solar1",
			"wind2",
			"Empty1",
		]);
	});

	test("a true/false column lists True, False and Default apart", async () => {
		// Arrange
		await open();
		const popover = await openFilter("committable");
		expect(entries(popover)).toEqual([
			"Select all5",
			"True1",
			"False1",
			"Default3",
		]);

		// Act
		await toggle(popover, /^Default/);

		// Assert
		await shows("Z1 coal", "Z1 wind");
	});

	test("a series and a curve are entries of their own, apart from text that reads the same", async () => {
		// Arrange
		arrangeGenerators({
			rows: {
				generators: [
					generator("Z1 coal", { note: "Series" }),
					generator("Z2 coal", { note: { 0: 1, 1: 2 } }),
					generator("Z3 coal"),
				],
			},
			series: { generators: { note: { "Z3 coal": 24 } } },
		});
		await open();
		const popover = await openFilter("note");
		expect(entries(popover)).toEqual([
			"Select all3",
			"Series1",
			"Curve1",
			"Series1",
		]);
		expect(
			popover.getByRole("checkbox", { name: /^Series ?1$/ }),
		).toBeChecked();

		// Act
		await toggle(popover, "Series: 1 cell");

		// Assert
		await shows("Z1 coal", "Z2 coal");
	});

	test("Select all unticks and ticks every value", async () => {
		// Arrange
		await open();
		const popover = await openFilter("carrier");

		// Act
		await toggle(popover, /^Select all/);

		// Assert
		await shows();

		// Act
		await toggle(popover, /^Select all/);

		// Assert
		await shows(...ALL);
	});

	test("a search lists the values that hold it, and one box unticks them all", async () => {
		// Arrange
		await open();
		const popover = await openFilter("name");

		// Act
		await userEvent.type(
			popover.getByRole("searchbox", { name: "Search name values" }),
			"WIND",
		);
		await toggle(popover, /^Every match for "WIND"/);

		// Assert
		expect(entries(popover)).toEqual([
			'Every match for "WIND"2',
			"Z1 wind1",
			"Z2 wind1",
		]);
		await shows("Z1 coal", "Z2 solar", "Z3 none");
	});

	test("Enter in the search keeps only the values it matches, in one step, and writes the shorter list", async () => {
		// Arrange
		const { router } = await open(withFilter({ name: { not: ["Z3 none"] } }));
		const popover = await openFilter("name");
		const search = popover.getByRole("searchbox", {
			name: "Search name values",
		});

		// Act
		await userEvent.type(search, "wind{Enter}");

		// Assert
		await shows("Z1 wind", "Z2 wind");
		await waitFor(() =>
			expect(filterIn(router)).toEqual({
				name: { keep: ["Z1 wind", "Z2 wind"] },
			}),
		);

		// Act
		act(() => router.history.back());

		// Assert
		await shows("Z1 coal", "Z1 wind", "Z2 wind", "Z2 solar");
		expect(filterIn(router)).toEqual({ name: { not: ["Z3 none"] } });
	});

	test.each([
		["a composition", { isComposing: true }],
		["a composition Safari reports", { keyCode: 229 }],
	])("Enter that ends %s changes nothing", async (_, composing) => {
		// Arrange
		const { router } = await open(withFilter({ name: { not: ["Z3 none"] } }));
		const popover = await openFilter("name");
		const search = popover.getByRole("searchbox", {
			name: "Search name values",
		});
		await userEvent.type(search, "wind");

		// Act
		fireEvent.keyDown(search, { key: "Enter", ...composing });

		// Assert
		await shows("Z1 coal", "Z1 wind", "Z2 wind", "Z2 solar");
		expect(filterIn(router)).toEqual({ name: { not: ["Z3 none"] } });
	});

	test("Enter in an empty search, or one nothing matches, changes nothing", async () => {
		// Arrange
		const { router } = await open(withFilter({ name: { not: ["Z3 none"] } }));
		const popover = await openFilter("name");
		const search = popover.getByRole("searchbox", {
			name: "Search name values",
		});

		// Act
		await userEvent.type(search, "{Enter}");

		// Assert
		expect(filterIn(router)).toEqual({ name: { not: ["Z3 none"] } });

		// Act
		await userEvent.type(search, "zzz{Enter}");

		// Assert
		expect(filterIn(router)).toEqual({ name: { not: ["Z3 none"] } });
		await shows("Z1 coal", "Z1 wind", "Z2 wind", "Z2 solar");
	});

	test("Only on a value keeps just that value, leaves its box ticked, and takes one step of Back", async () => {
		// Arrange
		const { router } = await open(withFilter({ carrier: { not: ["solar"] } }));
		const popover = await openFilter("carrier");

		// Act
		await userEvent.click(popover.getByRole("button", { name: "Only wind" }));

		// Assert
		await shows("Z1 wind", "Z2 wind");
		expect(popover.getByRole("checkbox", { name: /^wind/ })).toBeChecked();
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ carrier: { keep: ["wind"] } }),
		);

		// Act
		act(() => router.history.back());

		// Assert
		await shows("Z1 coal", "Z1 wind", "Z2 wind", "Z3 none");
		expect(filterIn(router)).toEqual({ carrier: { not: ["solar"] } });
	});

	test("Only on a kind keeps the kind's rows, not those of a value that reads the same", async () => {
		// Arrange
		arrangeGenerators({
			rows: {
				generators: [
					generator("Z1 coal", { note: "Series" }),
					generator("Z2 coal", { note: { 0: 1, 1: 2 } }),
					generator("Z3 coal"),
				],
			},
			series: { generators: { note: { "Z3 coal": 24 } } },
		});
		await open();
		const popover = await openFilter("note");

		// Act
		await userEvent.click(
			popover.getByRole("button", { name: "Only Series: 1 cell" }),
		);

		// Assert
		await shows("Z3 coal");
	});

	test("a search puts what its box does in place of Only selected and Clear filter", async () => {
		// Arrange
		await open();
		const popover = await openFilter("carrier");
		const hint =
			"Searching ticks or unticks every value that matches, in one step.";
		expect(popover.queryByText(hint)).toBeNull();

		// Act
		await userEvent.type(popover.getByRole("searchbox"), "wind");

		// Assert
		expect(popover.getByText(hint)).toBeVisible();
		expect(popover.queryByRole("button", { name: "Clear filter" })).toBeNull();
	});

	test("a value an edit adds after a filter was set shows", async () => {
		// Arrange
		await open(withFilter({ bus: { not: ["Z1"] } }));
		await shows("Z2 wind", "Z2 solar", "Z3 none");
		const user = userEvent.setup();
		await user.click(screen.getByTestId(gridTestId.cell("Z3 none", "bus")));

		// Act
		await user.paste("Z9");

		// Assert
		const popover = await openFilter("bus");
		expect(popover.getByRole("checkbox", { name: /^Z9/ })).toBeChecked();
		expect(popover.getByText("3 of 5 rows")).toBeVisible();
		expect(shownNames()).toContain("Z3 none");
	});

	test("a value no row holds stays listed once ticked, until the checklist closes", async () => {
		// Arrange
		await open(withFilter({ carrier: { not: ["gone", "wind"] } }));
		const popover = await openFilter("carrier");

		// Act
		await toggle(popover, /^gone/);

		// Assert
		const box = popover.getByRole("checkbox", { name: /^gone/ });
		expect(box).toBeChecked();
		expect(box).toHaveFocus();
		expect(entries(popover)).toEqual([
			"Select all5",
			"coal1",
			"gone0",
			"solar1",
			"wind2",
			"Empty1",
		]);

		// Act
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(box).not.toBeInTheDocument());

		// Assert
		expect(entries(await openFilter("carrier"))).not.toContain("gone0");
	});

	test("the icon is reached with Tab and opened with Enter, without sorting", async () => {
		// Arrange
		await open();
		const header = screen.getByRole("columnheader", { name: /^carrier/ });
		act(() => header.focus());

		// Act
		await userEvent.keyboard("{Tab}{Enter}");

		// Assert
		expect(
			await screen.findByRole("dialog", { name: "Filter carrier" }),
		).toBeVisible();
		expect(header).toHaveAttribute("aria-sort", "none");
	});

	test("opens inside Full view, where Escape closes only the checklist", async () => {
		// Arrange
		await open();
		await userEvent.click(screen.getByRole("button", { name: "Full view" }));
		const full = screen.getByRole("dialog", { name: "Generators, full view" });
		await userEvent.click(
			await within(full).findByRole("button", { name: "Filter carrier" }),
		);
		const popover = await screen.findByRole("dialog", {
			name: "Filter carrier",
		});
		expect(full).toContainElement(popover);

		// Act
		await userEvent.keyboard("{Escape}");

		// Assert
		await waitFor(() => expect(popover).not.toBeInTheDocument());
		expect(full).toBeInTheDocument();
	});

	test("no column has a filter of the grid's own", async () => {
		// Act
		await open();

		// Assert
		expect(
			screen.queryByTestId(gridTestId.headerFilterButton("carrier")),
		).toBeNull();
		expect(
			screen.queryByTestId(gridTestId.headerFilterButton("name")),
		).toBeNull();
		expect(
			screen.queryByTestId(gridTestId.headerFilterButton("p_nom")),
		).toBeNull();
	});

	test("lists at most 200 values, and a search finds and unticks the rest", async () => {
		// Arrange
		arrangeGenerators({
			rows: {
				generators: Array.from({ length: 230 }, (_, index) =>
					generator(`G${index}`, { hidden_text: `text ${index}` }),
				),
			},
		});
		await open();

		// Act
		const popover = await openFilter("hidden_text");

		// Assert
		expect(popover.getAllByRole("checkbox")).toHaveLength(201);
		expect(popover.getByText("Search to see more values")).toBeVisible();

		// Act
		await userEvent.type(popover.getByRole("searchbox"), "text 229");

		// Assert
		expect(entries(popover)).toEqual([
			'Every match for "text 229"1',
			"text 2291",
		]);
	}, 20_000);

	test("Only selected lists the ticked values, and keeps one unticked while it is on", async () => {
		// Arrange
		await open(withFilter({ carrier: { not: ["wind"] } }));
		const popover = await openFilter("carrier");

		// Act
		await userEvent.click(
			popover.getByRole("button", { name: "Only selected" }),
		);
		await toggle(popover, /^coal/);

		// Assert
		await shows("Z2 solar", "Z3 none");
		expect(entries(popover)).toEqual([
			"Select all3",
			"coal1",
			"solar1",
			"Empty1",
		]);
	});

	test("Clear filter ticks every value again", async () => {
		// Arrange
		const { router } = await open(withFilter({ carrier: { not: ["wind"] } }));
		const popover = await openFilter("carrier");

		// Act
		await userEvent.click(
			popover.getByRole("button", { name: "Clear filter" }),
		);

		// Assert
		await shows(...ALL);
		expect(router.history.location.search).toBe("");
	});

	test("Clear filter lists every value again after Only selected, and keeps focus", async () => {
		// Arrange
		await open(withFilter({ carrier: { not: ["wind"] } }));
		const popover = await openFilter("carrier");
		const only = popover.getByRole("button", { name: "Only selected" });
		await userEvent.click(only);
		expect(popover.queryByRole("checkbox", { name: /^wind/ })).toBeNull();
		const clear = popover.getByRole("button", { name: "Clear filter" });
		act(() => clear.focus());

		// Act
		await userEvent.keyboard("{Enter}");

		// Assert
		await shows(...ALL);
		expect(popover.getByRole("checkbox", { name: /^wind/ })).toBeChecked();
		expect(only).toHaveAttribute("aria-pressed", "false");
		expect(clear).toHaveAttribute("aria-disabled", "true");
		expect(clear).toHaveFocus();
	});

	test("a carrier shows its colour beside its name", async () => {
		// Arrange
		await open();

		// Act
		const popover = await openFilter("carrier");

		// Assert
		await waitFor(() =>
			expect(
				popover
					.getByText("wind")
					.closest("label")
					?.querySelector("[data-slot=swatch]"),
			).toHaveStyle({ backgroundColor: "#123456" }),
		);
	});

	test("a right-click in the checklist's search opens no menu of the grid's", async () => {
		// Arrange
		await open();
		const popover = await openFilter("carrier");

		// Act
		const native = fireEvent.contextMenu(popover.getByRole("searchbox"));

		// Assert
		expect(native).toBe(true);
		expect(screen.queryByRole("menu")).toBeNull();
	});

	test("Delete in the checklist leaves the ticked rows alone", async () => {
		// Arrange
		await open();
		await userEvent.click(
			screen.getAllByRole("checkbox", {
				name: /row/i,
			})[1] as HTMLElement,
		);
		await screen.findByRole("button", { name: "Clear selection" });
		const popover = await openFilter("carrier");
		act(() => popover.getByRole("checkbox", { name: /^wind/ }).focus());

		// Act
		await userEvent.keyboard("{Delete}");

		// Assert
		expect(
			screen.getByRole("button", { name: "Clear selection", hidden: true }),
		).toBeInTheDocument();
		expect(document.querySelector(".line-through")).toBeNull();
	});
});

describe("the counts", () => {
	test("follow the quick search, Only and the other columns' filters, not the column's own", async () => {
		// Arrange
		arrangeGenerators({
			rows: {
				generators: [...GENERATORS, generator("Z1 gas", { carrier: "gas" })],
			},
		});
		await open(
			withFilter(
				{ carrier: { not: ["wind"] }, committable: { not: ["true"] } },
				"&only=Z1%20coal&only=Z1%20wind&only=Z2%20wind&only=Z2%20solar",
			),
		);
		await shows("Z2 solar");
		await userEvent.type(
			screen.getByRole("searchbox", { name: "Filter rows" }),
			"Z1",
		);

		// Act
		const popover = await openFilter("carrier");

		// Assert
		await waitFor(() =>
			expect(entries(popover)).toEqual([
				"Select all1",
				"coal0",
				"gas0",
				"solar0",
				"wind1",
				"Empty0",
			]),
		);
		expect(popover.getByText("0 of 6 rows")).toBeVisible();
	});

	test("the quick search still counts after a column is hidden, and after a sort that follows", async () => {
		// Arrange
		await open();
		await userEvent.type(
			screen.getByRole("searchbox", { name: "Filter rows" }),
			"wind",
		);
		await shows("Z1 wind", "Z2 wind");
		await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));
		await userEvent.click(
			await screen.findByRole("checkbox", { name: "Show Note" }),
		);
		await waitFor(() =>
			expect(
				screen.queryByRole("columnheader", { name: /^note/, hidden: true }),
			).toBeNull(),
		);
		await userEvent.keyboard("{Escape}");

		// Act
		const popover = await openFilter("bus");

		// Assert
		const counted = ["Select all2", "Z11", "Z21", "Z30"];
		expect(entries(popover)).toEqual(counted);

		// Act
		await userEvent.keyboard("{Escape}");
		const header = await screen.findByRole("columnheader", { name: /^name/ });
		await userEvent.click(within(header).getByText("name"));
		await userEvent.click(within(header).getByText("name"));
		await shows("Z2 wind", "Z1 wind");

		// Assert
		expect(entries(await openFilter("bus"))).toEqual(counted);
	});

	test("follow Changed, and leave out a struck row the filter still hides", async () => {
		// Arrange
		storeInIndexedDb("conductor", DRAFT_STORE, DRAFT, {
			baseVersion: "v7",
			entries: [
				{
					op: "delete",
					type: "generators",
					name: "Z1 wind",
					cascade: false,
					referrers: [],
				},
				{
					op: "update",
					type: "generators",
					name: "Z2 wind",
					patch: { p_nom: 31 },
					before: { p_nom: 30 },
				},
			],
			series: {},
		});
		await open(`${PAGE}?changed=true`);
		await shows("Z1 wind", "Z2 wind");

		// Act
		const popover = await openFilter("bus");

		// Assert
		expect(entries(popover)).toEqual(["Select all1", "Z10", "Z21", "Z30"]);
		expect(popover.getByText("1 of 4 rows")).toBeVisible();

		// Act
		await toggle(popover, /^Z1/);

		// Assert
		await shows("Z2 wind");
	});
});

describe("the rows", () => {
	test("a value and Empty that a filter names hide their rows without sorting", async () => {
		// Act
		await open(withFilter({ carrier: { not: ["wind"], notKind: ["empty"] } }));

		// Assert
		await shows("Z1 coal", "Z2 solar");
		expect(
			screen.getByRole("columnheader", { name: /^carrier/ }),
		).toHaveAttribute("aria-sort", "none");
	});

	test.each([
		[{ keep: ["wind"] }, ["Z1 wind", "Z2 wind"]],
		[{ keep: ["coal"], keepKind: ["empty"] }, ["Z1 coal", "Z3 none"]],
		[{ keepKind: ["empty"] }, ["Z3 none"]],
		[{ keep: [] }, []],
	])(
		"a filter that lists what it keeps hides the rest: %o",
		async (filter, names) => {
			// Act
			await open(withFilter({ carrier: filter }));
			await waitFor(() => expect(titleCount()).toBe(`${names.length} of 5`));

			// Assert
			await shows(...names);
			expect(
				screen.getByRole("button", { name: "Remove the carrier filter" }),
			).toBeVisible();
		},
	);

	test("a value an edit adds later is hidden by a filter that lists what it keeps", async () => {
		// Arrange
		const user = userEvent.setup();
		const filter = { carrier: { keep: ["wind", "coal"] } };
		const { router } = await open(withFilter(filter));
		await shows("Z1 coal", "Z1 wind", "Z2 wind");
		await user.click(screen.getByTestId(gridTestId.cell("Z1 wind", "carrier")));

		// Act
		await user.paste("gas");

		// Assert
		await shows("Z1 coal", "Z2 wind");
		expect(filterIn(router)).toEqual(filter);
	});

	test.each([
		[{ notKind: ["default"] }, ["Z1 coal", "Z1 wind"]],
		[{ not: ["false"] }, ["Z1 coal", "Z2 wind", "Z2 solar", "Z3 none"]],
	])(
		"a true/false column tells a default apart from a value set: %o",
		async (filter, names) => {
			// Act
			await open(withFilter({ committable: filter }));

			// Assert
			await shows(...names);
		},
	);

	test.each([
		[{ not: ["Series"] }, ["Z2 coal", "Z3 coal"]],
		[{ notKind: ["series"] }, ["Z1 coal", "Z2 coal"]],
		[{ notKind: ["curve"] }, ["Z1 coal", "Z3 coal"]],
	])(
		"a series and a curve are told apart from text that reads the same: %o",
		async (filter, names) => {
			// Arrange
			arrangeGenerators({
				rows: {
					generators: [
						generator("Z1 coal", { note: "Series" }),
						generator("Z2 coal", { note: { 0: 1, 1: 2 } }),
						generator("Z3 coal"),
					],
				},
				series: { generators: { note: { "Z3 coal": 24 } } },
			});

			// Act
			await open(withFilter({ note: filter }));

			// Assert
			await shows(...names);
		},
	);

	test("a column's filter adds to Changed and Only, and hides a struck row too", async () => {
		// Arrange
		storeInIndexedDb("conductor", DRAFT_STORE, DRAFT, {
			baseVersion: "v7",
			entries: [
				{
					op: "delete",
					type: "generators",
					name: "Z1 wind",
					cascade: false,
					referrers: [],
				},
				...["Z1 coal", "Z2 wind", "Z2 solar"].map((name) => ({
					op: "update",
					type: "generators",
					name,
					patch: { p_nom: 31 },
					before: { p_nom: 30 },
				})),
			],
			series: {},
		});

		// Act
		await open(
			withFilter(
				{ bus: { not: ["Z1"] } },
				"&changed=true&only=Z1%20coal&only=Z1%20wind&only=Z2%20wind&only=Z3%20none",
			),
		);

		// Assert
		await shows("Z2 wind");
	});

	test("a row renamed in the draft is judged apart from a create that takes its old name", async () => {
		// Arrange
		storeInIndexedDb("conductor", DRAFT_STORE, DRAFT, {
			baseVersion: "v7",
			entries: [
				{
					op: "update",
					type: "generators",
					name: "Z1 coal",
					patch: { name: "Z1 lignite" },
					before: { name: "Z1 coal" },
				},
				{
					op: "create",
					type: "generators",
					name: "Z1 coal",
					id: "c1",
					body: { bus: "Z1", p_nom: 5 },
				},
			],
			series: {},
		});

		// Act
		await open(withFilter({ carrier: { notKind: ["empty"] } }));

		// Assert
		await shows(
			"Edited in your draftZ1 lignite",
			"Z1 wind",
			"Z2 wind",
			"Z2 solar",
		);
	});
});

describe("the URL", () => {
	test("holds the ticked values instead, when they are fewer", async () => {
		// Arrange
		const { router } = await open();
		const popover = await openFilter("carrier");

		// Act
		await toggle(popover, /^coal/);
		await toggle(popover, /^solar/);
		await toggle(popover, /^Empty/);

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ carrier: { keep: ["wind"] } }),
		);
		await shows("Z1 wind", "Z2 wind");
	});

	test("a tick on a list of what is kept writes what is hidden once that is no longer", async () => {
		// Arrange
		const { router } = await open(withFilter({ carrier: { keep: ["wind"] } }));
		const popover = await openFilter("carrier");
		expect(
			popover
				.getAllByRole("checkbox")
				.map((box) => [box.closest("label")?.textContent, box.ariaChecked]),
		).toEqual([
			["Select all5", "mixed"],
			["coal1", "false"],
			["solar1", "false"],
			["wind2", "true"],
			["Empty1", "false"],
		]);

		// Act
		await toggle(popover, /^coal/);

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({
				carrier: { not: ["solar"], notKind: ["empty"] },
			}),
		);
		await shows("Z1 coal", "Z1 wind", "Z2 wind");
	});

	test("an untick on a list of what is kept keeps the rest hidden", async () => {
		// Arrange
		const { router } = await open(withFilter({ bus: { keep: ["Z1", "Z2"] } }));
		await shows("Z1 coal", "Z1 wind", "Z2 wind", "Z2 solar");
		const popover = await openFilter("bus");

		// Act
		await toggle(popover, /^Z1/);

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ bus: { keep: ["Z2"] } }),
		);
		await shows("Z2 wind", "Z2 solar");
	});

	test("a value no row holds, ticked, stays ticked through an untick of another value", async () => {
		// Arrange
		const { router } = await open(withFilter({ bus: { not: ["Z1", "gone"] } }));
		const popover = await openFilter("bus");
		await toggle(popover, /^gone/);
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ bus: { not: ["Z1"] } }),
		);

		// Act
		await toggle(popover, /^Z2/);

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ bus: { not: ["Z1", "Z2"] } }),
		);
		await shows("Z3 none");
		expect(popover.getByRole("checkbox", { name: /^gone/ })).toBeChecked();
	});

	test("a value no row holds, unticked, stays unticked through ticks on other values", async () => {
		// Arrange
		const { router } = await open(withFilter({ carrier: { not: ["gone"] } }));
		const popover = await openFilter("carrier");
		await toggle(popover, /^coal/);
		await toggle(popover, /^solar/);
		await waitFor(() =>
			expect(filterIn(router)).toEqual({
				carrier: { keep: ["wind"], keepKind: ["empty"] },
			}),
		);

		// Act
		await toggle(popover, /^coal/);

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({
				carrier: { not: ["gone", "solar"] },
			}),
		);
		expect(popover.getByRole("checkbox", { name: /^gone/ })).not.toBeChecked();
	});

	test("Every match on a list of what is kept ticks the matches and keeps the rest", async () => {
		// Arrange
		const { router } = await open(withFilter({ carrier: { keep: ["wind"] } }));
		const popover = await openFilter("carrier");
		await userEvent.type(
			popover.getByRole("searchbox", { name: "Search carrier values" }),
			"o",
		);

		// Act
		await toggle(popover, /^Every match for "o"/);

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ carrier: { notKind: ["empty"] } }),
		);
		await shows("Z1 coal", "Z1 wind", "Z2 wind", "Z2 solar");
	});

	test("weighs every row of the column, also those another column's filter hides", async () => {
		// Arrange
		const { router } = await open(withFilter({ bus: { not: ["Z1", "Z2"] } }));
		await shows("Z3 none");
		const popover = await openFilter("carrier");

		// Act
		await toggle(popover, /^Empty/);

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({
				bus: { not: ["Z1", "Z2"] },
				carrier: { notKind: ["empty"] },
			}),
		);
	});

	test("unticking every value holds an empty list of what is kept, which hides every row", async () => {
		// Arrange
		const { router } = await open();
		const popover = await openFilter("carrier");

		// Act
		await toggle(popover, /^Select all/);

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ carrier: { keep: [] } }),
		);
		await shows();
		for (const box of popover.getAllByRole("checkbox"))
			expect(box).not.toBeChecked();
		await userEvent.keyboard("{Escape}");
		const icon = await screen.findByRole("button", {
			name: "Filter carrier, filtered",
		});
		expect(icon.querySelector("[data-slot=dot]")).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Remove the carrier filter" })
				.parentElement,
		).toHaveTextContent("carrierevery value hidden");

		// Act
		await toggle(await openFilter("carrier"), /^Select all/);

		// Assert
		await waitFor(() => expect(filterIn(router)).toBeNull());
		await shows(...ALL);
	});

	test("a value no row holds stays ticked when the list of what is kept empties and fills again", async () => {
		// Arrange
		const { router } = await open(withFilter({ carrier: { keep: ["gone"] } }));
		await shows();
		const popover = await openFilter("carrier");
		await toggle(popover, /^gone/);
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ carrier: { keep: [] } }),
		);

		// Act
		await toggle(popover, /^gone/);

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ carrier: { keep: ["gone"] } }),
		);
		expect(popover.getByRole("checkbox", { name: /^gone/ })).toBeChecked();
	});

	test("a value an edit adds after the checklist wrote what is kept starts hidden", async () => {
		// Arrange
		const { router } = await open();
		const popover = await openFilter("bus");
		await toggle(popover, /^Z1/);
		await toggle(popover, /^Z2/);
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ bus: { keep: ["Z3"] } }),
		);
		await userEvent.keyboard("{Escape}");
		await shows("Z3 none");
		const user = userEvent.setup();
		await user.click(screen.getByTestId(gridTestId.cell("Z3 none", "bus")));

		// Act
		await user.paste("Z9");

		// Assert
		await shows();
		expect(
			(await openFilter("bus")).getByRole("checkbox", { name: /^Z9/ }),
		).not.toBeChecked();
	});

	test("holds the unticked values and kinds, keeping the other parameters, and Back undoes a tick", async () => {
		// Arrange
		const { router } = await open(`${PAGE}?x=1`);
		const popover = await openFilter("carrier");

		// Act
		await toggle(popover, /^wind/);
		await toggle(popover, /^Empty/);

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({
				carrier: { not: ["wind"], notKind: ["empty"] },
			}),
		);
		expect(router.state.location.search).toMatchObject({ x: 1 });

		// Act
		act(() => router.history.back());

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ carrier: { not: ["wind"] } }),
		);
		await shows("Z1 coal", "Z2 solar", "Z3 none");
	});

	test("loses the filter a chip removes, keeps the other parameters, and Back brings it back", async () => {
		// Arrange
		const { router } = await open(
			withFilter({ carrier: { not: ["wind"] }, bus: { not: ["Z1"] } }, "&x=1"),
		);

		// Act
		await removeFilter("bus");

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ carrier: { not: ["wind"] } }),
		);
		expect(router.state.location.search).toMatchObject({ x: 1 });

		// Act
		act(() => router.history.back());

		// Assert
		await shows("Z2 solar", "Z3 none");
	});

	test("a filter changed beside ?only=1e3 keeps that name as written", async () => {
		// Arrange
		arrangeGenerators({
			rows: {
				generators: [generator("1e3", { carrier: "wind" }), ...GENERATORS],
			},
		});
		const { router } = await open(
			withFilter({ carrier: { not: ["coal"] } }, "&only=1e3"),
		);
		await shows("1e3");

		// Act
		await removeFilter("carrier");

		// Assert
		await waitFor(() => expect(filterIn(router)).toBeNull());
		expect(readOnlyNames(router.history.location.search)).toEqual(["1e3"]);
	});

	test("a filter in the URL applies when the page opens, and shows a value it does not name", async () => {
		// Act
		await open(withFilter({ carrier: { not: ["coal", "gone"] } }));

		// Assert
		await shows("Z1 wind", "Z2 wind", "Z2 solar", "Z3 none");
	});

	test("keeps the filter while the rows are still being read", async () => {
		// Arrange
		let answer = () => {};
		const held = new Promise<void>((resolve) => {
			answer = resolve;
		});
		server.use(
			getListComponentsMockHandler(async () => {
				await held;
				return {
					version_id: "v7",
					items: GENERATORS,
					total: GENERATORS.length,
					limit: null,
					offset: 0,
				};
			}),
		);
		const { router } = await renderWithRouter({
			initialLocation: withFilter({ carrier: { not: ["coal"] } }),
		});
		await screen.findByRole("heading", { level: 1, name: "Generators" });
		expect(screen.queryByRole("columnheader", { name: /^carrier/ })).toBeNull();

		// Act
		answer();

		// Assert
		await shows("Z1 wind", "Z2 wind", "Z2 solar", "Z3 none");
		expect(filterIn(router)).toEqual({ carrier: { not: ["coal"] } });
	});

	test("switching type drops the filter", async () => {
		// Arrange
		const { router } = await open(withFilter({ carrier: { not: ["coal"] } }));

		// Act
		await userEvent.click(
			within(
				screen.getByRole("navigation", { name: "Component types" }),
			).getByRole("link", { name: /^Buses/ }),
		);

		// Assert
		await screen.findByRole("heading", { level: 1, name: "Buses" });
		expect(router.history.location.search).toBe("");
	});

	test("an unknown column is dropped once the type has loaded, and a hidden column's filter is kept", async () => {
		// Act
		const { router } = await open(
			withFilter(
				{ nothing: { not: ["a"] }, hidden_text: { notKind: ["empty"] } },
				"&x=1",
			),
		);

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({
				hidden_text: { notKind: ["empty"] },
			}),
		);
		expect(router.state.location.search).toMatchObject({ x: 1 });
		await shows();
		expect(screen.getByText("hidden_text")).toBeVisible();
	});

	test.each([
		["not an object", "wind"],
		["values that are not text", { carrier: { not: [1] } }],
		["an unknown kind", { carrier: { notKind: ["other"] } }],
		["a list for a column", { carrier: ["wind"] }],
		["nothing hidden", { carrier: { not: [] } }],
		[
			"both what it hides and what it keeps",
			{ carrier: { not: ["coal"], keep: ["wind"] } },
		],
		["kept values that are not text", { carrier: { keep: [1] } }],
		["an unknown kind kept", { carrier: { keepKind: ["other"] } }],
	])("%s shows every row", async (_, filter) => {
		// Act
		await open(withFilter(filter));

		// Assert
		await shows(...ALL);
		expect(screen.queryByRole("button", { name: /^Remove the/ })).toBeNull();
	});

	describe("for an output column", () => {
		const SOLVED = {
			generators: {
				status: "succeeded" as const,
				values: { "Z1 coal": { status_out: 1 }, "Z1 wind": { status_out: 0 } },
				series: {},
			},
		};

		test("is kept on a solved version, where a row with no result is Empty", async () => {
			// Arrange
			arrangeGenerators({ outputs: SOLVED, status: "succeeded" });

			// Act
			const { router } = await open(
				withFilter({ status_out: { not: ["0"], notKind: ["empty"] } }),
			);

			// Assert
			await shows("Z1 coal");
			expect(filterIn(router)).not.toBeNull();
		});

		test("is dropped on a version with no solve", async () => {
			// Act
			const { router } = await open(withFilter({ status_out: { not: ["0"] } }));

			// Assert
			await waitFor(() => expect(filterIn(router)).toBeNull());
			await shows(...ALL);
		});
	});

	describe("under a base path", () => {
		afterEach(() => {
			vi.unstubAllEnvs();
		});

		test("a filter is read, changed and kept beside the other parameters", async () => {
			// Arrange
			vi.stubEnv("BASE_URL", "/tz-ps-conductor/");
			const { router } = await open(
				`/tz-ps-conductor${withFilter(
					{ carrier: { not: ["coal & co", "coal"] }, bus: { not: ["Z2"] } },
					"&only=Z1%20coal&only=Z1%20wind&only=Z2%20solar",
				)}`,
			);
			await shows("Z1 wind");

			// Act
			await removeFilter("bus");

			// Assert
			await shows("Z1 wind", "Z2 solar");
			expect(router.history.location.pathname).toBe(`/tz-ps-conductor${PAGE}`);
			expect(filterIn(router)).toEqual({
				carrier: { not: ["coal & co", "coal"] },
			});
			expect(screen.getByText("Only 3 generators")).toBeVisible();
		});
	});
});

describe("the header icon and the chips", () => {
	test("a filtered column's icon says so and shows a dot, and the others do not", async () => {
		// Act
		await open(withFilter({ carrier: { not: ["coal"] } }));

		// Assert
		const icon = await screen.findByRole("button", {
			name: "Filter carrier, filtered",
		});
		expect(icon).toHaveClass("text-brand");
		expect(icon.querySelector("[data-slot=dot]")).toBeInTheDocument();
		const other = screen.getByRole("button", { name: "Filter bus" });
		expect(other).not.toHaveClass("text-brand");
		expect(other.querySelector("[data-slot=dot]")).toBeNull();
	});

	test.each([
		["the values kept, when two or fewer", ["coal", "solar"], "wind, Empty"],
		["what it leaves out, when that is two or fewer", ["coal"], "not coal"],
	])("a chip names %s", async (_, not, text) => {
		// Act
		await open(withFilter({ carrier: { not } }));

		// Assert
		const remove = await screen.findByRole("button", {
			name: "Remove the carrier filter",
		});
		expect(remove.parentElement).toHaveTextContent(`carrier${text}`);
	});

	test.each([
		["the values kept", { keep: ["wind"], keepKind: ["empty"] }, "wind, Empty"],
		["what it leaves out", { keep: ["coal", "wind", "solar"] }, "not Empty"],
		[
			"how many it keeps, when it hides none",
			{ keep: ["coal", "wind", "solar"], keepKind: ["empty"] },
			"4 values kept",
		],
	])("a filter that lists what it keeps names %s", async (_, filter, text) => {
		// Act
		await open(withFilter({ carrier: filter }));

		// Assert
		const remove = await screen.findByRole("button", {
			name: "Remove the carrier filter",
		});
		expect(remove.parentElement).toHaveTextContent(`carrier${text}`);
	});

	test("a filter that keeps nothing, on a type with no rows, hides every value", async () => {
		// Arrange
		arrangeGenerators({ rows: { generators: [] } });

		// Act
		await open(withFilter({ carrier: { keep: [] } }));

		// Assert
		const remove = await screen.findByRole("button", {
			name: "Remove the carrier filter",
		});
		expect(remove.parentElement).toHaveTextContent("carrierevery value hidden");
	});

	test("a chip counts the values it leaves out, when both lists are long", async () => {
		// Arrange
		arrangeGenerators({
			rows: {
				generators: "abcdef"
					.split("")
					.map((each) => generator(each, { carrier: each })),
			},
		});

		// Act
		await open(withFilter({ carrier: { not: ["a", "b", "c"] } }));

		// Assert
		expect(await screen.findByText("3 values hidden")).toBeVisible();
	});

	test("each ✕ removes its own filter, and focus stays with the next chip, then the grid", async () => {
		// Arrange
		await open(
			withFilter({ carrier: { not: ["coal"] }, bus: { not: ["Z2"] } }),
		);
		await shows("Z1 wind", "Z3 none");

		// Act
		await userEvent.click(
			screen.getByRole("button", { name: "Remove the carrier filter" }),
		);

		// Assert
		await shows("Z1 coal", "Z1 wind", "Z3 none");
		const last = screen.getByRole("button", { name: "Remove the bus filter" });
		expect(last).toHaveFocus();

		// Act
		await userEvent.keyboard("{Enter}");

		// Assert
		await shows(...ALL);
		expect(document.activeElement?.closest("[role=grid]")).not.toBeNull();
	});

	const HIDES_ALL = {
		carrier: { not: ["coal", "wind", "solar"], notKind: ["empty"] },
	};

	test("on an earlier version, the last chip of a filter that hid every row hands focus to the grid", async () => {
		// Arrange
		arrangeGenerators({ versionRows: { generators: GENERATORS } });
		await open(
			withFilter(HIDES_ALL).replace("/components", "/versions/v3/components"),
		);
		await shows();

		// Act
		await removeFilter("carrier");

		// Assert
		await shows(...ALL);
		await waitFor(() =>
			expect(document.activeElement?.closest("[role=grid]")).not.toBeNull(),
		);
	});

	test("the last chip hands focus to the search while no row matches it, where typing keeps it", async () => {
		// Arrange
		await open(withFilter(HIDES_ALL));
		const search = screen.getByRole("searchbox", { name: "Filter rows" });
		await userEvent.type(search, "nothing");

		// Act
		await removeFilter("carrier");

		// Assert
		await waitFor(() => expect(search).toHaveFocus());

		// Act
		await userEvent.clear(search);

		// Assert
		await shows(...ALL);
		expect(search).toHaveFocus();
	});

	test("Clear all removes every column filter and leaves Only", async () => {
		// Arrange
		await open(
			withFilter(
				{ carrier: { not: ["coal"] }, bus: { not: ["Z2"] } },
				"&only=Z1%20coal&only=Z2%20wind",
			),
		);

		// Act
		await userEvent.click(
			await screen.findByRole("button", { name: "Clear all" }),
		);

		// Assert
		await shows("Z1 coal", "Z2 wind");
		expect(screen.getByText("Only 2 generators")).toBeVisible();
	});

	test("Export counts a column filter as filtered", async () => {
		// Arrange
		await open(withFilter({ carrier: { not: ["coal"] } }));
		await shows("Z1 wind", "Z2 wind", "Z2 solar", "Z3 none");

		// Act
		await userEvent.click(screen.getByRole("button", { name: "Export" }));

		// Assert
		expect(await screen.findByText("Filtered: 4 of 5 rows")).toBeVisible();
	});
});

describe("when no row matches", () => {
	const NONE = { not: ["coal", "wind", "solar"], notKind: ["empty"] };

	test.each([
		[
			"one column",
			{ carrier: NONE },
			"The filter on carrier leaves none of the 5 rows.",
		],
		[
			"two columns",
			{ carrier: NONE, p_nom: { min: 20 } },
			"The filters on carrier and p_nom leave none of the 5 rows.",
		],
		[
			"more than three",
			{
				carrier: NONE,
				p_nom: { min: 20 },
				bus: { not: ["Z1"] },
				name: { not: ["Z1 coal"] },
				committable: { not: ["true"] },
			},
			"The filters on carrier, p_nom, bus and 2 more leave none of the 5 rows.",
		],
	])("the grid names %s", async (_, filter, text) => {
		// Act
		await open(withFilter(filter));

		// Assert
		expect(
			await screen.findByText("No generators match these filters", {
				ignore: "[role=status]",
			}),
		).toBeVisible();
		expect(screen.getByText(text)).toBeVisible();
		expect(screen.queryByText("No matching rows")).toBeNull();
	});

	test("Clear filters brings every row back in one step of Back, and hands focus to the grid", async () => {
		// Arrange
		const { router } = await open(withFilter({ carrier: NONE }, "&x=1"));
		const before = router.history.location.href;

		// Act
		await userEvent.click(
			await screen.findByRole("button", { name: "Clear filters" }),
		);

		// Assert
		await shows(...ALL);
		await waitFor(() =>
			expect(document.activeElement?.closest("[role=grid]")).not.toBeNull(),
		);
		expect(router.state.location.search).toEqual({ x: 1 });

		// Act
		act(() => router.history.back());

		// Assert
		await shows();
		expect(router.history.location.href).toBe(before);
	});

	test("the search, Changed and Only are named and cleared with the column filters", async () => {
		// Arrange
		const { router } = await open(
			withFilter({ bus: { not: ["Z2"] } }, "&changed=true&only=Z1%20coal"),
		);
		await userEvent.type(
			screen.getByRole("searchbox", { name: "Filter rows" }),
			"wind",
		);
		await waitFor(() =>
			expect(
				screen.getByText(
					"None of the 5 rows match the search, Changed, Only and the filter on bus.",
				),
			).toBeVisible(),
		);

		// Act
		await userEvent.click(
			screen.getByRole("button", { name: "Clear filters" }),
		);

		// Assert
		await shows(...ALL);
		expect(router.history.location.search).toBe("");
		expect(screen.getByRole("searchbox", { name: "Filter rows" })).toHaveValue(
			"",
		);
		await waitFor(() =>
			expect(document.activeElement?.closest("[role=grid]")).not.toBeNull(),
		);
	});

	test("the message follows a filter changed while it shows", async () => {
		// Arrange
		await open(withFilter({ carrier: NONE, bus: { not: ["Z1"] } }));
		await screen.findByText(
			"The filters on carrier and bus leave none of the 5 rows.",
		);

		// Act
		await removeFilter("bus");

		// Assert
		expect(
			await screen.findByText(
				"The filter on carrier leaves none of the 5 rows.",
			),
		).toBeVisible();
	});

	test("a search that matches nothing is announced, with focus still in the search", async () => {
		// Arrange
		await open();
		await shows(...ALL);
		const status = screen.getByRole("status");
		expect(status).toBeEmptyDOMElement();
		const search = screen.getByRole("searchbox", { name: "Filter rows" });

		// Act
		await userEvent.type(search, "zzz");

		// Assert
		await waitFor(() =>
			expect(status).toHaveTextContent("No generators match these filters"),
		);
		expect(status).toBeInTheDocument();
		expect(search).toHaveFocus();

		// Act
		await userEvent.clear(search);

		// Assert
		await shows(...ALL);
		expect(status).toBeEmptyDOMElement();
	});

	test("a struck row that still shows is not announced as no match", async () => {
		// Arrange
		storeInIndexedDb("conductor", DRAFT_STORE, DRAFT, {
			baseVersion: "v7",
			entries: [
				{
					op: "delete",
					type: "generators",
					name: "Z1 wind",
					cascade: false,
					referrers: [],
				},
			],
			series: {},
		});

		// Act
		await open(`${PAGE}?changed=true`);

		// Assert
		await shows("Z1 wind");
		expect(screen.getByRole("status")).toBeEmptyDOMElement();
	});

	test("clearing the search never shows a sentence that names no filter", async () => {
		// Arrange
		await open();
		const search = screen.getByRole("searchbox", { name: "Filter rows" });
		await userEvent.type(search, "zzz");
		await screen.findByText("None of the 5 rows match the search.");
		const texts: (string | null)[] = [];
		const read = (records: MutationRecord[]) => {
			for (const { oldValue, target, removedNodes } of records)
				texts.push(
					oldValue,
					target.textContent,
					...[...removedNodes].map((node) => node.textContent),
				);
		};
		const watch = new MutationObserver(read);
		watch.observe(document.body, {
			subtree: true,
			childList: true,
			characterData: true,
			characterDataOldValue: true,
		});

		// Act
		await userEvent.clear(search);
		await shows(...ALL);

		// Assert
		read(watch.takeRecords());
		watch.disconnect();
		expect(texts.length).toBeGreaterThan(0);
		expect(texts.filter((text) => text?.includes("filters on "))).toEqual([]);
	});
});

describe("a reveal", () => {
	const goTo = (key: string) =>
		act(() =>
			useSaveVersion.getState().goTo({
				project: "gb",
				name: "zonal",
				type: "generators",
				key,
				field: "name",
			}),
		);

	test("of a row a checklist and a number filter both hide clears both and focuses it", async () => {
		// Arrange
		const { router } = await open(
			withFilter(
				{ carrier: { not: ["coal"] }, p_nom: { min: 20, max: 20 } },
				"&x=1",
			),
		);
		await shows("Z1 wind");

		// Act
		goTo("Z1 coal");

		// Assert
		await waitFor(() =>
			expect(
				screen.getByTestId(gridTestId.cell("Z1 coal", "name")),
			).toHaveFocus(),
		);
		expect(shownNames()).toEqual(ALL);
		expect(router.state.location.search).toEqual({ x: 1 });
		expect(
			await screen.findAllByText("Filters cleared to show Z1 coal"),
		).toHaveLength(1);
	});

	test("of a row the search shows says the search went, and the next reveal says nothing", async () => {
		// Arrange
		await open();
		await userEvent.type(
			screen.getByRole("searchbox", { name: "Filter rows" }),
			"wind",
		);
		await shows("Z1 wind", "Z2 wind");

		// Act
		goTo("Z1 wind");

		// Assert
		await shows(...ALL);
		expect(
			await screen.findAllByText("Filters cleared to show Z1 wind"),
		).toHaveLength(1);

		// Act
		goTo("Z1 coal");

		// Assert
		await waitFor(() =>
			expect(
				screen.getByTestId(gridTestId.cell("Z1 coal", "name")),
			).toHaveFocus(),
		);
		expect(screen.queryByText("Filters cleared to show Z1 coal")).toBeNull();
	});

	test("of a row every filter shows says nothing", async () => {
		// Arrange
		await open(withFilter({ carrier: { not: ["coal"] } }));
		await shows("Z1 wind", "Z2 wind", "Z2 solar", "Z3 none");

		// Act
		goTo("Z1 wind");

		// Assert
		await waitFor(() =>
			expect(
				screen.getByTestId(gridTestId.cell("Z1 wind", "name")),
			).toHaveFocus(),
		);
		expect(screen.queryByText(/^Filters cleared/)).toBeNull();
	});

	test("of a row the column filters show keeps them", async () => {
		// Arrange
		const { router } = await open(withFilter({ carrier: { not: ["coal"] } }));
		await userEvent.type(
			screen.getByRole("searchbox", { name: "Filter rows" }),
			"solar",
		);
		await shows("Z2 solar");

		// Act
		goTo("Z1 wind");

		// Assert
		await waitFor(() =>
			expect(
				screen.getByTestId(gridTestId.cell("Z1 wind", "name")),
			).toHaveFocus(),
		);
		expect(filterIn(router)).toEqual({ carrier: { not: ["coal"] } });
		expect(
			await screen.findByText("Filters cleared to show Z1 wind"),
		).toBeVisible();
	});

	test("of a row just added under Only alone says Only went", async () => {
		// Arrange
		await open(`${PAGE}?only=Z1%20coal`);
		await shows("Z1 coal");

		// Act
		await userEvent.click(
			await screen.findByRole("button", { name: "Add a row" }),
		);

		// Assert
		expect(
			await screen.findAllByText("Filters cleared to show New generator 1"),
		).toHaveLength(1);
	});

	test("of a row just added under Only drops both, one step of Back each", async () => {
		// Arrange
		const filter = { carrier: { notKind: ["empty"] } };
		const { router } = await open(withFilter(filter, "&only=Z1%20coal"));
		await shows("Z1 coal");
		const before = router.history.location.href;

		// Act
		await userEvent.click(
			await screen.findByRole("button", { name: "Add a row" }),
		);

		// Assert
		await waitFor(() =>
			expect(document.activeElement).toHaveTextContent("New generator 1"),
		);
		expect(router.history.location.href).toBe(PAGE);
		expect(router.history.location.state.__TSR_index).toBe(2);
		expect(
			await screen.findAllByText("Filters cleared to show New generator 1"),
		).toHaveLength(1);

		// Act
		act(() => router.history.back());

		// Assert
		await shows("Z1 coal", "Z1 wind", "Z2 wind", "Z2 solar");
		expect(filterIn(router)).toEqual(filter);
		expect(readOnlyNames(router.history.location.search)).toEqual([]);

		// Act
		act(() => router.history.back());

		// Assert
		await shows("Z1 coal");
		expect(router.history.location.href).toBe(before);
	});

	test("of a row just added clears the filter that hides it, in one step Back undoes", async () => {
		// Arrange
		const { router } = await open(
			withFilter({ carrier: { notKind: ["empty"] } }),
		);
		await shows("Z1 coal", "Z1 wind", "Z2 wind", "Z2 solar");

		// Act
		await userEvent.click(
			await screen.findByRole("button", { name: "Add a row" }),
		);

		// Assert
		await waitFor(() =>
			expect(document.activeElement).toHaveTextContent("New generator 1"),
		);
		expect(shownNames()).toHaveLength(6);
		expect(router.history.location.search).toBe("");
		expect(router.history.location.state.__TSR_index).toBe(1);

		// Act
		act(() => router.history.back());

		// Assert
		await shows("Z1 coal", "Z1 wind", "Z2 wind", "Z2 solar");
		expect(filterIn(router)).toEqual({ carrier: { notKind: ["empty"] } });
	});
});

test("an edit under a column filter keeps the selected range", async () => {
	// Arrange
	const user = userEvent.setup();
	await open(withFilter({ carrier: { not: ["coal"] } }));
	await shows("Z1 wind", "Z2 wind", "Z2 solar", "Z3 none");
	await user.click(screen.getByTestId(gridTestId.cell("Z1 wind", "p_nom")));

	// Act
	await user.paste("7\n8");

	// Assert
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.cell("Z2 wind", "p_nom")),
		).toHaveTextContent("8"),
	);
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("Z2 wind", "p_nom"))).toHaveClass(
			"data-grid-range",
		),
	);
});

test("a row an edit filters out stays while Tab edits its next cell, and goes once that editor closes", async () => {
	// Arrange
	const user = userEvent.setup();
	await open(withFilter({ bus: { not: ["Z9"] } }));
	await shows(...ALL);
	await user.dblClick(screen.getByTestId(gridTestId.cell("Z1 wind", "bus")));
	const bus = await screen.findByRole("textbox", { name: /of Z1 wind$/ });
	await user.clear(bus);

	// Act
	await user.type(bus, "Z9{Tab}");

	// Assert
	await waitFor(() =>
		expect(
			screen.getByTestId(gridTestId.cell("Z1 wind", "bus")),
		).toHaveTextContent("Z9"),
	);
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 50));
	});
	expect(
		screen.getByTestId(gridTestId.cell("Z1 wind", "name")),
	).toBeInTheDocument();
	expect(document.activeElement).toHaveAccessibleName(/of Z1 wind$/);

	// Act
	await user.keyboard("{Escape}{Escape}");

	// Assert
	await shows("Z1 coal", "Z2 wind", "Z2 solar", "Z3 none");
	await waitFor(() =>
		expect(document.activeElement?.closest("[row-id]")).toHaveAttribute(
			"row-id",
			"Z2 wind",
		),
	);
});

describe("once Tab has left a row the filter drops, with the next row's editor open", () => {
	async function tabOffDroppedRow() {
		const user = userEvent.setup();
		await open(withFilter({ bus: { not: ["Z9"] } }));
		await shows(...ALL);
		await user.dblClick(screen.getByTestId(gridTestId.cell("Z1 wind", "bus")));
		const bus = await screen.findByRole("textbox", { name: /of Z1 wind$/ });
		await user.clear(bus);
		await user.type(bus, "Z9");
		for (let tabs = 0; tabs < 12; tabs += 1) {
			await user.tab();
			if (document.activeElement?.getAttribute("aria-label") === "Name") break;
		}
		expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue(
			"Z2 wind",
		);
		await shows("Z1 coal", "Z2 wind", "Z2 solar", "Z3 none");
		expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
		return user;
	}

	test("Tab goes on along that row, and what is typed is written there", async () => {
		// Arrange
		const user = await tabOffDroppedRow();

		// Act
		await user.tab();
		const bus = await screen.findByRole("textbox", { name: /^bus of /i });
		await user.clear(bus);
		await user.type(bus, "Z7{Enter}");

		// Assert
		await waitFor(() =>
			expect(
				screen.getByTestId(gridTestId.cell("Z2 wind", "bus")),
			).toHaveTextContent("Z7"),
		);
		expect(
			screen.getByTestId(gridTestId.cell("Z2 solar", "bus")),
		).toHaveTextContent("Z2");
	});

	test("Shift+Tab goes back to the row above it", async () => {
		// Arrange
		const user = await tabOffDroppedRow();

		// Act
		await user.tab({ shift: true });

		// Assert
		await waitFor(() =>
			expect(document.activeElement).toHaveAccessibleName(/ of Z1 coal$/),
		);
	});
});

test("a checklist opened after a search and an edit counts the rows as they are", async () => {
	// Arrange
	const user = userEvent.setup();
	await open(withFilter({ bus: { not: ["Z9"] } }));
	await user.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"wind",
	);
	await shows("Z1 wind", "Z2 wind");
	await user.dblClick(screen.getByTestId(gridTestId.cell("Z1 wind", "bus")));
	const bus = await screen.findByRole("textbox", { name: /of Z1 wind$/ });
	await user.clear(bus);
	await user.type(bus, "Z5{Enter}");

	// Act
	const popover = await openFilter("bus");

	// Assert
	await waitFor(() =>
		expect(entries(popover)).toEqual([
			"Select all2",
			"Z10",
			"Z21",
			"Z30",
			"Z51",
			"Z90",
		]),
	);
	expect(popover.getByText("2 of 5 rows")).toBeVisible();
});

test("a checklist opened after a search counts a row the draft adds", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, DRAFT, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z4 tidal",
				id: "c1",
				body: { bus: "Z2", carrier: "tidal" },
			},
		],
		series: {},
	});
	const user = userEvent.setup();
	await open();
	await user.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"Z4 tidal",
	);
	await shows("Added in your draftZ4 tidal");

	// Act
	const popover = await openFilter("carrier");

	// Assert
	await waitFor(() =>
		expect(entries(popover)).toEqual([
			"Select all1",
			"coal0",
			"solar0",
			"tidal1",
			"wind0",
			"Empty0",
		]),
	);
	expect(popover.getByText("1 of 6 rows")).toBeVisible();
});

describe("filterOf", () => {
	const value = (each: string) => ({ kind: "value" as const, value: each });
	const CELLS = [
		value("a"),
		value("b"),
		value("c"),
		{ kind: "empty" as const },
	];

	test.each([
		["what it hides, when fewer", [value("a")], { not: ["a"] }],
		[
			"what it keeps, when fewer",
			[value("a"), value("b"), { kind: "empty" as const }],
			{ keep: ["c"] },
		],
		[
			"what it hides, on a tie",
			[value("a"), { kind: "empty" as const }],
			{ not: ["a"], notKind: ["empty"] },
		],
		[
			"what it keeps, a kind among them",
			[value("a"), value("b"), value("c")],
			{ keepKind: ["empty"] },
		],
		["an empty list, when it hides every cell", CELLS, { keep: [] }],
		["nothing, when it hides none", [], {}],
	])("lists %s", (_, hidden, filter) => {
		// Act
		const built = filterOf(CELLS, hidden);

		// Assert
		expect(built).toEqual(filter);
	});
});

describe("the title count", () => {
	test("is the type's total while nothing is hidden, a filter that hides no row included", async () => {
		// Act
		await open(withFilter({ carrier: { not: ["gone"] } }));

		// Assert
		await shows(...ALL);
		expect(titleCount()).toBe("5");
		expect(
			screen.getByRole("heading", { level: 1, name: "Generators" }),
		).toBeVisible();
	});

	test.each([
		["a column filter", withFilter({ carrier: { not: ["wind"] } }), "3 of 5"],
		[
			"a column filter that lists what it keeps",
			withFilter({ carrier: { keep: ["wind"] } }),
			"2 of 5",
		],
		["Only", `${PAGE}?only=Z1%20coal`, "1 of 5"],
		[
			"a column filter and Only",
			withFilter(
				{ carrier: { not: ["wind"] } },
				"&only=Z1%20coal&only=Z1%20wind",
			),
			"1 of 5",
		],
	])("counts the rows %s leaves of the total", async (_, path, count) => {
		// Act
		await open(path);

		// Assert
		await waitFor(() => expect(titleCount()).toBe(count));
		expect(
			screen.getByRole("heading", {
				level: 1,
				name: `Generators, ${count} shown`,
			}),
		).toBeVisible();
	});

	test("counts the rows the search leaves, and the total again once it is cleared", async () => {
		// Arrange
		await open(withFilter({ carrier: { not: ["coal"] } }));
		await waitFor(() => expect(titleCount()).toBe("4 of 5"));
		const search = screen.getByRole("searchbox", { name: "Filter rows" });

		// Act
		await userEvent.type(search, "Z2");

		// Assert
		await waitFor(() => expect(titleCount()).toBe("2 of 5"));

		// Act
		await removeFilter("carrier");
		await userEvent.clear(search);

		// Assert
		await waitFor(() => expect(titleCount()).toBe("5"));
	});
});
