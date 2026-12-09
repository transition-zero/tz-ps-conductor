import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
	type FilterCell,
	filterSummary,
} from "@/features/components/column-filters";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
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

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("limit", { unit: "MW", rank: 2 }),
	field("p_max_pu", { default: 1, series: "optional", rank: 3 }),
	field("p_nom_opt", { unit: "MW", pairedInput: null }),
	field("p", { unit: "MW", series: "optional", pairedInput: null }),
];

const generator = (name: string, body: Record<string, unknown> = {}) =>
	({
		component_type: "Generator",
		name,
		bus: "Z1",
		...body,
	}) as ComponentBody;

const GENERATORS = [
	generator("zero", { limit: 0 }),
	generator("fifty", { limit: 50, p_max_pu: 0.3 }),
	generator("six hundred", { limit: 600, p_max_pu: 1 }),
	generator("seven hundred", { limit: 700, bus: "Z2" }),
	generator("unlimited", { limit: "Infinity" }),
	generator("unlimited below", { limit: "-Infinity" }),
	generator("unset"),
];
const ALL = GENERATORS.map(({ name }) => name);

const PAGE = `${NETWORK}/components/generators`;

const arrangeGenerators = (given: Parameters<typeof arrange>[0] = {}) =>
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { zero: 24 } } },
		...given,
	});

beforeEach(() => {
	localStorage.clear();
	arrangeGenerators();
});

const withFilter = (filter: unknown) =>
	`${PAGE}?filter=${encodeURIComponent(JSON.stringify(filter))}`;

async function open(path = PAGE) {
	const rendered = await renderWithRouter({ initialLocation: path });
	await screen.findByRole("columnheader", { name: /^limit/ });
	return rendered;
}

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

async function openFilter(column: string) {
	await userEvent.click(
		screen.getByRole("button", { name: new RegExp(`^Filter ${column}\\b`) }),
	);
	return within(
		await screen.findByRole("dialog", { name: `Filter ${column}` }),
	);
}

type Popover = Awaited<ReturnType<typeof openFilter>>;

const bound = (popover: Popover, name: RegExp) =>
	popover.getByRole("textbox", { name });

async function type(popover: Popover, name: RegExp, text: string) {
	await userEvent.clear(bound(popover, name));
	await userEvent.type(bound(popover, name), `${text}{Enter}`);
}

const quick = (popover: Popover, name: string) =>
	popover.getByRole("button", { name });

const kinds = (popover: Popover) =>
	popover
		.getAllByRole("checkbox")
		.map((box) => box.closest("label")?.textContent);

const chip = async (column: string) =>
	(await screen.findByRole("button", { name: `Remove the ${column} filter` }))
		.parentElement;

const filterIn = (router: {
	history: { location: { search: string } };
}): unknown =>
	JSON.parse(
		new URLSearchParams(router.history.location.search).get("filter") ?? "null",
	);

describe("the range", () => {
	test("typed in its boxes, which name the unit, keeps the rows within it, both ends included", async () => {
		// Arrange
		const { router } = await open();
		const popover = await openFilter("limit");

		// Act
		await type(popover, /^Minimum \(MW\)$/, "50");
		await type(popover, /^Maximum \(MW\)$/, "600");

		// Assert
		await shows("fifty", "six hundred");
		expect(popover.getByText("2 of 7 rows")).toBeVisible();
		expect(filterIn(router)).toEqual({ limit: { min: 50, max: 600 } });
		expect(await chip("limit")).toHaveTextContent(/^limit50–600 MW$/);
	});

	test("with one end open leaves out an unbounded, an empty and a series cell", async () => {
		// Act
		await open(withFilter({ limit: { min: 50 }, p_max_pu: { min: 0 } }));

		// Assert
		await shows("fifty", "six hundred", "seven hundred");
	});

	test("an end typed past the other opens the other", async () => {
		// Arrange
		const { router } = await open(withFilter({ limit: { min: 50, max: 600 } }));
		const popover = await openFilter("limit");

		// Act
		await type(popover, /^Minimum/, "650");

		// Assert
		await shows("seven hundred");
		expect(filterIn(router)).toEqual({ limit: { min: 650 } });
	});

	test("text that is no number marks its box and leaves the rows, and thousands may be grouped", async () => {
		// Arrange
		await open();
		const popover = await openFilter("limit");

		// Act
		await type(popover, /^Minimum/, "6,5");

		// Assert
		expect(bound(popover, /^Minimum/)).toBeInvalid();
		expect(popover.getByText("7 of 7 rows")).toBeVisible();

		// Act
		await type(popover, /^Minimum/, "-1,000");

		// Assert
		await shows("zero", "fifty", "six hundred", "seven hundred");
		expect(bound(popover, /^Minimum/)).toBeValid();
	});

	test("text that is no number goes with Clear filter", async () => {
		// Arrange
		await open(withFilter({ limit: { max: 600 } }));
		const popover = await openFilter("limit");
		await type(popover, /^Minimum/, "abc");
		expect(bound(popover, /^Minimum/)).toBeInvalid();

		// Act
		await userEvent.click(
			popover.getByRole("button", { name: "Clear filter" }),
		);

		// Assert
		await shows(...ALL);
		expect(bound(popover, /^Minimum/)).toHaveValue("");
		expect(bound(popover, /^Minimum/)).toBeValid();
	});

	test("Escape in a box drops what was typed", async () => {
		// Arrange
		const { router } = await open();
		const popover = await openFilter("limit");

		// Act
		await userEvent.type(bound(popover, /^Minimum/), "50{Escape}");

		// Assert
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(router.history.location.search).toBe("");
	});

	test("an emptied box opens its end, and Clear filter removes the filter", async () => {
		// Arrange
		const { router } = await open(withFilter({ limit: { min: 50, max: 600 } }));
		const popover = await openFilter("limit");

		// Act
		await userEvent.clear(bound(popover, /^Minimum/));
		await userEvent.tab();

		// Assert
		await shows("zero", "fifty", "six hundred");

		// Act
		await userEvent.click(
			popover.getByRole("button", { name: "Clear filter" }),
		);

		// Assert
		await shows(...ALL);
		expect(router.history.location.search).toBe("");
	});
});

describe("the handles", () => {
	const handle = (popover: Popover, name: string) =>
		popover.getByRole("slider", { name });

	test("name themselves and read their value with its unit", async () => {
		// Arrange
		await open(withFilter({ limit: { min: 50 } }));

		// Act
		const popover = await openFilter("limit");

		// Assert
		expect(handle(popover, "Minimum")).toHaveAttribute(
			"aria-valuetext",
			"50 MW",
		);
		expect(handle(popover, "Maximum")).toHaveAttribute(
			"aria-valuetext",
			"700 MW",
		);
	});

	test("a held arrow key counts as it goes and filters the rows on release", async () => {
		// Arrange
		const { router } = await open();
		const popover = await openFilter("limit");
		act(() => handle(popover, "Minimum").focus());
		const user = userEvent.setup();

		// Act
		await user.keyboard("{ArrowRight>3}");

		// Assert
		expect(popover.getByText("3 of 7 rows")).toBeVisible();
		expect(router.history.location.search).toBe("");
		expect(shownNames()).toEqual(ALL);

		// Act
		await user.keyboard("{/ArrowRight}");

		// Assert
		await shows("fifty", "six hundred", "seven hundred");
		expect(filterIn(router)).toEqual({ limit: { min: 3 } });
	});

	test("every move in a row is one step of Back, and a move after Back is a new one", async () => {
		// Arrange
		const { router } = await open();
		const popover = await openFilter("limit");
		act(() => handle(popover, "Maximum").focus());

		// Act
		await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ limit: { max: 697 } }),
		);
		expect(router.history.location.state.__TSR_index).toBe(1);

		// Act
		act(() => router.history.back());

		// Assert
		await shows(...ALL);

		// Act
		act(() => handle(popover, "Maximum").focus());
		await userEvent.keyboard("{ArrowLeft}");

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ limit: { max: 699 } }),
		);
		expect(router.history.location.state.__TSR_index).toBe(1);
	});

	test("after Back the popover shows the table's filter, and the next move starts from it and is its own step", async () => {
		// Arrange
		const { router } = await open();
		const popover = await openFilter("limit");
		act(() => handle(popover, "Maximum").focus());
		await userEvent.keyboard("{ArrowLeft}");
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ limit: { max: 699 } }),
		);

		// Act
		act(() => router.history.back());

		// Assert
		await shows(...ALL);
		expect(popover.getByText("7 of 7 rows")).toBeVisible();
		expect(handle(popover, "Maximum")).toHaveAttribute("aria-valuenow", "700");
		expect(bound(popover, /^Maximum/)).toHaveValue("");

		// Act
		await userEvent.keyboard("{ArrowLeft}");

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ limit: { max: 699 } }),
		);

		// Act
		act(() => router.history.back());

		// Assert
		await shows(...ALL);
		expect(router.history.location.search).toBe("");
	});

	test("Back drops a move still under way", async () => {
		// Arrange
		const { router } = await open();
		const popover = await openFilter("limit");
		await type(popover, /^Maximum/, "650");
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ limit: { max: 650 } }),
		);
		act(() => handle(popover, "Maximum").focus());
		const user = userEvent.setup();
		await user.keyboard("{ArrowLeft>}");
		expect(handle(popover, "Maximum")).toHaveAttribute("aria-valuenow", "649");

		// Act
		act(() => router.history.back());
		await shows(...ALL);
		await user.keyboard("{/ArrowLeft}");

		// Assert
		expect(handle(popover, "Maximum")).toHaveAttribute("aria-valuenow", "700");
		expect(popover.getByText("7 of 7 rows")).toBeVisible();
		expect(router.history.location.search).toBe("");
	});

	test("a move from an older step that holds the last move's filter is a step of its own", async () => {
		// Arrange
		const { router } = await open(withFilter({ limit: { max: 649 } }));
		const popover = await openFilter("limit");
		const at = (max: number, step: number) =>
			waitFor(() => {
				expect(filterIn(router)).toEqual({ limit: { max } });
				expect(router.history.location.state.__TSR_index).toBe(step);
				expect(bound(popover, /^Maximum/)).toHaveValue(String(max));
			});
		await type(popover, /^Maximum/, "650");
		await at(650, 1);
		act(() => handle(popover, "Maximum").focus());
		await userEvent.keyboard("{ArrowLeft}");
		await at(649, 2);
		act(() => router.history.back());
		await at(650, 1);
		act(() => router.history.back());
		await at(649, 0);

		// Act
		await userEvent.keyboard("{ArrowLeft}");

		// Assert
		await at(648, 1);
	});

	test("a box typed back to where a run of moves ended ends the run", async () => {
		// Arrange
		const { router } = await open();
		const popover = await openFilter("limit");
		act(() => handle(popover, "Maximum").focus());
		await userEvent.keyboard("{ArrowLeft}");
		await type(popover, /^Maximum/, "650");
		await type(popover, /^Maximum/, "699");
		act(() => handle(popover, "Maximum").focus());
		await userEvent.keyboard("{ArrowLeft}");
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ limit: { max: 698 } }),
		);

		// Act
		act(() => router.history.back());

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ limit: { max: 699 } }),
		);
		expect(router.history.location.state.__TSR_index).toBe(3);
	});

	test("a kind unticked and ticked again ends a run of moves", async () => {
		// Arrange
		const { router } = await open();
		const popover = await openFilter("p_max_pu");
		act(() => handle(popover, "Maximum").focus());
		await userEvent.keyboard("{ArrowLeft}");
		const box = popover.getByRole("checkbox", { name: /^Default/ });
		await userEvent.click(box);
		await userEvent.click(box);
		act(() => handle(popover, "Maximum").focus());

		// Act
		await userEvent.keyboard("{ArrowLeft}");

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ p_max_pu: { max: 0.998 } }),
		);
		expect(router.history.location.state.__TSR_index).toBe(4);
	});

	test("put back before release leaves a quick chip on, and the address as it was", async () => {
		// Arrange
		const { router } = await open(withFilter({ limit: { is: "zero" } }));
		const popover = await openFilter("limit");
		act(() => handle(popover, "Maximum").focus());
		const user = userEvent.setup();
		await user.keyboard("{ArrowLeft>}");
		expect(quick(popover, "Zero")).toHaveAttribute("aria-pressed", "false");

		// Act
		await user.keyboard("{ArrowRight>}{/ArrowRight}{/ArrowLeft}");

		// Assert
		expect(quick(popover, "Zero")).toHaveAttribute("aria-pressed", "true");
		expect(popover.getByText("1 of 7 rows")).toBeVisible();
		expect(filterIn(router)).toEqual({ limit: { is: "zero" } });
		expect(router.history.location.state.__TSR_index).toBe(0);
	});

	test("a handle's move drops text that is no number, which a cleared filter does not bring back", async () => {
		// Arrange
		await open();
		const popover = await openFilter("limit");
		await type(popover, /^Maximum/, "abc");
		act(() => handle(popover, "Maximum").focus());
		await userEvent.keyboard("{ArrowLeft}");
		expect(bound(popover, /^Maximum/)).toHaveValue("699");

		// Act
		await userEvent.keyboard("{ArrowRight}");

		// Assert
		expect(bound(popover, /^Maximum/)).toHaveValue("");
		expect(bound(popover, /^Maximum/)).toBeValid();
	});

	test.each([
		[50_000, "{PageUp}{PageUp}", 2000],
		[1, "{PageUp}", 0.1],
		[1, "{Shift>}{ArrowUp}{/Shift}", 0.1],
	])("on a scale of 0 to %d, %s takes Minimum to %d", async (to, keys, min) => {
		// Arrange
		arrangeGenerators({
			rows: {
				generators: [
					generator("a", { limit: 0 }),
					generator("b", { limit: to / 2 }),
					generator("c", { limit: to }),
				],
			},
		});
		const { router } = await open();
		const popover = await openFilter("limit");
		act(() => handle(popover, "Minimum").focus());

		// Act
		await userEvent.keyboard(keys);

		// Assert
		await waitFor(() => expect(filterIn(router)).toEqual({ limit: { min } }));
	});

	test("Shift let go while the arrow is still held does not filter yet", async () => {
		// Arrange
		const { router } = await open();
		const popover = await openFilter("limit");
		act(() => handle(popover, "Minimum").focus());
		const user = userEvent.setup();
		await user.keyboard("{Shift>}{ArrowRight>}");

		// Act
		await user.keyboard("{/Shift}");

		// Assert
		expect(popover.getByText("3 of 7 rows")).toBeVisible();
		expect(router.history.location.search).toBe("");

		// Act
		await user.keyboard("{/ArrowRight}");

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ limit: { min: 10 } }),
		);
	});

	test.each([
		[1_000_000_000_000, 1_000_000_000_001],
		[1_000_000_000_000_000, 1_000_000_000_000_001],
		[2_000_000_000_000_000, 2_000_000_000_000_001],
	])(
		"a step along a scale of whole numbers from %d keeps every digit",
		async (low, min) => {
			// Arrange
			arrangeGenerators({
				rows: {
					generators: [
						generator("low", { limit: low }),
						generator("high", { limit: low + 20 }),
					],
				},
			});
			const { router } = await open();
			const popover = await openFilter("limit");
			act(() => handle(popover, "Minimum").focus());

			// Act
			await userEvent.keyboard("{ArrowRight}");

			// Assert
			await waitFor(() => expect(filterIn(router)).toEqual({ limit: { min } }));
		},
	);

	test("values too far apart for a scale have handles that do not move and read each end, and boxes that filter", async () => {
		// Arrange
		arrangeGenerators({
			rows: {
				generators: [
					generator("low", { limit: -1e308 }),
					generator("high", { limit: 1e308 }),
				],
			},
		});
		await open();

		// Act
		const popover = await openFilter("limit");

		// Assert
		expect(handle(popover, "Minimum")).toBeDisabled();
		expect(handle(popover, "Maximum")).toBeDisabled();
		expect(bound(popover, /^Minimum/)).toHaveAttribute(
			"placeholder",
			expect.stringMatching(/^-/),
		);
		expect(bound(popover, /^Maximum/)).toHaveAttribute(
			"placeholder",
			expect.stringMatching(/^1/),
		);

		// Act
		await type(popover, /^Minimum/, "0");

		// Assert
		await shows("high");
	});

	test("a run that ends where it began leaves the next move a step of its own", async () => {
		// Arrange
		const { router } = await open();
		const popover = await openFilter("limit");
		act(() => handle(popover, "Maximum").focus());
		await userEvent.keyboard("{ArrowLeft}{ArrowRight}");
		await waitFor(() => expect(router.history.location.search).toBe(""));
		act(() => router.history.back());
		await waitFor(() =>
			expect(router.history.location.state.__TSR_index).toBe(0),
		);

		// Act
		await userEvent.keyboard("{ArrowLeft}");

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ limit: { max: 699 } }),
		);
		expect(router.history.location.state.__TSR_index).toBe(1);
	});

	test.each([
		[
			"Maximum",
			"{Home}",
			{ min: 0.12345678901234543 },
			{ min: 0.12345678901234543, max: 0.12345678901234543 },
		],
		[
			"Minimum",
			"{End}",
			{ max: 600.1234567896126 },
			{ min: 600.1234567896126, max: 600.1234567896126 },
		],
		["Minimum", "{End}", { max: 9000 }, { min: 700, max: 9000 }],
	])(
		"%s sent by %s to the other end of %o gives %o",
		async (name, key, filter, met) => {
			// Arrange
			const { router } = await open(withFilter({ limit: filter }));
			const popover = await openFilter("limit");
			act(() => handle(popover, name).focus());

			// Act
			await userEvent.keyboard(key);

			// Assert
			await waitFor(() => expect(filterIn(router)).toEqual({ limit: met }));
		},
	);

	test("a handle reads a bound past the scale as it was typed", async () => {
		// Arrange
		await open(withFilter({ limit: { min: -50, max: 9000 } }));

		// Act
		const popover = await openFilter("limit");

		// Assert
		expect(handle(popover, "Minimum")).toHaveAttribute(
			"aria-valuetext",
			"-50 MW",
		);
		expect(handle(popover, "Maximum")).toHaveAttribute(
			"aria-valuetext",
			"9,000 MW",
		);
	});

	test("two tied outliers in 100 fold, and a bound typed at the fold reads as itself", async () => {
		// Arrange
		arrangeGenerators({
			rows: {
				generators: Array.from({ length: 100 }, (_, at) =>
					generator(`g${at}`, { limit: at < 98 ? at : 100_000 }),
				),
			},
		});
		await open();
		const popover = await openFilter("limit");
		expect(handle(popover, "Maximum")).toHaveAttribute(
			"aria-valuetext",
			"97+ MW",
		);

		// Act
		await type(popover, /^Maximum/, "97");

		// Assert
		expect(handle(popover, "Maximum")).toHaveAttribute(
			"aria-valuetext",
			"97 MW",
		);
	}, 20_000);

	test("a handle back at its end opens that end, and keeps the other as typed", async () => {
		// Arrange
		const { router } = await open(
			withFilter({ limit: { min: 50, max: 9000 } }),
		);
		const popover = await openFilter("limit");
		act(() => handle(popover, "Minimum").focus());

		// Act
		await userEvent.keyboard("{Home}");

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ limit: { max: 9000 } }),
		);
	});

	test("the top 2% of values far above the rest fold into the last bar, whose end is open", async () => {
		// Arrange
		arrangeGenerators({
			rows: {
				generators: [
					...Array.from({ length: 99 }, (_, at) =>
						generator(`g${at}`, { limit: at }),
					),
					generator("outlier", { limit: 100_000 }),
				],
			},
		});
		const { router } = await open();
		const popover = await openFilter("limit");
		expect(bound(popover, /^Maximum/)).toHaveAttribute("placeholder", "97+");
		expect(handle(popover, "Maximum")).toHaveAttribute(
			"aria-valuetext",
			"97+ MW",
		);

		// Act
		act(() => handle(popover, "Minimum").focus());
		await userEvent.keyboard("{End}");

		// Assert
		await shows("g97", "g98", "outlier");
		expect(filterIn(router)).toEqual({ limit: { min: 97 } });
	}, 20_000);

	test.each([
		["one value", [generator("a", { limit: 5 }), generator("b", { limit: 5 })]],
		[
			"values a hair apart",
			[
				generator("a", { limit: 5 }),
				generator("b", { limit: 5.000000000000001 }),
			],
		],
		["no number", [generator("a"), generator("b")]],
		[
			"values closer than a handle can step",
			[0, 1e-13, 2e-13, 4e-13].map((limit) => generator(`${limit}`, { limit })),
		],
	])(
		"a column of %s has handles that do not move, and its boxes still filter",
		async (_, generators) => {
			// Arrange
			arrangeGenerators({ rows: { generators } });
			await open();

			// Act
			const popover = await openFilter("limit");

			// Assert
			expect(handle(popover, "Minimum")).toBeDisabled();
			expect(handle(popover, "Maximum")).toBeDisabled();

			// Act
			await type(popover, /^Minimum/, "6");

			// Assert
			await shows();
		},
	);
});

describe("the bars", () => {
	const bars = () =>
		[...document.querySelectorAll<HTMLElement>("[data-slot=bin]")].flatMap(
			(bar) =>
				bar.style.height === "0%"
					? []
					: [bar.classList.contains("bg-border-strong") ? "grey" : "lit"],
		);

	test("are lit where the filter keeps a row, whichever part of it leaves one out", async () => {
		// Arrange
		await open(withFilter({ limit: { min: 50, max: 600 } }));

		// Act
		const popover = await openFilter("limit");

		// Assert
		expect(bars()).toEqual(["grey", "lit", "lit", "grey"]);

		// Act
		await userEvent.click(quick(popover, "Zero"));

		// Assert
		expect(bars()).toEqual(["lit", "grey", "grey", "grey"]);
	});

	test("draw a value that rounds to just under the scale", async () => {
		// Arrange
		arrangeGenerators({
			rows: {
				generators: [
					generator("a", { limit: 0.29999999999999993 }),
					generator("b", { limit: 0.4 }),
				],
			},
		});
		await open();

		// Act
		await openFilter("limit");

		// Assert
		expect(bars()).toEqual(["lit", "lit"]);
	});

	test("are one for a column of one value, which both handles read", async () => {
		// Arrange
		arrangeGenerators({
			rows: {
				generators: [
					generator("a", { limit: 5 }),
					generator("b", { limit: 5 }),
				],
			},
		});
		await open();

		// Act
		const popover = await openFilter("limit");

		// Assert
		expect(bars()).toEqual(["lit"]);
		for (const handle of popover.getAllByRole("slider"))
			expect(handle).toHaveAttribute("aria-valuetext", "5 MW");
	});
});

describe("a quick chip", () => {
	test.each([
		["Zero", ["zero"]],
		[
			"Not zero",
			["fifty", "six hundred", "seven hundred", "unlimited", "unlimited below"],
		],
		["Empty", ["unset"]],
		["Unbounded", ["unlimited", "unlimited below"]],
	])(
		"%s keeps its rows, and pressed again lets every row back",
		async (name, names) => {
			// Arrange
			await open();
			const popover = await openFilter("limit");

			// Act
			await userEvent.click(quick(popover, name));

			// Assert
			await shows(...names);
			expect(popover.getByText(`${names.length} of 7 rows`)).toBeVisible();
			expect(quick(popover, name)).toHaveAttribute("aria-pressed", "true");
			expect(await chip("limit")).toHaveTextContent(`limit${name}`);

			// Act
			await userEvent.click(quick(popover, name));

			// Assert
			await shows(...ALL);
		},
	);

	test("is let go by Back, in the popover as in the table", async () => {
		// Arrange
		const { router } = await open();
		const popover = await openFilter("limit");
		await userEvent.click(quick(popover, "Zero"));
		await shows("zero");

		// Act
		act(() => router.history.back());

		// Assert
		await shows(...ALL);
		expect(popover.getByText("7 of 7 rows")).toBeVisible();
		expect(quick(popover, "Zero")).toHaveAttribute("aria-pressed", "false");
		expect(
			popover.getByRole("button", { name: "Clear filter" }),
		).toHaveAttribute("aria-disabled", "true");
	});

	test("takes the place of a range, and a range the place of a chip", async () => {
		// Arrange
		const { router } = await open(withFilter({ limit: { min: 50 } }));
		const popover = await openFilter("limit");

		// Act
		await userEvent.click(quick(popover, "Zero"));

		// Assert
		await shows("zero");
		expect(bound(popover, /^Minimum/)).toHaveValue("");

		// Act
		await type(popover, /^Maximum/, "50");

		// Assert
		await shows("zero", "fifty");
		expect(filterIn(router)).toEqual({ limit: { max: 50 } });
	});
});

describe("a column that can hold a series", () => {
	test("lists Series, Set and Default with their counts, and hides a kind unticked", async () => {
		// Arrange
		const { router } = await open();
		const popover = await openFilter("p_max_pu");
		expect(kinds(popover)).toEqual([
			"Series1",
			"Set (one number)2",
			"Default (1)4",
		]);

		// Act
		await userEvent.click(popover.getByRole("checkbox", { name: /^Default/ }));

		// Assert
		await shows("zero", "fifty", "six hundred");
		expect(popover.getByText("3 of 7 rows")).toBeVisible();
		expect(filterIn(router)).toEqual({ p_max_pu: { notKind: ["default"] } });
		expect(await chip("p_max_pu")).toHaveTextContent(/^p_max_puSeries, Set$/);

		// Act
		await userEvent.click(popover.getByRole("checkbox", { name: /^Set/ }));

		// Assert
		await shows("zero");
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ p_max_pu: { keepKind: ["series"] } }),
		);
	});

	test("keeps a kind no row holds listed once ticked", async () => {
		// Arrange
		const { router } = await open(
			withFilter({ p_max_pu: { notKind: ["empty", "default"] } }),
		);
		const popover = await openFilter("p_max_pu");

		// Act
		await userEvent.click(popover.getByRole("checkbox", { name: /^Empty/ }));

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ p_max_pu: { notKind: ["default"] } }),
		);
		const box = popover.getByRole("checkbox", { name: /^Empty/ });
		expect(box).toBeChecked();
		expect(box).toHaveFocus();
	});

	test("takes a range too, and a row must pass both", async () => {
		// Arrange
		await open(withFilter({ p_max_pu: { notKind: ["default"] } }));
		const popover = await openFilter("p_max_pu");

		// Act
		await type(popover, /^Minimum$/, "0.5");

		// Assert
		await shows("six hundred");
		expect(await chip("p_max_pu")).toHaveTextContent(
			/^p_max_puSeries, Set · ≥ 0.5$/,
		);
	});

	test("keeps the kinds a kept list names, and a row must pass its range too", async () => {
		// Act
		await open(withFilter({ p_max_pu: { keepKind: ["set"], min: 0.5 } }));

		// Assert
		await shows("six hundred");
		expect(await chip("p_max_pu")).toHaveTextContent(/^p_max_puSet · ≥ 0.5$/);
	});

	test("ticks the kinds a kept list names, and a tick keeps the range", async () => {
		// Arrange
		const { router } = await open(
			withFilter({ p_max_pu: { keepKind: ["series", "set"], max: 0.5 } }),
		);
		const popover = await openFilter("p_max_pu");
		expect(popover.getByRole("checkbox", { name: /^Series/ })).toBeChecked();
		expect(popover.getByRole("checkbox", { name: /^Set/ })).toBeChecked();
		expect(
			popover.getByRole("checkbox", { name: /^Default/ }),
		).not.toBeChecked();

		// Act
		await userEvent.click(popover.getByRole("checkbox", { name: /^Default/ }));

		// Assert
		await waitFor(() =>
			expect(filterIn(router)).toEqual({ p_max_pu: { max: 0.5 } }),
		);
		await shows("fifty");
	});

	test("a column that cannot lists no kinds", async () => {
		// Arrange
		await open();

		// Act
		const popover = await openFilter("limit");

		// Assert
		expect(popover.queryByRole("checkbox")).toBeNull();
	});
});

describe("the counts", () => {
	test("follow the other columns and leave out a struck row, which the filter still hides", async () => {
		// Arrange
		storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
			baseVersion: "v7",
			entries: [
				{
					op: "delete",
					type: "generators",
					name: "fifty",
					cascade: false,
					referrers: [],
				},
			],
			series: {},
		});
		await open(withFilter({ limit: { max: 600 } }));
		await shows("zero", "fifty", "six hundred");

		// Act
		const popover = await openFilter("p_max_pu");

		// Assert
		expect(kinds(popover)).toEqual([
			"Series1",
			"Set (one number)1",
			"Default (1)0",
		]);
		expect(popover.getByText("2 of 6 rows")).toBeVisible();

		// Act
		await userEvent.click(popover.getByRole("checkbox", { name: /^Set/ }));

		// Assert
		await shows("zero");
	});
});

describe("an output column", () => {
	const SOLVED = {
		generators: {
			status: "succeeded" as const,
			values: {
				zero: { p_nom_opt: 0 },
				fifty: { p_nom_opt: 40 },
				"six hundred": { p_nom_opt: 500 },
			},
			series: { zero: { p: 24 }, fifty: { p: 24 } },
		},
	};

	const arrangeSolved = () =>
		arrangeGenerators({
			outputs: SOLVED,
			status: "succeeded",
			columns: { generators: ["bus", "limit", "p_nom_opt", "p"] },
		});

	test("filters by range, and a row with no result is Empty", async () => {
		// Arrange
		arrangeSolved();
		await open(withFilter({ p_nom_opt: { min: 40 } }));
		await shows("fifty", "six hundred");
		const popover = await openFilter("p_nom_opt");

		// Act
		await userEvent.click(quick(popover, "Empty"));

		// Assert
		await shows("seven hundred", "unlimited", "unlimited below", "unset");
	});

	test("of series tells a row with a series from one with no result, and lists no Set or Default", async () => {
		// Arrange
		arrangeSolved();
		await open();
		const popover = await openFilter("p");
		expect(kinds(popover)).toEqual(["Series2", "Empty5"]);

		// Act
		await userEvent.click(popover.getByRole("checkbox", { name: /^Empty/ }));

		// Assert
		await shows("zero", "fifty");
	});

	test("is dropped from the address on a version with no solve", async () => {
		// Act
		const { router } = await open(withFilter({ p_nom_opt: { min: 40 } }));

		// Assert
		await waitFor(() => expect(filterIn(router)).toBeNull());
		await shows(...ALL);
	});
});

describe("the address", () => {
	test.each([
		["an end that is no number", { limit: { min: "50" } }],
		["ends that cross", { limit: { min: 5, max: 1 } }],
		["an unknown chip", { limit: { is: "odd" } }],
		["a chip and a range", { limit: { is: "zero", min: 5 } }],
		["a list of values for a number column", { limit: { not: ["50"] } }],
		["a range for a text column", { bus: { min: 5 } }],
		["a kind for a column of one kind", { limit: { notKind: ["default"] } }],
		["kept values for a number column", { limit: { keep: ["50"] } }],
		["an empty kept list for a column of one kind", { limit: { keep: [] } }],
		["kept kinds for a column of one kind", { limit: { keepKind: ["set"] } }],
		[
			"a range beside both what it hides and what it keeps",
			{ p_max_pu: { notKind: ["default"], keepKind: ["set"], min: 0 } },
		],
		[
			"a range for a text column that keeps a list",
			{ bus: { keep: ["Z1"], min: 5 } },
		],
	])("%s shows every row and goes", async (_, filter) => {
		// Act
		const { router } = await open(withFilter(filter));

		// Assert
		await shows(...ALL);
		expect(screen.queryByRole("button", { name: /^Remove the/ })).toBeNull();
		await waitFor(() => expect(filterIn(router)).toBeNull());
	});

	test.each([
		[{ min: 1500 }, "≥ 1,500 MW"],
		[{ max: -2 }, "≤ -2 MW"],
		[{ min: -5, max: 10 }, "-5 to 10 MW"],
		[{ min: 50, max: 50 }, "50 MW"],
	])("a range %o reads %s in its chip", async (range, text) => {
		// Act
		await open(withFilter({ limit: range }));

		// Assert
		expect((await chip("limit"))?.textContent).toBe(`limit${text}`);
	});
});

test("a chip of numbers alone is written without reading the rows", () => {
	// Arrange
	const cell = vi.fn((): FilterCell => ({ kind: "empty" }));
	const column = {
		label: "limit",
		cell,
		valueLabel: (value: string) => value,
		numbers: { unit: "MW", kinds: true },
	};
	const rows = [
		{ key: "a", body: generator("a"), status: undefined, changed: [] },
	];

	// Act
	const text = filterSummary(column, rows, { min: 50 });

	// Assert
	expect(text).toBe("≥ 50 MW");
	expect(cell).not.toHaveBeenCalled();
});
