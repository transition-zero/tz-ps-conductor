import type {
	ComponentBody,
	FieldDescription,
	NetworkSeries,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkSeriesMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import axe from "axe-core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey, draftsSettled } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const KEY = draftKey("gb", "zonal");

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 2 }),
	field("p_max_pu", {
		group: "operation",
		unit: "p.u.",
		default: 1,
		series: "optional",
		rank: 3,
	}),
];

const generator = (name: string, body: Record<string, unknown>) =>
	({ component_type: "Generator", name, ...body }) as ComponentBody;

const GENERATORS = [
	generator("Z1 gas", { bus: "Z1", p_nom: 1600 }),
	generator("Z2 wind", { bus: "Z2", p_nom: 900 }),
];

const LABELS = ["2019-01-07 00:00", "2019-01-07 01:00", "2019-01-07 02:00"];

function answer(values: NetworkSeries["series"][string][string][string]) {
	return {
		version_id: "v7",
		timesteps: LABELS,
		series: { generators: { p_max_pu: { "Z2 wind": values } } },
	} satisfies NetworkSeries;
}

function countReads(values: NetworkSeries["series"][string][string][string]) {
	const reads: URL[] = [];
	server.use(
		getGetNetworkSeriesMockHandler(({ request }) => {
			reads.push(new URL(request.url));
			return answer(values);
		}),
	);
	return reads;
}

beforeEach(() => {
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": 3 } } },
		timesteps: LABELS,
	});
});

afterEach(() => {
	vi.useRealTimers();
});

async function open(location = `${NETWORK}/components/generators`) {
	const shown = await renderWithRouter({ initialLocation: location });
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	vi.useFakeTimers({ shouldAdvanceTime: true });
	return shown;
}

const cell = (row: string, column = "p_max_pu") =>
	screen.getByTestId(gridTestId.cell(row, column));

const chip = (row: string) =>
	within(cell(row)).getByRole("button", { name: /^Series · \d+ steps$/ });

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const card = () =>
	screen
		.getByText("Click to open")
		.closest<HTMLElement>("[data-slot=series-card]");

test("a chip hovered for 350 ms opens a card with its name, figures and chart, and reads the series once", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	const reads = countReads([0.2, "NaN", 0.8]);
	await open();

	// Act
	await user.hover(chip("Z2 wind"));
	await pass(200);
	const early = screen.queryByText("Click to open");
	await pass(200);

	// Assert
	expect(early).toBeNull();
	await screen.findByText("Click to open");
	const shown = card();
	expect(shown).not.toBeNull();
	if (shown === null) return;
	expect(within(shown).getByText("Z2 wind")).toBeVisible();
	expect(within(shown).getByText("p_max_pu · 3 steps · p.u.")).toBeVisible();
	await within(shown).findByText("Mean");
	expect(within(shown).getByText("Mean").nextElementSibling).toHaveTextContent(
		"0.5",
	);
	expect(within(shown).getByText("Peak").nextElementSibling).toHaveTextContent(
		"0.8",
	);
	expect(
		within(shown).getByRole("img", { name: /p_max_pu of Z2 wind/ }),
	).toBeInTheDocument();
	expect(reads).toHaveLength(1);
	expect((await axe.run(shown)).violations).toEqual([]);
});

test("no read is sent before the card opens", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	const reads = countReads([0.2, "NaN", 0.8]);
	await open();

	// Act
	await user.hover(chip("Z2 wind"));
	await pass(300);
	await user.unhover(chip("Z2 wind"));
	await pass(1000);

	// Assert
	expect(reads).toHaveLength(0);
	expect(screen.queryByText("Click to open")).toBeNull();
});

test("keyboard focus opens the card, and Escape closes it", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();

	// Act
	await user.tab();
	act(() => chip("Z2 wind").focus());
	await pass(350);
	await screen.findByText("Click to open");
	await user.keyboard("{Escape}");

	// Assert
	expect(screen.queryByText("Click to open")).toBeNull();
});

test("leaving the chip closes the card", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await user.hover(chip("Z2 wind"));
	await pass(350);
	await screen.findByText("Click to open");

	// Act
	await user.unhover(chip("Z2 wind"));
	await pass(1000);

	// Assert
	expect(screen.queryByText("Click to open")).toBeNull();
});

test("while the series reads, the card shows what it knows and skeletons for the rest", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	let release: () => void = () => undefined;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetNetworkSeriesMockHandler(async () => {
			await held;
			return answer([0.2, 0.4, 0.6]);
		}),
	);
	await open();

	// Act
	await user.hover(chip("Z2 wind"));
	await pass(350);
	await screen.findByText("Click to open");

	// Assert
	const shown = card();
	expect(shown).not.toBeNull();
	if (shown === null) return;
	const busy = shown.closest("[aria-busy]");
	expect(busy).toHaveAttribute("aria-busy", "true");
	expect(within(shown).getByText("Z2 wind")).toBeVisible();
	expect(within(shown).getByText("p_max_pu · 3 steps · p.u.")).toBeVisible();
	expect(within(shown).queryByRole("img")).toBeNull();
	expect(within(shown).getByText("Mean")).toBeVisible();
	expect(
		within(shown).getByText("Mean").nextElementSibling,
	).not.toHaveTextContent(/\d/);
	release();
	await within(shown).findByText("0.4", { selector: "dd" });
	expect(shown.closest("[aria-busy]")).toBeNull();
});

test("opening the panel of a chip that was hovered sends no second read", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	const reads = countReads([0.2, "NaN", 0.8]);
	await open();
	await user.hover(chip("Z2 wind"));
	await pass(350);
	await within(card() ?? document.body).findByText("Mean");

	// Act
	await user.click(chip("Z2 wind"));

	// Assert
	const panel = await screen.findByRole("region", { name: "Z2 wind" });
	await within(panel).findByRole("grid", { name: "Values of p_max_pu" });
	expect(reads).toHaveLength(1);
});

test("a series only the draft holds shows the draft's figures on its card and reads nothing", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	const reads = countReads([0.2, "NaN", 0.8]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: {
				p_max_pu: { "Z1 gas": new Float64Array([0.5, 0.25, 0.75]) },
			},
		},
	});
	await open();

	// Act
	await user.hover(chip("Z1 gas"));
	await pass(350);

	// Assert
	await screen.findByText("Click to open");
	const shown = card();
	expect(shown).not.toBeNull();
	if (shown === null) return;
	expect(within(shown).getByText("Mean").nextElementSibling).toHaveTextContent(
		"0.5",
	);
	expect(within(shown).getByText("Peak").nextElementSibling).toHaveTextContent(
		"0.75",
	);
	expect(reads).toHaveLength(0);
});

test("Add series on an empty cell opens the panel on a series of the static value, in the draft", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	const reads = countReads([0.2, "NaN", 0.8]);
	await open();

	// Act
	await user.click(
		within(cell("Z1 gas")).getByRole("button", {
			name: "Add series for p_max_pu of Z1 gas",
		}),
	);

	// Assert
	const panel = await screen.findByRole("region", { name: "Z1 gas" });
	await within(panel).findByRole("grid", { name: "Values of p_max_pu" });
	expect(
		within(panel).getByText("Length").nextElementSibling,
	).toHaveTextContent("3");
	expect(within(panel).getByText("Min").nextElementSibling).toHaveTextContent(
		"1",
	);
	expect(within(panel).getByText("Max").nextElementSibling).toHaveTextContent(
		"1",
	);
	expect(chip("Z1 gas")).toBeVisible();
	await act(() => draftsSettled());
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, KEY) as {
		values: { generators: { p_max_pu: { "Z1 gas": Float64Array } } };
	};
	expect(Array.from(stored.values.generators.p_max_pu["Z1 gas"])).toEqual([
		1, 1, 1,
	]);
	expect(reads).toHaveLength(0);
});

test("a cell with a series, a field that takes none and an earlier version offer no Add series", async () => {
	// Arrange
	countReads([0.2, "NaN", 0.8]);
	await open();

	// Act
	const held = within(cell("Z2 wind")).queryByRole("button", {
		name: /^Add series/,
	});
	const none = within(cell("Z1 gas", "p_nom")).queryByRole("button", {
		name: /^Add series/,
	});

	// Assert
	expect(held).toBeNull();
	expect(none).toBeNull();
});

test("an earlier version's empty cell offers no Add series", async () => {
	// Arrange
	countReads([0.2, "NaN", 0.8]);
	await open(`${NETWORK}/versions/v5/components/generators`);

	// Act
	const offered = within(cell("Z1 gas")).queryByRole("button", {
		name: /^Add series/,
	});

	// Assert
	expect(offered).toBeNull();
});

test("the column header counts the series the attribute holds, and a field that takes none has no count", async () => {
	// Arrange
	countReads([0.2, "NaN", 0.8]);
	await open();

	// Act
	const series = await screen.findByRole("columnheader", { name: /^p_max_pu/ });
	const none = await screen.findByRole("columnheader", { name: /^p_nom/ });

	// Assert
	expect(within(series).getByText("1 series")).toBeVisible();
	expect(within(none).queryByText(/series$/)).toBeNull();
});

test("a series only the draft holds counts in the header", async () => {
	// Arrange
	countReads([0.2, "NaN", 0.8]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: { p_max_pu: { "Z1 gas": new Float64Array([1, 1, 1]) } },
		},
	});
	await open();

	// Act
	const header = await screen.findByRole("columnheader", {
		name: /^p_max_pu/,
	});

	// Assert
	expect(within(header).getByText("2 series")).toBeVisible();
});
