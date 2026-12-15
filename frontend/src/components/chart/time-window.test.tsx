import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ChartWindow } from "@/components/chart";
import {
	Chart,
	type ChartProps,
	ChartStoreContext,
	ChartTimeWindow,
	createChartStore,
} from "@/components/chart";
import {
	CHART,
	COUNT,
	columns,
	drag,
	HEIGHT,
	HOURS,
	handles,
	setWindow,
	stubPlotRect,
	WIDTH,
	WIND,
} from "@/components/chart/testing";
import {
	fireEvent,
	renderWithQuery as render,
	screen,
	userEvent,
	within,
} from "@/test/render";

function renderChart(props: Partial<ChartProps> = {}) {
	stubPlotRect(WIDTH, HEIGHT);
	return render(<Chart {...CHART} {...props} />);
}

const HOUR = 3_600_000;

function stamps(from: string, count: number, step = HOUR) {
	const start = Date.parse(`${from}Z`);
	return Array.from({ length: count }, (_, index) =>
		new Date(start + index * step).toISOString().slice(0, 16).replace("T", " "),
	);
}

async function openWindow(labels: readonly string[]) {
	const store = createChartStore();
	render(
		<ChartStoreContext value={store}>
			<ChartTimeWindow labels={labels} />
		</ChartStoreContext>,
	);
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));
	return store;
}

const day = (name: string) =>
	screen
		.getAllByRole("button", { name: new RegExp(` ${name}`) })
		.find((button) => !button.hasAttribute("disabled")) as HTMLElement;
const months = () =>
	screen
		.getAllByRole("combobox", { name: / month$/ })
		.map((select) => (select as HTMLSelectElement).value);
function setDay(label: string, value: string) {
	const input = screen.getByLabelText(label);
	fireEvent.change(input, { target: { value } });
	fireEvent.blur(input);
}

const YEAR_2013 = stamps("2013-01-01T00:00", 365 * 24);

test("the time window button shows the whole period's dates and no dot", () => {
	// Act
	renderChart();

	// Assert
	const button = screen.getByRole("button", { name: /^Time window/ });
	expect(within(button).getByText("1 Jan – 2 Jan 2011")).toBeTruthy();
	expect(button.querySelector('[data-slot="chart-window-set"]')).toBeNull();
});

test("From and To set the window, and the button shows it with a dot", async () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Act
	setWindow("2011-01-01T02:00", "2011-01-02T11:00");

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 2, length: 34 });
	expect(columns()).toBe(34);
	const button = screen.getByRole("button", { name: /^Time window/ });
	expect(within(button).getByText("1 Jan – 2 Jan 2011")).toBeTruthy();
	expect(button.querySelector('[data-slot="chart-window-set"]')).toBeTruthy();
});

test("two day clicks in different months set the window to those whole days", async () => {
	// Arrange
	const store = await openWindow(YEAR_2013);

	// Act
	setWindow("2013-01-05", "2013-09-09");

	// Assert
	expect(store.getState().window).toEqual({ offset: 4 * 24, length: 248 * 24 });
	expect(screen.getByLabelText("From")).toHaveValue("2013-01-05");
	expect(screen.getByLabelText("To")).toHaveValue("2013-09-09");
	expect(screen.getByText("248 days · 5,952 hours")).toBeInTheDocument();
});

test("a second day earlier than the first swaps them", async () => {
	// Arrange
	const store = await openWindow(YEAR_2013);

	// Act
	setWindow("2013-09-09", "2013-01-05");

	// Assert
	expect(store.getState().window).toEqual({ offset: 4 * 24, length: 248 * 24 });
});

test("a typed From day applies once it is entered, and moves its calendar there", async () => {
	// Arrange
	const store = await openWindow(YEAR_2013);
	const from = screen.getByLabelText("From");

	// Act
	fireEvent.change(from, { target: { value: "2013-03-29" } });

	// Assert
	expect(store.getState().window).toBeNull();

	// Act
	fireEvent.keyDown(from, { key: "Enter" });

	// Assert
	expect(store.getState().window).toEqual({
		offset: 87 * 24,
		length: (365 - 87) * 24,
	});
	expect(months()).toEqual(["2", "11"]);
});

test("a typed To day ends the window on that day's last snapshot", async () => {
	// Arrange
	const store = await openWindow(YEAR_2013);

	// Act
	setDay("To", "2013-01-29");

	// Assert
	expect(store.getState().window).toEqual({ offset: 0, length: 29 * 24 });
	expect(months()).toEqual(["0", "1"]);
});

test("a typed From day after To, or To day before From, is not applied", async () => {
	// Arrange
	const store = await openWindow(YEAR_2013);
	setWindow("2013-01-05", "2013-09-09");

	// Act
	setDay("From", "2013-10-20");
	setDay("To", "2013-01-01");

	// Assert
	expect(store.getState().window).toEqual({ offset: 4 * 24, length: 248 * 24 });
	expect(screen.getByLabelText("From")).toHaveValue("2013-01-05");
	expect(screen.getByLabelText("To")).toHaveValue("2013-09-09");
	expect(months()).toEqual(["0", "8"]);
});

test("a typed day outside the snapshots, or left unfinished, is not applied", async () => {
	// Arrange
	const store = await openWindow(stamps("2013-01-03T00:00", 30 * 24));

	// Act
	setDay("From", "2013-01-02");
	setDay("To", "");

	// Assert
	expect(store.getState().window).toBeNull();
	expect(screen.getByLabelText("From")).toHaveValue("2013-01-03");
	expect(screen.getByLabelText("To")).toHaveValue("2013-02-01");
});

test("the first day click asks for the end day and applies nothing", async () => {
	// Arrange
	const store = await openWindow(YEAR_2013);

	// Act
	await userEvent.click(day("3 January 2013"));

	// Assert
	expect(screen.getByLabelText("From")).toHaveValue("2013-01-03");
	expect(screen.getByLabelText("To")).toHaveValue("");
	expect(screen.getByText("Now pick the end day.")).toBeInTheDocument();
	expect(store.getState().window).toBeNull();
});

test("Escape between the two day clicks keeps the previous window", async () => {
	// Arrange
	const store = await openWindow(YEAR_2013);
	setWindow("2013-01-05", "2013-09-09");
	const before = store.getState().window;
	await userEvent.click(day("3 January 2013"));

	// Act
	await userEvent.keyboard("{Escape}");
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Assert
	expect(store.getState().window).toEqual(before);
	expect(screen.getByLabelText("From")).toHaveValue("2013-01-05");
});

test("snapshots in one year offer a month menu and no year menu", async () => {
	// Act
	await openWindow(YEAR_2013);

	// Assert
	expect(months()).toEqual(["0", "11"]);
	expect(screen.queryByRole("combobox", { name: / year$/ })).toBeNull();
});

test("snapshots across two years offer a year menu of those years", async () => {
	// Act
	await openWindow(stamps("2013-06-01T00:00", 400, 24 * HOUR));

	// Assert
	expect(
		within(screen.getByRole("combobox", { name: "From year" }))
			.getAllByRole("option")
			.map((option) => option.textContent),
	).toEqual(["2013", "2014"]);
});

test("each calendar moves on its own, and the right stays after the left", async () => {
	// Arrange
	await openWindow(YEAR_2013);
	const left = screen.getByRole("combobox", { name: "From month" });
	const right = screen.getByRole("combobox", { name: "To month" });

	// Act
	fireEvent.change(right, { target: { value: "8" } });

	// Assert
	expect(months()).toEqual(["0", "8"]);

	// Act
	fireEvent.change(left, { target: { value: "4" } });
	fireEvent.change(right, { target: { value: "4" } });

	// Assert
	expect(months()).toEqual(["3", "4"]);

	// Act
	fireEvent.change(left, { target: { value: "6" } });

	// Assert
	expect(months()).toEqual(["6", "7"]);
});

test("the left calendar stops before the last month and the right after the first", async () => {
	// Act
	await openWindow(YEAR_2013);

	// Assert
	const values = (name: string) =>
		within(screen.getByRole("combobox", { name }))
			.getAllByRole("option")
			.filter((option) => !option.hasAttribute("disabled"))
			.map((option) => option.getAttribute("value"));
	expect(values("From month")).not.toContain("11");
	expect(values("To month")).not.toContain("0");
});

test("two clicks on one day of daily snapshots keep six of them", async () => {
	// Arrange
	const store = await openWindow(stamps("2013-01-01T00:00", 20, 24 * HOUR));

	// Act
	setWindow("2013-01-20", "2013-01-20");

	// Assert
	expect(store.getState().window).toEqual({ offset: 14, length: 6 });
});

test("while the end day is being picked, the times show the new start and are disabled", async () => {
	// Arrange
	await openWindow(YEAR_2013);
	setWindow("2013-01-05T06:00", "2013-09-09");

	// Act
	await userEvent.click(day("3 January 2013"));

	// Assert
	expect(screen.getByLabelText("From time")).toHaveValue("00:00");
	expect(screen.getByLabelText("From time")).toBeDisabled();
	expect(screen.getByLabelText("To time")).toBeDisabled();
});

test("days outside the snapshots are disabled", async () => {
	// Act
	await openWindow(stamps("2013-01-03T00:00", 30 * 24));

	// Assert
	expect(
		screen.getAllByRole("button", { name: / 2 January 2013/ })[0],
	).toBeDisabled();
	expect(
		screen.getAllByRole("button", { name: / 3 January 2013/ })[0],
	).toBeEnabled();
	expect(
		screen.getAllByRole("button", { name: / 2 February 2013/ })[0],
	).toBeDisabled();
});

test("Whole period clears the window", async () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });
	drag(2, 12);
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Whole period" }));

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith(null);
	expect(columns()).toBe(COUNT);
});

test("Whole period is disabled while no window is set", async () => {
	// Arrange
	renderChart();

	// Act
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Assert
	expect(
		screen
			.getByRole("button", { name: "Whole period" })
			.hasAttribute("disabled"),
	).toBe(true);
});

test("a chart with a window of its own to return to offers it in place of the whole period", async () => {
	// Arrange
	stubPlotRect(WIDTH, HEIGHT);
	const store = createChartStore(
		{ offset: 2, length: 10 },
		{ offset: 6, length: 12 },
	);
	render(
		<ChartStoreContext value={store}>
			<Chart {...CHART} />
		</ChartStoreContext>,
	);
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Page window" }));

	// Assert
	expect(store.getState().window).toEqual({ offset: 6, length: 12 });
	expect(screen.queryByRole("button", { name: "Whole period" })).toBeNull();
});

test("a chart with a window to return to still widens to the whole period when it is picked", async () => {
	// Arrange
	stubPlotRect(WIDTH, HEIGHT);
	const store = createChartStore(
		{ offset: 2, length: 10 },
		{ offset: 6, length: 12 },
	);
	render(
		<ChartStoreContext value={store}>
			<Chart {...CHART} />
		</ChartStoreContext>,
	);
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Act
	setWindow("2011-01-01T00:00", "2011-01-02T23:00");

	// Assert
	expect(store.getState().window).toBeNull();
});

test("a chart widened to the whole period away from its window to return to can still go back to it", async () => {
	// Arrange
	stubPlotRect(WIDTH, HEIGHT);
	const store = createChartStore(null, { offset: 6, length: 12 });
	render(
		<ChartStoreContext value={store}>
			<Chart {...CHART} />
		</ChartStoreContext>,
	);
	expect(screen.getByRole("button", { name: "Reset zoom" })).toBeVisible();
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Page window" }));

	// Assert
	expect(store.getState().window).toEqual({ offset: 6, length: 12 });
});

test("a chart over groups has no time window", () => {
	// Act
	renderChart({
		positions: { kind: "groups", names: WIND.values.map(String) },
	});

	// Assert
	expect(screen.queryByRole("button", { name: /^Time window/ })).toBeNull();
	expect(screen.queryAllByRole("slider")).toEqual([]);
});

test("a time being typed applies only once it is entered", async () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));
	const from = screen.getByLabelText("From time");

	// Act
	fireEvent.change(from, { target: { value: "03:00" } });

	// Assert
	expect(onWindowChange).not.toHaveBeenCalled();

	// Act
	fireEvent.change(from, { target: { value: "05:00" } });
	fireEvent.keyDown(from, { key: "Enter" });

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 5, length: 43 });
});

test("From and To keep at least six snapshots", async () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Act
	setWindow("2011-01-01T12:00", "2011-01-01T12:00");

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 12, length: 6 });
});

test("labels out of order offer no time window button", () => {
	// Act
	renderChart({
		positions: {
			kind: "time",
			snapshots: [HOURS.snapshots[47], ...HOURS.snapshots.slice(0, 47)].map(
				(snapshot, index) => ({ index, label: snapshot?.label ?? "" }),
			),
		},
	});

	// Assert
	expect(screen.queryByRole("button", { name: /^Time window/ })).toBeNull();
	expect(handles().end.getAttribute("aria-valuemax")).toBe(String(COUNT - 1));
});

test("a draft left in From or To goes when the popover closes", async () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });
	const button = screen.getByRole("button", { name: /^Time window/ });
	await userEvent.click(button);
	fireEvent.change(screen.getByLabelText("To time"), {
		target: { value: "11:00" },
	});

	// Act
	await userEvent.keyboard("{Escape}");
	await userEvent.click(button);

	// Assert
	expect(screen.getByLabelText("To time")).toHaveValue("23:00");
	expect(onWindowChange).not.toHaveBeenCalled();
});

test("a press outside the popover applies a draft before it closes", async () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));
	fireEvent.change(screen.getByLabelText("To time"), {
		target: { value: "11:00" },
	});

	// Act: a touch outside closes the popover before the input blurs.
	await userEvent.pointer({ keys: "[TouchA]", target: document.body });

	// Assert
	expect(
		screen
			.getByRole("button", { name: /^Time window/, hidden: true })
			.getAttribute("aria-expanded"),
	).toBe("false");
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 0, length: 36 });
});

test("From and To keep the seconds of snapshots seconds apart", async () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	const snapshots = Array.from({ length: 12 }, (_, index) => ({
		index,
		label: `2011-01-01 00:${String(Math.floor(index / 2)).padStart(2, "0")}:${index % 2 ? "30" : "00"}`,
	}));
	renderChart({ positions: { kind: "time", snapshots }, onWindowChange });
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));
	const to = screen.getByLabelText("To time");

	// Assert
	expect(to).toHaveValue("00:05:30");
	expect(to.getAttribute("step")).toBe("1");

	// Act
	setWindow("2011-01-01T00:00:00", "2011-01-01T00:04:30");

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 0, length: 10 });
});

test("daily snapshots show their days, their size in days and no times", async () => {
	// Arrange
	const snapshots = Array.from({ length: 12 }, (_, index) => ({
		index,
		label: `2011-01-${String(index + 1).padStart(2, "0")} 12:00:30`,
	}));
	renderChart({ positions: { kind: "time", snapshots } });

	// Act
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Assert
	expect(screen.getByLabelText("From")).toHaveValue("2011-01-01");
	expect(screen.getByLabelText("To")).toHaveValue("2011-01-12");
	expect(screen.queryByLabelText("From time")).toBeNull();
	expect(screen.queryByLabelText("To time")).toBeNull();
	expect(screen.getByText("12 days")).toBeInTheDocument();
});

test("snapshots under an hour apart show their size in days only", async () => {
	// Act
	await openWindow(stamps("2013-01-01T00:00", 7, HOUR / 2));

	// Assert
	expect(screen.getByText("1 day")).toBeInTheDocument();
	expect(screen.queryByText(/hour/)).toBeNull();
});

describe("in a browser west of Greenwich", () => {
	beforeEach(() => {
		vi.stubEnv("TZ", "America/Los_Angeles");
	});
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	test("the calendars still pick and disable UTC days", async () => {
		// Arrange
		const store = await openWindow(stamps("2013-01-03T00:00", 360 * 24));

		// Act
		setWindow("2013-01-05", "2013-09-09");

		// Assert
		expect(store.getState().window).toEqual({
			offset: 2 * 24,
			length: 248 * 24,
		});
		expect(screen.getByLabelText("From")).toHaveValue("2013-01-05");
		expect(
			screen.getAllByRole("button", { name: / 2 January 2013/ })[0],
		).toBeDisabled();
		expect(
			screen.getAllByRole("button", { name: / 3 January 2013/ })[0],
		).toBeEnabled();
	});
});

test("To in an hour the clocks repeat ends on its second run", async () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	const labels = [
		"2026-10-24 22:00+01:00",
		"2026-10-24 22:30+01:00",
		"2026-10-24 23:00+01:00",
		"2026-10-24 23:30+01:00",
		"2026-10-25 00:00+01:00",
		"2026-10-25 00:30+01:00",
		"2026-10-25 01:00+01:00",
		"2026-10-25 01:30+01:00",
		"2026-10-25 01:00+00:00",
		"2026-10-25 01:30+00:00",
		"2026-10-25 02:00+00:00",
		"2026-10-25 02:30+00:00",
	];
	const snapshots = labels.map((label, index) => ({ index, label }));
	renderChart({ positions: { kind: "time", snapshots }, onWindowChange });
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Act
	setWindow("2026-10-24T22:00", "2026-10-25T01:00");

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 0, length: 9 });
});

test.each(["pie", "treemap"] as const)(
	"a %s over time gives each entry's share of the window",
	async (type) => {
		// Arrange
		const gas = {
			label: "Gas",
			colour: "#e8833a",
			values: Array.from({ length: COUNT }, (_, index) =>
				index < 24 ? 1000 : 0,
			),
			negative: Array.from({ length: COUNT }, () => 0),
		};
		renderChart({ type, entries: [WIND, gas] });
		await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

		// Act
		setWindow("2011-01-02T00:00", "2011-01-02T23:00");

		// Assert
		expect(
			screen.getByRole("button", { name: "Wind", description: "100%" }),
		).toBeInTheDocument();
		expect(screen.getByRole("slider", { name: /start/i })).toBeInTheDocument();
	},
);

test("a treemap over time re-tiles for the window", async () => {
	// Arrange
	const gas = {
		label: "Gas",
		colour: "#e8833a",
		values: Array.from({ length: COUNT }, (_, index) =>
			index < 24 ? 1000 : 0,
		),
		negative: Array.from({ length: COUNT }, () => 0),
	};
	const { container } = renderChart({ type: "treemap", entries: [WIND, gas] });
	expect(container.querySelectorAll(`rect[fill="${gas.colour}"]`)).toHaveLength(
		1,
	);
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Act
	setWindow("2011-01-02T00:00", "2011-01-02T23:00");

	// Assert
	expect(container.querySelectorAll(`rect[fill="${gas.colour}"]`)).toHaveLength(
		0,
	);
	expect(
		screen.getByText("100%", { selector: "[aria-hidden] > span" }),
	).toBeVisible();
});

test("a time window control placed beside a chart under one store sets the chart's window", async () => {
	// Arrange
	stubPlotRect(WIDTH, HEIGHT);
	const store = createChartStore();
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	render(
		<ChartStoreContext value={store}>
			<ChartTimeWindow labels={HOURS.snapshots.map(({ label }) => label)} />
			<Chart
				{...CHART}
				timeWindowControl={false}
				onWindowChange={onWindowChange}
			/>
		</ChartStoreContext>,
	);
	const triggers = screen.getAllByRole("button", { name: /^Time window/ });
	expect(triggers).toHaveLength(1);
	await userEvent.click(triggers[0] as HTMLElement);

	// Act
	setWindow("2011-01-01T02:00", "2011-01-02T11:00");

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 2, length: 34 });
	expect(columns()).toBe(34);
});

test("a zoomed chart with its popover open has no accessibility violations", async () => {
	// Arrange
	const { container } = renderChart();
	drag(2, 12);
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));
	const popup = document.querySelector<HTMLElement>(
		'[data-slot="popover-content"]',
	);
	if (!popup) throw new Error("the popover is open");

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
	expect((await axe.run(popup)).violations).toEqual([]);
});
