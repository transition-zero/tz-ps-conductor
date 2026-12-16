import type {
	ComponentBody,
	FieldDescription,
	NetworkSeries,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import axe from "axe-core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { stubPlotRect } from "@/components/chart/testing";
import { editField } from "@/features/drafts/draft";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	updateDraft,
	updateSeries,
} from "@/features/drafts/store";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import { arrange, field, NETWORK } from "@/test/components";
import { cellOf, findCellOf } from "@/test/grid-rows";
import {
	abortIndexedDbCommits,
	holdIndexedDbWrites,
	refuseIndexedDbWrites,
	releaseIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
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
import { wholeText } from "@/test/text";
import { startUserpilot } from "@/test/usage-events";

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
	await findCellOf("Z1 gas", "name");
	vi.useFakeTimers({ shouldAdvanceTime: true });
	return shown;
}

const cell = (row: string, column = "p_max_pu") => cellOf(row, column);

const chip = (row: string) =>
	within(cell(row)).getByRole("button", { name: /^Series · \d+ steps?$/ });

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const card = () =>
	document.querySelector<HTMLElement>("[data-slot=series-card]");
const findCard = () =>
	waitFor(() => {
		const found = card();
		expect(found).not.toBeNull();
		return found as HTMLElement;
	});

test("moving over the card's chart shows the step's date and value in place of Mean and Range, over no readout of its own", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	stubPlotRect(254, 136);
	await open();
	await user.hover(chip("Z2 wind"));
	await pass(350);
	await findCard();
	const shown = card() as HTMLElement;
	const chart = await within(shown).findByRole("img", {
		name: /p_max_pu of Z2 wind/,
	});

	// Act
	chart.focus();
	await user.keyboard("{End}");

	// Assert
	const line = shown.querySelector('[aria-live="polite"]');
	await waitFor(() =>
		expect(line).toHaveTextContent(/^7 Jan 2019, 02:00\s*0\.8$/),
	);
	expect(within(shown).queryByText("Mean")).toBeNull();
	expect(shown.querySelector('[data-slot="chart-readout"]')).toBeNull();
});

test("a chip hovered for 350 ms opens a card with its name, figures and chart, and reads the series once", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	const reads = countReads([0.2, "NaN", 0.8]);
	await open();

	// Act
	await user.hover(chip("Z2 wind"));
	await pass(200);
	const early = card();
	await pass(200);

	// Assert
	expect(early).toBeNull();
	await findCard();
	const shown = card();
	expect(shown).not.toBeNull();
	if (shown === null) return;
	expect(within(shown).getByText("Z2 wind")).toBeVisible();
	expect(within(shown).queryByText(/steps/)).toBeNull();
	await within(shown).findByText("Mean");
	expect(within(shown).getByText("Mean").nextElementSibling).toHaveTextContent(
		"0.5",
	);
	expect(within(shown).getByText("Range").nextElementSibling).toHaveTextContent(
		/^0\.2 – 0\.8$/,
	);
	expect(
		within(shown).getByRole("img", { name: /p_max_pu of Z2 wind/ }),
	).toBeInTheDocument();
	expect(reads).toHaveLength(1);
	expect((await axe.run(shown)).violations).toEqual([]);
});

const previews = (track: ReturnType<typeof startUserpilot>) =>
	track.mock.calls.filter(([event]) => event === "preview_opened");

test("a card opened by hover sends preview_opened once, and one that never opens sends none", async () => {
	// Arrange
	const track = startUserpilot();
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await user.hover(chip("Z2 wind"));
	await pass(200);
	await user.unhover(chip("Z2 wind"));
	await pass(400);

	// Act
	await user.hover(chip("Z2 wind"));
	await pass(350);
	await findCard();

	// Assert
	expect(previews(track)).toEqual([
		["preview_opened", { what: "series_preview", from: "hover" }],
	]);
});

test("in Full view, the card opens inside it", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await user.click(screen.getByRole("button", { name: "Full view" }));
	const full = screen.getByRole("dialog", { name: "Generators, full view" });

	// Act
	await user.hover(chip("Z2 wind"));
	await pass(350);

	// Assert
	expect(full).toContainElement(await findCard());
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
	expect(card()).toBeNull();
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
	await findCard();
	await user.keyboard("{Escape}");

	// Assert
	expect(card()).toBeNull();
});

test("leaving the chip closes the card", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await user.hover(chip("Z2 wind"));
	await pass(350);
	await findCard();

	// Act
	await user.unhover(chip("Z2 wind"));
	await pass(2000);

	// Assert
	await waitFor(() => expect(card()).toBeNull());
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
	await findCard();

	// Assert
	const shown = card();
	expect(shown).not.toBeNull();
	if (shown === null) return;
	const busy = shown.closest("[aria-busy]");
	expect(busy).toHaveAttribute("aria-busy", "true");
	expect(within(shown).getByText("Z2 wind")).toBeVisible();
	expect(within(shown).queryByText(/steps/)).toBeNull();
	expect(within(shown).queryByRole("img")).toBeNull();
	const blocks = shown.querySelectorAll('[data-slot="skeleton"]');
	expect(blocks).toHaveLength(3);
	for (const block of blocks) expect(block).toHaveAttribute("data-shimmer");
	expect(within(shown).getByText("Mean")).toBeVisible();
	expect(
		within(shown).getByText("Mean").nextElementSibling,
	).not.toHaveTextContent(/\d/);
	release();
	await within(shown).findByText("0.4", { selector: "dd" });
	expect(shown.closest("[aria-busy]")).toBeNull();
	expect(shown.querySelector('[data-slot="skeleton"]')).toBeNull();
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
	await pass(1000);
	expect(card()).toBeNull();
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
	await findCard();
	const shown = card();
	expect(shown).not.toBeNull();
	if (shown === null) return;
	expect(within(shown).getByText("Mean").nextElementSibling).toHaveTextContent(
		"0.5",
	);
	expect(within(shown).getByText("Range").nextElementSibling).toHaveTextContent(
		/– 0\.75$/,
	);
	expect(reads).toHaveLength(0);
});

test("a series only the draft holds, on another version, says so on its card with the draft's own length", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v6",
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
	await findCard();
	const shown = card();
	expect(shown).not.toBeNull();
	if (shown === null) return;
	expect(within(shown).queryByText(/steps/)).toBeNull();
	expect(
		within(shown).getByText(
			"Your draft holds this series on another version. Move your changes to the latest version to see it.",
		),
	).toBeVisible();
	expect(within(shown).queryByText("Mean")).toBeNull();
});

test("the card names no unit, not even on its chart", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();

	// Act
	await user.hover(chip("Z2 wind"));
	await pass(350);

	// Assert
	await findCard();
	const shown = card();
	expect(shown).not.toBeNull();
	if (shown === null) return;
	await within(shown).findByRole("img");
	expect(within(shown).queryByText(/p\.u\./)).toBeNull();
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
		within(panel).getByText(wholeText("p_max_pu · p.u. · 3 hourly steps")),
	).toBeVisible();
	expect(within(panel).getByText("Min").nextElementSibling).toHaveTextContent(
		"1",
	);
	expect(within(panel).getByText("Max").nextElementSibling).toHaveTextContent(
		"1",
	);
	expect(chip("Z1 gas")).toBeVisible();
	await act(async () => draftsSettled());
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, KEY) as {
		values: { generators: { p_max_pu: { "Z1 gas": Float64Array } } };
	};
	expect(Array.from(stored.values.generators.p_max_pu["Z1 gas"])).toEqual([
		1, 1, 1,
	]);
	expect(reads).toHaveLength(0);
});

test("a number in a cell that can start a series stays at the end of its cell, with Add series at its start where a series pill sits", async () => {
	// Act
	await open();

	// Assert
	const add = within(cell("Z1 gas")).getByRole("button", {
		name: "Add series for p_max_pu of Z1 gas",
	});
	const row = add.parentElement;
	expect(row?.firstElementChild).toBe(add);
	expect(row?.lastElementChild).toHaveTextContent("1");
	expect(row?.lastElementChild).toHaveClass("ms-auto");
	expect(row).not.toHaveClass("justify-end");
});

test("Add series the browser refuses to store says the series was not added, not that the draft is kept", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	const allow = refuseIndexedDbWrites();

	// Act
	await user.click(
		within(cell("Z1 gas")).getByRole("button", {
			name: "Add series for p_max_pu of Z1 gas",
		}),
	);
	await act(async () => draftsSettled());
	allow();

	// Assert
	expect(
		await screen.findByText(
			"This browser would not store the draft, so the series was left out.",
		),
	).toBeVisible();
	expect(screen.queryByText(/kept in this tab only/)).toBeNull();
});

test("a cell that holds a series and a field that takes none offer no Add series", async () => {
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

test("a header's series count and its help sit in separate slots", async () => {
	// Act
	await open();

	// Assert
	const header = await screen.findByRole("columnheader", {
		name: /^p_max_pu/,
	});
	const badge = within(header).getByRole("link", { name: "1 series" });
	const help = within(header).getByRole("button", { name: /^About / });
	expect(badge.closest(".column-header-badge")).not.toBeNull();
	expect(help.closest(".column-header-help")).not.toBeNull();
	expect(badge.closest(".column-header-help")).toBeNull();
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

const rightClick = async (
	user: ReturnType<typeof userEvent.setup>,
	row: string,
	column = "p_max_pu",
) => {
	await user.pointer({ keys: "[MouseRight]", target: cell(row, column) });
	return within(await screen.findByRole("menu"));
};

test("arrowing onto a series cell previews it, and moving on or Escape closes the card", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	const reads = countReads([0.2, "NaN", 0.8]);
	await open();
	await user.click(cell("Z2 wind", "p_nom"));

	// Act
	await user.keyboard("{ArrowRight}");
	await pass(350);

	// Assert
	await findCard();
	await waitFor(() => expect(reads).toHaveLength(1));

	// Act
	await user.keyboard("{Escape}");

	// Assert
	expect(card()).toBeNull();

	// Act
	await user.keyboard("{ArrowLeft}{ArrowRight}");
	await pass(350);
	await findCard();
	await user.keyboard("{ArrowLeft}");
	await pass(1000);

	// Assert
	expect(card()).toBeNull();
});

test("Enter on an empty series-capable cell still edits it", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{ArrowRight}");

	// Act
	await user.keyboard("{Enter}");

	// Assert
	expect(
		await screen.findByRole("textbox", { name: /^P max pu of / }),
	).toBeVisible();
});

test("the cell's menu offers Add series on an empty cell, and starts the series from the static value", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();

	// Act
	const menu = await rightClick(user, "Z1 gas");
	await user.click(menu.getByRole("menuitem", { name: "Add series" }));

	// Assert
	const panel = await screen.findByRole("region", { name: "Z1 gas" });
	await within(panel).findByRole("grid", { name: "Values of p_max_pu" });
	expect(
		within(panel).getByText(wholeText("p_max_pu · p.u. · 3 hourly steps")),
	).toBeVisible();
});

test("the cell's menu offers no Add series on a cell that holds a series", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();

	// Act
	const menu = await rightClick(user, "Z2 wind");

	// Assert
	expect(menu.queryByRole("menuitem", { name: "Add series" })).toBeNull();
});

test("one Undo takes an added series back", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await user.click(
		within(cell("Z1 gas")).getByRole("button", {
			name: "Add series for p_max_pu of Z1 gas",
		}),
	);
	await screen.findByRole("region", { name: "Z1 gas" });

	// Act
	await user.click(screen.getByRole("button", { name: "Undo last edit" }));

	// Assert
	await within(cell("Z1 gas")).findByRole("button", {
		name: "Add series for p_max_pu of Z1 gas",
	});
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull(),
	);
	await act(async () => draftsSettled());
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();

	// Act
	await user.click(
		within(cell("Z1 gas")).getByRole("button", {
			name: "Add series for p_max_pu of Z1 gas",
		}),
	);

	// Assert
	await screen.findByRole("region", { name: "Z1 gas" });
	await act(async () => draftsSettled());
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeDefined();
});

test("Add series keeps a series the draft already holds at that address", async () => {
	// Arrange
	countReads([0.2, "NaN", 0.8]);
	await open();
	const add = within(cell("Z1 gas")).getByRole("button", {
		name: "Add series for p_max_pu of Z1 gas",
	});

	// Act
	act(() => {
		updateSeries(
			"gb",
			"zonal",
			"v7",
			{ type: "generators", attribute: "p_max_pu", component: "Z1 gas" },
			(part, at) => ({
				...part,
				values: {
					[at.type]: {
						[at.attribute]: {
							[at.component]: new Float64Array([0.1, 0.2, 0.3]),
						},
					},
				},
			}),
		);
		add.click();
	});
	await act(async () => draftsSettled());

	// Assert
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, KEY) as {
		values: { generators: { p_max_pu: { "Z1 gas": Float64Array } } };
	};
	expect(Array.from(stored.values.generators.p_max_pu["Z1 gas"])).toEqual([
		0.1, 0.2, 0.3,
	]);
});

test("Add series waits for the discard of unsaved panel input, and writes nothing if it is refused", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await user.click(
		screen.getByRole("button", { name: "More ways to add generators" }),
	);
	await user.click(
		await screen.findByRole("menuitem", { name: "Add in a panel…" }),
	);
	const form = await screen.findByRole("form", { name: /^Add generators/ });
	await user.type(
		within(form).getByLabelText("p_nom", { exact: false, selector: "input" }),
		"50",
	);

	// Act
	await user.click(
		within(cell("Z1 gas")).getByRole("button", {
			name: "Add series for p_max_pu of Z1 gas",
		}),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Discard your input?",
	});
	await act(async () => draftsSettled());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();

	// Act
	await user.click(within(dialog).getByRole("button", { name: /Keep|Cancel/ }));
	await act(async () => draftsSettled());

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();
	expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull();
});

test("a failed read says so in the card", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	server.use(
		getGetNetworkSeriesMockHandler(() => {
			throw new Response(null, { status: 500 });
		}),
	);
	await open();

	// Act
	await user.hover(chip("Z2 wind"));
	await pass(350);

	// Assert
	expect(await screen.findByText("Could not read the series.")).toBeVisible();
});

test("a network with no timesteps offers no Add series", async () => {
	// Arrange
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": 3 } } },
		timesteps: [],
	});
	await open();

	// Act
	const offered = within(cell("Z1 gas")).queryByRole("button", {
		name: /^Add series/,
	});

	// Assert
	expect(offered).toBeNull();
});

test("a draft's edit made on another time axis is left out of the card's figures", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "9" } } } },
		seriesBaseVersion: "v7",
		seriesBaseAxis: {
			count: 3,
			first: "2018-01-07 00:00",
			last: "2018-01-07 02:00",
			digest: "other",
		},
	});
	await open();

	// Act
	await user.hover(chip("Z2 wind"));
	await pass(350);

	// Assert
	await findCard();
	const shown = card() as HTMLElement;
	await within(shown).findByText("Range");
	expect(
		await within(shown).findByText(/– 0\.8$/, { selector: "dd" }),
	).toBeVisible();
});

test("a series only the draft holds as typed cells shows the same figures the panel does", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z1 gas": { "1": "0.5" } } } },
	});
	await open();

	// Act
	await user.hover(chip("Z1 gas"));
	await pass(350);

	// Assert
	await findCard();
	const shown = card() as HTMLElement;
	expect(within(shown).getByText("Mean").nextElementSibling).toHaveTextContent(
		/^0\.833$/,
	);
	expect(within(shown).getByText("Range").nextElementSibling).toHaveTextContent(
		/– 1$/,
	);
});

async function addPanelWithInput(user: ReturnType<typeof userEvent.setup>) {
	await user.click(
		screen.getByRole("button", { name: "More ways to add generators" }),
	);
	await user.click(
		await screen.findByRole("menuitem", { name: "Add in a panel…" }),
	);
	const form = await screen.findByRole("form", { name: /^Add generators/ });
	await user.type(
		within(form).getByLabelText("p_nom", { exact: false, selector: "input" }),
		"50",
	);
	return form;
}

test("an Add series write that settles after another panel was opened does not replace it", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	holdIndexedDbWrites();
	await user.click(
		within(cell("Z1 gas")).getByRole("button", {
			name: "Add series for p_max_pu of Z1 gas",
		}),
	);
	const form = await addPanelWithInput(user);

	// Act
	releaseIndexedDbWrites();
	await act(async () => draftsSettled());
	await pass(500);

	// Assert
	expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull();
	expect(
		within(form).getByLabelText("p_nom", { exact: false, selector: "input" }),
	).toHaveValue("50");
});

test("confirming the discard starts the series from the draft as it stands then, and keeps one another write added meanwhile", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await addPanelWithInput(user);
	await user.click(
		within(cell("Z1 gas")).getByRole("button", {
			name: "Add series for p_max_pu of Z1 gas",
		}),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Discard your input?",
	});
	act(() => {
		updateSeries(
			"gb",
			"zonal",
			"v7",
			{ type: "generators", attribute: "p_max_pu", component: "Z1 gas" },
			(part, at) => ({
				...part,
				values: {
					[at.type]: {
						[at.attribute]: {
							[at.component]: new Float64Array([0.1, 0.2, 0.3]),
						},
					},
				},
			}),
		);
	});
	await act(async () => draftsSettled());

	// Act
	await user.click(within(dialog).getByRole("button", { name: /Discard/ }));
	await act(async () => draftsSettled());

	// Assert
	const panel = await screen.findByRole("region", { name: "Z1 gas" });
	await within(panel).findByRole("grid", { name: "Values of p_max_pu" });
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, KEY) as {
		values: { generators: { p_max_pu: { "Z1 gas": Float64Array } } };
	};
	expect(Array.from(stored.values.generators.p_max_pu["Z1 gas"])).toEqual([
		0.1, 0.2, 0.3,
	]);
});

test("a draft-only series whose time axis cannot be read says so in the card", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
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
	server.use(
		getGetNetworkMockHandler(({ request }) => {
			if (new URL(request.url).searchParams.has("version"))
				throw new Response(null, { status: 500 });
			return getGetNetworkResponseMock({
				project: "gb",
				name: "zonal",
				version_id: "v7",
				timesteps: LABELS,
			});
		}),
	);
	await open();

	// Act
	await user.hover(chip("Z1 gas"));
	await pass(350);

	// Assert
	expect(await screen.findByText("Could not read the series.")).toBeVisible();
});

test("a series the draft removes is not counted in the header", async () => {
	// Arrange
	countReads([0.2, "NaN", 0.8]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: {},
		seriesRemoved: { generators: { p_max_pu: { "Z2 wind": true } } },
	});
	await open();

	// Act
	const header = await screen.findByRole("columnheader", {
		name: /^p_max_pu/,
	});

	// Assert
	expect(within(header).queryByText(/series$/)).toBeNull();
});

test("the cell's menu, opened by the contextmenu event the context-menu key raises, is chosen from with the keyboard", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{ArrowRight}");

	// Act
	fireEvent.contextMenu(cell("Z1 gas"));
	await screen.findByRole("menu");
	await user.keyboard("{End}{Enter}");

	// Assert
	const panel = await screen.findByRole("region", { name: "Z1 gas" });
	await within(panel).findByRole("grid", { name: "Values of p_max_pu" });
});

test("confirming the discard seeds the series from the static value as it stands then", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await addPanelWithInput(user);
	await user.click(
		within(cell("Z1 gas")).getByRole("button", {
			name: "Add series for p_max_pu of Z1 gas",
		}),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Discard your input?",
	});
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) =>
			editField(
				draft,
				{ type: "generators", name: "Z1 gas" },
				"p_max_pu",
				0.7,
				undefined,
			),
		);
	});
	await act(async () => draftsSettled());

	// Act
	await user.click(within(dialog).getByRole("button", { name: /Discard/ }));
	await act(async () => draftsSettled());

	// Assert
	await screen.findByRole("region", { name: "Z1 gas" });
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, KEY) as {
		values: { generators: { p_max_pu: { "Z1 gas": Float64Array } } };
	};
	expect(Array.from(stored.values.generators.p_max_pu["Z1 gas"])).toEqual([
		0.7, 0.7, 0.7,
	]);
});

async function discardDialogOnCell(
	user: ReturnType<typeof userEvent.setup>,
	row: string,
) {
	await addPanelWithInput(user);
	await user.click(
		within(cell(row)).getByRole("button", {
			name: `Add series for p_max_pu of ${row}`,
		}),
	);
	return await screen.findByRole("dialog", { name: "Discard your input?" });
}

test("confirming the discard closes the old form at once, while the write is pending", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	const dialog = await discardDialogOnCell(user, "Z1 gas");
	holdIndexedDbWrites();

	// Act
	await user.click(within(dialog).getByRole("button", { name: /Discard/ }));

	// Assert
	expect(screen.queryByRole("form", { name: /^Add generators/ })).toBeNull();
	releaseIndexedDbWrites();
	await act(async () => draftsSettled());
	await screen.findByRole("region", { name: "Z1 gas" });
});

test("confirming the discard writes nothing onto a row the draft deleted meanwhile", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	const dialog = await discardDialogOnCell(user, "Z1 gas");
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) => ({
			...draft,
			entries: [
				...draft.entries,
				{
					op: "delete",
					type: "generators",
					name: "Z1 gas",
					cascade: false,
					referrers: [],
				},
			],
		}));
	});
	await act(async () => draftsSettled());

	// Act
	await user.click(within(dialog).getByRole("button", { name: /Discard/ }));
	await act(async () => draftsSettled());
	await pass(500);

	// Assert
	expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull();
	expect(screen.queryByRole("form", { name: /^Add generators/ })).toBeNull();
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, KEY) as {
		values?: unknown;
	};
	expect(stored.values).toBeUndefined();
});

test("renaming a created row while the discard is open keeps its new series panel open", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z9 new",
				id: "c1",
				body: { bus: "Z9", p_nom: 10 },
			},
		],
		series: {},
	});
	await open();
	const dialog = await discardDialogOnCell(user, "Z9 new");
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) => ({
			...draft,
			entries: draft.entries.map((entry) =>
				entry.op === "create" ? { ...entry, name: "Z9 renamed" } : entry,
			),
		}));
	});
	await act(async () => draftsSettled());

	// Act
	await user.click(within(dialog).getByRole("button", { name: /Discard/ }));
	await act(async () => draftsSettled());
	await pass(500);

	// Assert
	expect(
		await screen.findByRole("region", { name: "Z9 renamed" }),
	).toBeVisible();

	// Act
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) => ({
			...draft,
			entries: draft.entries.map((entry) =>
				entry.op === "create" ? { ...entry, name: "Z9 again" } : entry,
			),
		}));
	});
	await act(async () => draftsSettled());
	await pass(500);

	// Assert
	expect(await screen.findByRole("region", { name: "Z9 again" })).toBeVisible();
});

test("an indexed output whose chip is hidden on an edited row is not counted in the header", async () => {
	// Arrange
	arrange({
		fields: {
			generators: [
				field("p_max_pu", {
					group: "operation",
					unit: "p.u.",
					default: 1,
					series: "optional",
					rank: 1,
				}),
				field("p", {
					group: "operation",
					unit: "MW",
					rank: 2,
					pairedInput: null,
				}),
			],
		},
		rows: { generators: GENERATORS },
		outputs: {
			generators: {
				status: "succeeded",
				values: {},
				series: { "Z2 wind": { p: 3 } },
			},
		},
		status: "succeeded",
		resultsRunId: "run12345678",
		timesteps: LABELS,
		columns: { generators: ["p_max_pu", "p"] },
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z2 wind",
				patch: { p_nom: 1000 },
				before: { p_nom: 900 },
			},
		],
		series: {},
	});
	await open();

	// Act
	await screen.findByRole("columnheader", { name: /^p_max_pu/ });
	const outputHeader = await screen.findByRole("columnheader", {
		name: /^p(?!_)/,
	});

	// Assert
	expect(within(outputHeader).queryByText(/series$/)).toBeNull();
});

test("the card does not open when focus returns to the cell from the closed panel", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await user.click(chip("Z2 wind"));
	await screen.findByRole("region", { name: "Z2 wind" });

	// Act
	await user.click(screen.getByRole("button", { name: "Close" }));
	await pass(1000);

	// Assert
	expect(screen.queryByRole("region", { name: "Z2 wind" })).toBeNull();
	expect(card()).toBeNull();
});

test("the card's title opens the series, as the chip does, and closes the card", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await user.hover(chip("Z2 wind"));
	await pass(350);
	const shown = await findCard();

	// Act
	await user.click(within(shown).getByRole("button", { name: "Z2 wind" }));

	// Assert
	expect(await screen.findByRole("region", { name: "Z2 wind" })).toBeVisible();
	await waitFor(() => expect(card()).toBeNull());
});

test("an Add series the draft's version refuses says so and writes nothing", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "0.5" } } } },
		seriesBaseVersion: "v6",
	});
	await open();

	// Act
	await user.click(
		within(cell("Z1 gas")).getByRole("button", {
			name: "Add series for p_max_pu of Z1 gas",
		}),
	);

	// Assert
	expect(await screen.findByText("The series was not added")).toBeVisible();
	expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull();
	await act(async () => draftsSettled());
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, KEY) as {
		values?: unknown;
	};
	expect(stored.values).toBeUndefined();
});

test("an Add series whose write was refused does not land with a later write", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	const allow = refuseIndexedDbWrites();
	await user.click(
		within(cell("Z1 gas")).getByRole("button", {
			name: "Add series for p_max_pu of Z1 gas",
		}),
	);
	await act(async () => draftsSettled());
	allow();

	// Act
	act(() => {
		updateSeries(
			"gb",
			"zonal",
			"v7",
			{ type: "generators", attribute: "p_max_pu", component: "Z2 wind" },
			(part, at) => ({
				...part,
				changes: {
					[at.type]: { [at.attribute]: { [at.component]: { "0": "0.5" } } },
				},
			}),
		);
	});
	await act(async () => draftsSettled());

	// Assert
	expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull();
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, KEY) as {
		values?: unknown;
		series: { generators: { p_max_pu: Record<string, unknown> } };
	};
	expect(stored.values).toBeUndefined();
	expect(Object.keys(stored.series.generators.p_max_pu)).toEqual(["Z2 wind"]);
});

test("a Tab out of the grid does not leave the card ready to open when focus returns to the cell", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await user.click(cell("Z2 wind", "p_nom"));
	const grid = cell("Z2 wind", "p_nom").closest<HTMLElement>("[role=grid]");
	fireEvent.keyDown(grid as HTMLElement, { key: "Tab" });
	const outside = screen.getByRole("button", { name: "Add generator" });

	// Act
	act(() => outside.focus());
	act(() => cell("Z2 wind").focus());
	await pass(1000);

	// Assert
	expect(card()).toBeNull();
});

test("Escape before the card opens cancels it", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	const reads = countReads([0.2, "NaN", 0.8]);
	await open();
	await user.click(cell("Z2 wind", "p_nom"));
	await user.keyboard("{ArrowRight}");
	await pass(100);

	// Act
	await user.keyboard("{Escape}");
	await pass(1000);

	// Assert
	expect(card()).toBeNull();
	expect(reads).toHaveLength(0);
});

test("the cell's menu offers no Add series on a created row whose required value is not set", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	arrange({
		fields: {
			generators: [
				field("bus", { value_type: "string", required: true, rank: 1 }),
				field("p_max_pu", {
					group: "operation",
					unit: "p.u.",
					default: 1,
					required: true,
					series: "optional",
					rank: 3,
				}),
			],
		},
		rows: { generators: GENERATORS },
		timesteps: LABELS,
	});
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z9 new",
				id: "c1",
				body: { bus: "Z9" },
			},
		],
		series: {},
	});
	await open();

	// Act
	const menu = await rightClick(user, "Z9 new");

	// Assert
	expect(menu.queryByRole("menuitem", { name: "Add series" })).toBeNull();
});

test("a refused Add series keeps the Undo steps before it", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await user.click(cell("Z1 gas", "p_nom"));
	await user.keyboard("{Enter}");
	const input = await screen.findByRole("textbox", { name: /^P nom of / });
	await user.clear(input);
	await user.type(input, "5{Enter}");
	await act(async () => draftsSettled());
	const allow = refuseIndexedDbWrites();

	// Act
	await user.click(
		within(cell("Z1 gas")).getByRole("button", {
			name: "Add series for p_max_pu of Z1 gas",
		}),
	);
	await act(async () => draftsSettled());
	allow();
	await pass(500);

	// Assert
	expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull();
	const undo = screen.getByRole("button", { name: "Undo last edit" });
	expect(undo).toBeEnabled();
	await user.click(undo);
	await act(async () => draftsSettled());
	expect(storedInIndexedDb("conductor", DRAFT_STORE, KEY)).toBeUndefined();
});

test("taking an Add series back before its write lands does not say the draft rests on another version", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	holdIndexedDbWrites();
	await user.click(
		within(cell("Z1 gas")).getByRole("button", {
			name: "Add series for p_max_pu of Z1 gas",
		}),
	);

	// Act
	await user.click(screen.getByRole("button", { name: "Undo last edit" }));
	releaseIndexedDbWrites();
	await act(async () => draftsSettled());
	await pass(500);

	// Assert
	expect(screen.queryByText("The series was not added")).toBeNull();
	expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull();
});

test("focus returned to the cell right after a navigation key's release does not open the card", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await user.click(cell("Z2 wind", "p_nom"));
	const grid = cell("Z2 wind", "p_nom").closest<HTMLElement>("[role=grid]");
	fireEvent.keyDown(grid as HTMLElement, { key: "Tab" });
	fireEvent.keyUp(grid as HTMLElement, { key: "Tab" });

	// Act
	act(() => cell("Z2 wind").focus());
	await pass(1000);

	// Assert
	expect(card()).toBeNull();
});

test("leaving the chip cancels a keyboard preview that was still pending", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await user.click(cell("Z2 wind", "p_nom"));
	await user.hover(chip("Z2 wind"));
	await pass(400);
	await findCard();
	await user.keyboard("{ArrowRight}");

	// Act
	await user.unhover(chip("Z2 wind"));
	await pass(3000);

	// Assert
	await waitFor(() => expect(card()).toBeNull());
});

async function typeInto(
	user: ReturnType<typeof userEvent.setup>,
	row: string,
	text: string,
) {
	await user.click(cell(row, "p_nom"));
	await user.keyboard("{Enter}");
	const input = await screen.findByRole("textbox", { name: /^P nom of / });
	await user.clear(input);
	await user.type(input, `${text}{Enter}`);
}

test("an edit made while an Add series write was pending keeps its Undo step when that write is refused", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	await typeInto(user, "Z1 gas", "5");
	await act(async () => draftsSettled());
	const heal = abortIndexedDbCommits();
	const release = holdIndexedDbWrites();
	await user.click(
		within(cell("Z1 gas")).getByRole("button", {
			name: "Add series for p_max_pu of Z1 gas",
		}),
	);
	await typeInto(user, "Z2 wind", "7");

	// Act
	release();
	await act(async () => draftsSettled());
	heal();
	act(() => {
		updateSeries(
			"gb",
			"zonal",
			"v7",
			{ type: "generators", attribute: "p_max_pu", component: "Z2 wind" },
			(part) => part,
		);
	});
	await act(async () => draftsSettled());
	await pass(500);

	// Assert
	expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull();
	await user.click(screen.getByRole("button", { name: "Undo last edit" }));
	await act(async () => draftsSettled());
	expect(cell("Z2 wind", "p_nom")).toHaveTextContent("900");
	expect(cell("Z1 gas", "p_nom")).toHaveTextContent("5");
	expect(
		(storedInIndexedDb("conductor", DRAFT_STORE, KEY) as { values?: unknown })
			.values,
	).toBeUndefined();

	// Act
	await user.click(screen.getByRole("button", { name: "Undo last edit" }));
	await act(async () => draftsSettled());

	// Assert
	expect(cell("Z1 gas", "p_nom")).toHaveTextContent("1,600");
});

test("an Add series on a draft made on another time axis takes nothing and says so", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "0.5" } } } },
		seriesBaseVersion: "v7",
		seriesBaseAxis: {
			count: 3,
			first: "2018-01-07 00:00",
			last: "2018-01-07 02:00",
			digest: "other",
		},
	});
	await open();

	// Act
	await user.click(
		within(cell("Z1 gas")).getByRole("button", {
			name: "Add series for p_max_pu of Z1 gas",
		}),
	);

	// Assert
	expect(await screen.findByText("The series was not added")).toBeVisible();
	expect(screen.queryByRole("region", { name: "Z1 gas" })).toBeNull();
	await act(async () => draftsSettled());
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, KEY) as {
		values?: unknown;
	};
	expect(stored.values).toBeUndefined();
});

test("an Add series on a draft recorded on an axis of another length, without a digest, takes nothing and says so", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "0.5" } } } },
		seriesBaseVersion: "v7",
		seriesBaseAxis: {
			count: 5,
			first: "2018-01-07 00:00",
			last: "2018-01-07 04:00",
		},
	});
	await open();

	// Act
	await user.click(
		within(cell("Z1 gas")).getByRole("button", {
			name: "Add series for p_max_pu of Z1 gas",
		}),
	);

	// Assert
	expect(await screen.findByText("The series was not added")).toBeVisible();
	await act(async () => draftsSettled());
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, KEY) as {
		values?: unknown;
	};
	expect(stored.values).toBeUndefined();
});

test("Escape on the chip itself cancels the preview its focus began", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	act(() => chip("Z2 wind").focus());
	await pass(100);

	// Act
	await user.keyboard("{Escape}");
	await pass(1000);

	// Assert
	expect(card()).toBeNull();
});

test("a legacy draft's edit whose axis has another length is left out of the card, though its fingerprint has no digest", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "9" } } } },
		seriesBaseAxis: { count: 5, first: LABELS[0], last: LABELS[2] },
	});
	await open();

	// Act
	await user.hover(chip("Z2 wind"));
	await pass(350);

	// Assert
	await findCard();
	const shown = card() as HTMLElement;
	expect(
		await within(shown).findByText(/– 0\.8$/, { selector: "dd" }),
	).toBeVisible();
});

test("a refused Add series whose Undo step has aged out of the history clears the history", async () => {
	// Arrange
	const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
	countReads([0.2, "NaN", 0.8]);
	await open();
	const heal = abortIndexedDbCommits();
	const release = holdIndexedDbWrites();
	await user.click(
		within(cell("Z1 gas")).getByRole("button", {
			name: "Add series for p_max_pu of Z1 gas",
		}),
	);
	act(() => {
		for (let index = 0; index < 21; index += 1) {
			useDraftUndo.getState().undoable("gb", "zonal", () =>
				updateSeries(
					"gb",
					"zonal",
					"v7",
					{ type: "generators", attribute: "p_max_pu", component: "Z2 wind" },
					(part, at) => ({
						...part,
						changes: {
							[at.type]: {
								[at.attribute]: {
									[at.component]: { "0": String(index + 1) },
								},
							},
						},
					}),
				),
			);
		}
	});

	// Act
	release();
	await act(async () => draftsSettled());
	heal();
	await pass(500);

	// Assert
	expect(screen.queryByRole("button", { name: "Undo last edit" })).toBeNull();
});
