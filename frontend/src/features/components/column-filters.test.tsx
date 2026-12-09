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
});

describe("the URL", () => {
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

describe("the chips", () => {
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
			withFilter({ carrier: { not: ["coal"] } }, "&x=1"),
		);
		await userEvent.click(
			screen.getByTestId(gridTestId.headerFilterButton("p_nom")),
		);
		await userEvent.type(
			await screen.findByTestId(
				gridTestId.numberFilterInstanceInput({ source: "column-filter" }),
			),
			"20",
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
