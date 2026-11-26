import axe from "axe-core";
import { expect, test, vi } from "vitest";
import {
	Chart,
	type ChartEntry,
	type ChartProps,
	type ChartWindow,
} from "@/components/chart";
import { stubPlotRect } from "@/components/chart/testing";
import {
	fireEvent,
	renderWithQuery as render,
	screen,
	userEvent,
	within,
} from "@/test/render";

const WIDTH = 600;
const HEIGHT = 280;
const COUNT = 48;
// A column chart's plot runs from 48px to 588px, so each of 48 positions is 11.25px
// wide.
const SLOT = 540 / COUNT;
const centre = (position: number) => 48 + SLOT * (position + 0.5);
// The strip is as wide as the stubbed plot, so each position is 12.5px of it.
const STRIP_SLOT = WIDTH / COUNT;

const HOURS = {
	kind: "time",
	snapshots: Array.from({ length: COUNT }, (_, index) => ({
		index,
		label: `2011-01-0${1 + Math.floor(index / 24)} ${String(index % 24).padStart(2, "0")}:00`,
	})),
} as const;

const WIND: ChartEntry = {
	label: "Wind",
	colour: "#3b6fd6",
	values: Array.from({ length: COUNT }, (_, index) => 1000 + index),
	negative: Array.from({ length: COUNT }, () => 0),
};

function renderChart(props: Partial<ChartProps> = {}) {
	stubPlotRect(WIDTH, HEIGHT);
	return render(
		<Chart
			type="column"
			title="Dispatch"
			entries={[WIND]}
			positions={HOURS}
			unit="MW"
			width={WIDTH}
			height={HEIGHT}
			silhouette={WIND.values}
			{...props}
		/>,
	);
}

function plot() {
	return screen.getByRole("img", { name: "Dispatch" });
}

function columns() {
	return plot().querySelectorAll(`rect[fill="${WIND.colour}"]`).length;
}

function drag(from: number, to: number) {
	fireEvent.pointerDown(plot(), { clientX: centre(from), button: 0 });
	fireEvent.pointerMove(plot(), { clientX: centre(to) });
	fireEvent.pointerUp(plot(), { clientX: centre(to) });
}

function click(position: number) {
	fireEvent.pointerDown(plot(), { clientX: centre(position), button: 0 });
	fireEvent.pointerUp(plot(), { clientX: centre(position) });
}

function handles() {
	const [start, end] = screen.getAllByRole("slider");
	if (!start || !end) throw new Error("the strip has two handles");
	return { start, end };
}

test("a drag across six snapshots zooms to them", () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });

	// Act
	drag(2, 7);

	// Assert
	expect(columns()).toBe(6);
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 2, length: 6 });
});

test("a drag across five snapshots does not zoom", () => {
	// Arrange
	renderChart();

	// Act
	drag(2, 6);

	// Assert
	expect(columns()).toBe(COUNT);
	expect(screen.queryByRole("button", { name: "Reset zoom" })).toBeNull();
});

test("a drag draws a rectangle over the span until release", () => {
	// Arrange
	renderChart();

	// Act
	fireEvent.pointerDown(plot(), { clientX: centre(2), button: 0 });
	fireEvent.pointerMove(plot(), { clientX: centre(9) });

	// Assert
	const span = document.querySelector<HTMLElement>('[data-slot="chart-zoom"]');
	expect(span?.style.left).toBe(`${48 + 2 * SLOT}px`);
	expect(span?.style.width).toBe(`${8 * SLOT}px`);
	fireEvent.pointerUp(plot(), { clientX: centre(9) });
	expect(document.querySelector('[data-slot="chart-zoom"]')).toBeNull();
});

test("a double-click clears the window", () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });
	drag(2, 12);

	// Act
	click(5);
	click(5);

	// Assert
	expect(columns()).toBe(COUNT);
	expect(onWindowChange).toHaveBeenLastCalledWith(null);
});

test("a single click keeps the window", () => {
	// Arrange
	renderChart();
	drag(2, 12);

	// Act
	click(5);

	// Assert
	expect(columns()).toBe(11);
});

test("Reset zoom shows while zoomed and clears the window", async () => {
	// Arrange
	renderChart();
	expect(screen.queryByRole("button", { name: "Reset zoom" })).toBeNull();
	drag(2, 12);

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Reset zoom" }));

	// Assert
	expect(columns()).toBe(COUNT);
	expect(screen.queryByRole("button", { name: "Reset zoom" })).toBeNull();
});

test("the readout shows the hovered snapshot of a zoomed chart", () => {
	// Arrange
	renderChart();
	drag(10, 19);

	// Act: the zoomed plot's ten columns are 54px each.
	fireEvent.pointerMove(plot(), { clientX: 48 + 54 * 1.5, clientY: 120 });

	// Assert
	const readout = screen.getByRole("status");
	expect(within(readout).getByText("2011-01-01 11:00")).toBeTruthy();
	expect(within(readout).getByText("1,011")).toBeTruthy();
});

test("the strip's handles name the window's first and last snapshots", () => {
	// Act
	renderChart();

	// Assert
	const { start, end } = handles();
	expect(start.getAttribute("aria-valuetext")).toBe("1 Jan 2011, 00:00");
	expect(end.getAttribute("aria-valuetext")).toBe("2 Jan 2011, 23:00");
});

test("arrow keys move a focused handle by a day", async () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });

	// Act
	handles().start.focus();
	await userEvent.keyboard("{ArrowRight}");

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 24, length: 24 });
	expect(handles().start.getAttribute("aria-valuetext")).toBe(
		"2 Jan 2011, 00:00",
	);
	expect(columns()).toBe(24);

	// Act
	handles().end.focus();
	await userEvent.keyboard("{ArrowLeft}");

	// Assert: the end cannot pass the start.
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 24, length: 6 });

	// Act
	handles().start.focus();
	await userEvent.keyboard("{ArrowRight}");

	// Assert: nor the start the end.
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 24, length: 6 });
});

test("dragging the strip's box moves the window", () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });
	drag(2, 11);
	const box = document.querySelector('[data-slot="chart-overview-window"]');
	if (!box) throw new Error("the strip draws its window");

	// Act
	fireEvent.pointerDown(box, { clientX: 100, button: 0 });
	fireEvent.pointerMove(box, { clientX: 100 + 10 * STRIP_SLOT });
	fireEvent.pointerUp(box);

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 12, length: 10 });
});

test("dragging a handle moves that edge of the window", () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });

	// Act
	fireEvent.pointerDown(handles().end, { clientX: WIDTH, button: 0 });
	fireEvent.pointerMove(handles().end, { clientX: WIDTH - 12 * STRIP_SLOT });
	fireEvent.pointerUp(handles().end);

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 0, length: 36 });
});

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
	fireEvent.change(screen.getByLabelText("To"), {
		target: { value: "2011-01-02T11:00" },
	});
	fireEvent.change(screen.getByLabelText("From"), {
		target: { value: "2011-01-01T02:00" },
	});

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

test("a zoomed chart with its popover open has no accessibility violations", async () => {
	// Arrange
	const { container } = renderChart();
	drag(2, 12);
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
});
