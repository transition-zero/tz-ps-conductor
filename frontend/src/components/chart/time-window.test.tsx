import axe from "axe-core";
import { expect, test, vi } from "vitest";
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
	setDate,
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
	setDate("To", "2011-01-02T11:00");
	setDate("From", "2011-01-01T02:00");

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 2, length: 34 });
	expect(columns()).toBe(34);
	const button = screen.getByRole("button", { name: /^Time window/ });
	expect(within(button).getByText("1 Jan – 2 Jan 2011")).toBeTruthy();
	expect(button.querySelector('[data-slot="chart-window-set"]')).toBeTruthy();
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

test("a chart over groups has no time window", () => {
	// Act
	renderChart({
		positions: { kind: "groups", names: WIND.values.map(String) },
	});

	// Assert
	expect(screen.queryByRole("button", { name: /^Time window/ })).toBeNull();
	expect(screen.queryAllByRole("slider")).toEqual([]);
});

test("a date being typed applies only once it is entered", async () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));
	const from = screen.getByLabelText("From");

	// Act
	fireEvent.change(from, { target: { value: "2011-01-01T03:00" } });

	// Assert
	expect(onWindowChange).not.toHaveBeenCalled();

	// Act
	fireEvent.change(from, { target: { value: "2011-01-01T05:00" } });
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
	setDate("From", "2011-01-01T12:00");
	setDate("To", "2011-01-01T12:00");

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 12, length: 6 });
	expect(screen.getByLabelText("To").getAttribute("min")).toBe(
		"2011-01-01T17:00",
	);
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
	fireEvent.change(screen.getByLabelText("To"), {
		target: { value: "2011-01-01T11:00" },
	});

	// Act
	await userEvent.keyboard("{Escape}");
	await userEvent.click(button);

	// Assert
	expect(screen.getByLabelText("To")).toHaveProperty(
		"value",
		"2011-01-02T23:00",
	);
	expect(onWindowChange).not.toHaveBeenCalled();
});

test("a press outside the popover applies a draft before it closes", async () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));
	fireEvent.change(screen.getByLabelText("To"), {
		target: { value: "2011-01-01T11:00" },
	});

	// Act: a touch outside closes the popover before the input blurs.
	await userEvent.pointer({ keys: "[TouchA]", target: document.body });

	// Assert
	expect(
		screen
			.getByRole("button", { name: /^Time window/, hidden: true })
			.getAttribute("aria-expanded"),
	).toBe("false");
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 0, length: 12 });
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
	const to = screen.getByLabelText("To");

	// Assert
	expect(to).toHaveProperty("value", "2011-01-01T00:05:30");
	expect(to.getAttribute("step")).toBe("1");

	// Act
	setDate("To", "2011-01-01T00:04:30");

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 0, length: 10 });
});

test("From and To take dates of daily snapshots with seconds", async () => {
	// Arrange
	const snapshots = Array.from({ length: 12 }, (_, index) => ({
		index,
		label: `2011-01-${String(index + 1).padStart(2, "0")} 12:00:30`,
	}));
	renderChart({ positions: { kind: "time", snapshots } });

	// Act
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Assert
	expect(screen.getByLabelText("From")).toHaveProperty("value", "2011-01-01");
	expect(screen.getByLabelText("To")).toHaveProperty("value", "2011-01-12");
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
	setDate("To", "2026-10-25T01:00");

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 0, length: 9 });
});

test("a pie over time gives each entry's share of the window", async () => {
	// Arrange
	const gas = {
		label: "Gas",
		colour: "#e8833a",
		values: Array.from({ length: COUNT }, (_, index) =>
			index < 24 ? 1000 : 0,
		),
		negative: Array.from({ length: COUNT }, () => 0),
	};
	renderChart({ type: "pie", entries: [WIND, gas] });
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Act
	setDate("From", "2011-01-02T00:00");

	// Assert
	expect(
		screen.getByRole("button", { name: "Wind", description: "100%" }),
	).toBeInTheDocument();
	expect(screen.getByRole("slider", { name: /start/i })).toBeInTheDocument();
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
	setDate("To", "2011-01-02T11:00");
	setDate("From", "2011-01-01T02:00");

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
