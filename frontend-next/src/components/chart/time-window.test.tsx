import axe from "axe-core";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import {
	Chart,
	type ChartEntry,
	type ChartProps,
	type ChartWindow,
	type PlotRect,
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

// Inside the plot, which runs from 24px to 250px down.
const Y = 120;

function drag(from: number, to: number, at = centre) {
	fireEvent.pointerDown(plot(), { clientX: at(from), clientY: Y, button: 0 });
	fireEvent.pointerMove(plot(), { clientX: at(to), clientY: Y });
	fireEvent.pointerUp(plot(), { clientX: at(to), clientY: Y });
}

function click(position: number) {
	fireEvent.pointerDown(plot(), {
		clientX: centre(position),
		clientY: Y,
		button: 0,
	});
	fireEvent.pointerUp(plot(), { clientX: centre(position), clientY: Y });
}

function setDate(label: string, value: string) {
	const input = screen.getByLabelText(label);
	fireEvent.change(input, { target: { value } });
	fireEvent.blur(input);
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
	fireEvent.pointerDown(plot(), { clientX: centre(2), clientY: Y, button: 0 });
	fireEvent.pointerMove(plot(), { clientX: centre(9), clientY: Y });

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

const DAYS = 3;
const PERIOD = HOURS.snapshots
	.concat(
		Array.from({ length: 24 }, (_, hour) => ({
			index: 48 + hour,
			label: `2011-01-03 ${String(hour).padStart(2, "0")}:00`,
		})),
	)
	.map(({ label }) => label);
const BUCKETS = {
	kind: "time",
	snapshots: [0, 24, 48].map((index) => ({
		index,
		label: `2011-01-0${1 + index / 24}`,
	})),
} as const;
// Three columns of 180px each.
const bucketCentre = (position: number) => 48 + 180 * (position + 0.5);

function renderBuckets(onWindowChange: (window: ChartWindow | null) => void) {
	renderChart({
		positions: BUCKETS,
		period: PERIOD,
		entries: [{ ...WIND, values: [1, 2, 3], negative: [0, 0, 0] }],
		silhouette: PERIOD.map((_, index) => index),
		onWindowChange,
	});
}

test("a drag across daily buckets zooms to every snapshot they hold", () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderBuckets(onWindowChange);

	// Act
	drag(1, 2, bucketCentre);

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 24, length: 48 });
	expect(columns()).toBe(2);
});

test("the strip of a bucketed chart runs over every snapshot", () => {
	// Act
	renderBuckets(vi.fn());

	// Assert
	const { end } = handles();
	expect(end.getAttribute("aria-valuemax")).toBe(String(DAYS * 24 - 1));
	expect(end.getAttribute("aria-valuetext")).toBe("3 Jan 2011, 23:00");
});

test("a drag on a line chart zooms to the points it covers", () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	let rect: PlotRect | undefined;
	renderChart({
		type: "line",
		onWindowChange,
		onPlot: (next) => {
			rect = next;
		},
	});
	// Just short of each point, which still reads as that point.
	const at = (position: number) =>
		(rect?.x ?? 0) + ((rect?.width ?? 0) * (position - 0.4)) / (COUNT - 1);

	// Act
	drag(2, 9, at);

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 2, length: 8 });
});

test("a drag that starts below the plot does not zoom", () => {
	// Arrange
	renderChart();

	// Act: along the time axis's labels.
	fireEvent.pointerDown(plot(), {
		clientX: centre(2),
		clientY: 265,
		button: 0,
	});
	fireEvent.pointerMove(plot(), { clientX: centre(20), clientY: 265 });
	fireEvent.pointerUp(plot(), { clientX: centre(20), clientY: 265 });

	// Assert
	expect(columns()).toBe(COUNT);
});

test("two quick clicks apart keep the window", () => {
	// Arrange
	renderChart();
	drag(2, 12);

	// Act
	click(4);
	click(9);

	// Assert
	expect(columns()).toBe(11);
});

test("a cancelled drag draws nothing and does not zoom", () => {
	// Arrange
	renderChart();
	fireEvent.pointerDown(plot(), { clientX: centre(2), clientY: Y, button: 0 });
	fireEvent.pointerMove(plot(), { clientX: centre(12), clientY: Y });

	// Act
	fireEvent.pointerCancel(plot());
	fireEvent.pointerUp(plot(), { clientX: centre(12), clientY: Y });

	// Assert
	expect(document.querySelector('[data-slot="chart-zoom"]')).toBeNull();
	expect(columns()).toBe(COUNT);
});

test("a cancelled strip drag stops moving the window", () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });
	fireEvent.pointerDown(handles().end, { clientX: WIDTH, button: 0 });

	// Act
	fireEvent.pointerCancel(handles().end);
	fireEvent.pointerMove(handles().end, { clientX: WIDTH - 12 * STRIP_SLOT });

	// Assert
	expect(onWindowChange).not.toHaveBeenCalled();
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

test("a silhouette below zero still draws", () => {
	// Act
	renderChart({ silhouette: WIND.values.map((value) => -value) });

	// Assert
	const path = document
		.querySelector('[data-slot="chart-overview"] path')
		?.getAttribute("d");
	const heights = [...(path ?? "").matchAll(/L[\d.]+,(-?[\d.]+)/g)].map(
		([, y]) => Number(y),
	);
	expect(new Set(heights).size).toBeGreaterThan(2);
	expect(heights.every((y) => y >= 0 && y <= 1)).toBe(true);
});

test("the handles' bounds keep six snapshots between them", () => {
	// Act
	renderChart();

	// Assert
	const { start, end } = handles();
	expect(start.getAttribute("aria-valuemax")).toBe(String(COUNT - 6));
	expect(end.getAttribute("aria-valuemin")).toBe("5");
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

test("a window inside one bucket keeps that bucket drawn", async () => {
	// Arrange
	renderBuckets(vi.fn());
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Act
	setDate("To", "2011-01-01T11:00");
	setDate("From", "2011-01-01T06:00");

	// Assert
	expect(columns()).toBe(1);
});

test("a drag over buckets stays inside the current window", async () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderBuckets(onWindowChange);
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));
	setDate("From", "2011-01-01T06:00");
	setDate("To", "2011-01-03T11:00");
	await userEvent.keyboard("{Escape}");

	// Act
	drag(0, 1, bucketCentre);

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 6, length: 42 });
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

test("Reset zoom has a slot beside the strip before it shows", () => {
	// Arrange
	renderChart();
	const slot = document.querySelector('[data-slot="chart-reset-zoom"]');

	// Act
	drag(2, 12);

	// Assert
	expect(slot).not.toBeNull();
	expect(document.querySelector('[data-slot="chart-reset-zoom"]')).toBe(slot);
	expect(
		within(slot as HTMLElement).getByRole("button", { name: "Reset zoom" }),
	).toBeTruthy();
});

test("a silhouette with fewer values than snapshots spans the whole strip", () => {
	// Act
	renderChart({ silhouette: [1, 3, 2, 4] });

	// Assert
	const path = document
		.querySelector('[data-slot="chart-overview"] path')
		?.getAttribute("d");
	const xs = [...(path ?? "").matchAll(/L([\d.]+),/g)].map(([, x]) =>
		Number(x),
	);
	expect(Math.max(...xs)).toBe(COUNT);
	expect(xs[0]).toBe(COUNT / 8);
});

function PlotHolder() {
	const [, setPlot] = useState<PlotRect>();
	return (
		<Chart
			type="column"
			title="Dispatch"
			entries={[WIND]}
			positions={HOURS}
			unit="MW"
			width={WIDTH}
			height={HEIGHT}
			onPlot={(rect) => setPlot({ ...rect })}
		/>
	);
}

test("an inline onPlot that sets state does not loop", () => {
	// Arrange
	stubPlotRect(WIDTH, HEIGHT);

	// Act
	render(<PlotHolder />);

	// Assert
	expect(columns()).toBe(COUNT);
});

test("without the period, bucketed positions still span every snapshot", () => {
	// Act
	renderChart({
		positions: BUCKETS,
		entries: [{ ...WIND, values: [1, 2, 3], negative: [0, 0, 0] }],
		silhouette: [1, 2, 3],
	});

	// Assert
	expect(handles().end.getAttribute("aria-valuemax")).toBe("48");
});

test("a second click away vertically does not reset", () => {
	// Arrange
	renderChart();
	drag(2, 12);

	// Act
	click(5);
	fireEvent.pointerDown(plot(), { clientX: centre(5), clientY: 60, button: 0 });
	fireEvent.pointerUp(plot(), { clientX: centre(5), clientY: 60 });

	// Assert
	expect(columns()).toBe(11);
});

test("the handles take up, down, Home and End", async () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });
	handles().start.focus();

	// Act
	await userEvent.keyboard("{ArrowUp}");

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 24, length: 24 });

	// Act
	await userEvent.keyboard("{End}");

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 42, length: 6 });

	// Act
	await userEvent.keyboard("{ArrowDown}{Home}");

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith(null);
});

test("a drag ends where the pointer is released", () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });

	// Act
	fireEvent.pointerDown(plot(), { clientX: centre(2), clientY: Y, button: 0 });
	fireEvent.pointerMove(plot(), { clientX: centre(6), clientY: Y });
	fireEvent.pointerUp(plot(), { clientX: centre(7), clientY: Y });

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 2, length: 6 });
});

test("a double-click that wobbles across a position still resets", () => {
	// Arrange
	renderChart();
	drag(2, 12);
	// One pixel either side of the edge between the zoomed plot's first two columns.
	const edge = 48 + 540 / 11;

	// Act
	for (const _click of [1, 2]) {
		fireEvent.pointerDown(plot(), {
			clientX: edge - 0.5,
			clientY: Y,
			button: 0,
		});
		fireEvent.pointerMove(plot(), { clientX: edge + 0.5, clientY: Y });
		fireEvent.pointerUp(plot(), { clientX: edge + 0.5, clientY: Y });
	}

	// Assert
	expect(columns()).toBe(COUNT);
});

test("a drag inside one daily column zooms to that day", () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderBuckets(onWindowChange);

	// Act
	fireEvent.pointerDown(plot(), {
		clientX: bucketCentre(1) - 40,
		clientY: Y,
		button: 0,
	});
	fireEvent.pointerMove(plot(), { clientX: bucketCentre(1) + 40, clientY: Y });
	fireEvent.pointerUp(plot(), { clientX: bucketCentre(1) + 40, clientY: Y });

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 24, length: 24 });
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
