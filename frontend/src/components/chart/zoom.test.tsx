import axe from "axe-core";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import {
	Chart,
	type ChartProps,
	type ChartWindow,
	type PlotRect,
} from "@/components/chart";
import {
	bucketCentre,
	bucketProps,
	CHART,
	COUNT,
	centre,
	click,
	columns,
	drag,
	HEIGHT,
	HOURS,
	plot,
	SLOT,
	setWindow,
	stubPlotRect,
	WIDTH,
	WIND,
	Y,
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
	// From band 2's left edge to band 9's right edge.
	expect(Number.parseFloat(span?.style.left ?? "")).toBeCloseTo(
		48 + 2.2 * SLOT,
	);
	expect(Number.parseFloat(span?.style.width ?? "")).toBeCloseTo(7.8 * SLOT);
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
	expect(within(readout).getByText("1 Jan 2011, 11:00")).toBeTruthy();
	expect(within(readout).getByText("1,011")).toBeTruthy();
});

test("a drag across daily buckets zooms to every snapshot they hold", () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart(bucketProps(onWindowChange));

	// Act
	drag(1, 2, bucketCentre);

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 24, length: 48 });
	expect(columns()).toBe(2);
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

test("a window inside one bucket keeps that bucket drawn", async () => {
	// Arrange
	renderChart(bucketProps(vi.fn()));
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Act
	setWindow("2011-01-01T06:00", "2011-01-01T11:00");

	// Assert
	expect(columns()).toBe(1);
});

test("a drag over buckets stays inside the current window", async () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart(bucketProps(onWindowChange));
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));
	setWindow("2011-01-01T06:00", "2011-01-03T11:00");
	await userEvent.keyboard("{Escape}");

	// Act
	drag(0, 1, bucketCentre);

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 6, length: 42 });
});

test("the strip has nothing beside it, and Reset zoom shows on the caption row", () => {
	// Arrange
	renderChart({ caption: "Sum of p_set" });
	const row = screen.getByText("Sum of p_set").parentElement as HTMLElement;
	expect(document.querySelector('[data-slot="chart-reset-zoom"]')).toBeNull();

	// Act
	drag(2, 12);

	// Assert
	expect(document.querySelector('[data-slot="chart-reset-zoom"]')).toBeNull();
	expect(screen.getByText("Sum of p_set").parentElement).toBe(row);
	expect(row.className).toContain("h-6");
	expect(within(row).getByRole("button", { name: "Reset zoom" })).toBeTruthy();
});

test("a time chart without a silhouette keeps its caption row in place when zoomed", () => {
	// Arrange
	renderChart({ caption: "Sum of p_set", silhouette: undefined });
	const row = screen.getByText("Sum of p_set").parentElement as HTMLElement;

	// Act
	drag(2, 12);

	// Assert
	expect(screen.getByText("Sum of p_set").parentElement).toBe(row);
	expect(within(row).getByRole("button", { name: "Reset zoom" })).toBeTruthy();
});

test("an inline onPlot that sets state does not loop", () => {
	// Arrange
	stubPlotRect(WIDTH, HEIGHT);

	// Act
	render(<PlotHolder />);

	// Assert
	expect(columns()).toBe(COUNT);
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
	renderChart(bucketProps(onWindowChange));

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

test("the button shows the hours of a window within one day", () => {
	// Arrange
	renderChart();

	// Act
	drag(3, 9);

	// Assert
	const button = screen.getByRole("button", { name: /^Time window/ });
	expect(within(button).getByText("1 Jan 2011, 03:00 – 09:00")).toBeTruthy();
});

test("a drag within one point of a line chart draws the pointer's span", () => {
	// Arrange
	let rect: PlotRect | undefined;
	renderChart({
		type: "line",
		onPlot: (next) => {
			rect = next;
		},
	});
	const step = (rect?.width ?? 0) / (COUNT - 1);
	const at = (rect?.x ?? 0) + 2 * step;

	// Act
	fireEvent.pointerDown(plot(), {
		clientX: at - 0.3 * step,
		clientY: Y,
		button: 0,
	});
	fireEvent.pointerMove(plot(), { clientX: at + 0.3 * step, clientY: Y });

	// Assert
	const span = document.querySelector<HTMLElement>('[data-slot="chart-zoom"]');
	expect(Number.parseFloat(span?.style.width ?? "")).toBeCloseTo(0.6 * step);
});

test("the plot lets a touch scroll the page up and down", () => {
	// Act
	renderChart();

	// Assert
	const layer = plot().closest('[data-slot="chart-zoom-layer"]');
	expect(layer?.className).toContain("touch-pan-y");
	expect(layer?.className).not.toContain("touch-none");
});

test("a second pointer does not take over a press", () => {
	// Arrange
	renderChart();

	// Act
	fireEvent.pointerDown(plot(), {
		pointerId: 1,
		clientX: centre(3),
		clientY: Y,
		button: 0,
	});
	fireEvent.pointerDown(plot(), {
		pointerId: 2,
		clientX: centre(20),
		clientY: Y,
		button: 0,
	});
	fireEvent.pointerUp(plot(), { pointerId: 1, clientX: centre(3), clientY: Y });

	// Assert
	expect(columns()).toBe(COUNT);
});

test("a click after a drag is not the second click of a double-click", () => {
	// Arrange
	renderChart();
	click(5);
	drag(2, 12);

	// Act
	click(5);

	// Assert
	expect(columns()).toBe(11);
});

test("a window past the end of a shorter period is cleared", () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	const { rerender } = renderChart({ onWindowChange });
	drag(24, 40);
	const snapshots = HOURS.snapshots.slice(0, 12);

	// Act
	rerender(
		<Chart
			{...CHART}
			positions={{ kind: "time", snapshots }}
			entries={[{ ...WIND, values: WIND.values.slice(0, 12) }]}
			onWindowChange={onWindowChange}
		/>,
	);

	// Assert
	expect(columns()).toBe(12);
	expect(onWindowChange).toHaveBeenLastCalledWith(null);
});

test("a drag straight down a daily column does not zoom to its day", () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart(bucketProps(onWindowChange));
	const x = bucketCentre(1);

	// Act
	fireEvent.pointerDown(plot(), { clientX: x, clientY: Y, button: 0 });
	fireEvent.pointerMove(plot(), { clientX: x, clientY: Y + 20 });
	fireEvent.pointerUp(plot(), { clientX: x, clientY: Y + 20 });

	// Assert
	expect(onWindowChange).not.toHaveBeenCalled();
	expect(columns()).toBe(3);
});

test("onHover reports the hovered position within the whole period, and null once it clears", async () => {
	// Arrange
	const user = userEvent.setup();
	const onHover = vi.fn<(position: number | null) => void>();
	renderChart({ onHover });
	drag(10, 30);

	// Act
	plot().focus();
	await user.keyboard("{ArrowRight}");

	// Assert
	expect(onHover).toHaveBeenLastCalledWith(11);

	// Act
	await user.keyboard("{Escape}");

	// Assert
	expect(onHover).toHaveBeenLastCalledWith(null);
});

test("a zoomed chart has no accessibility violations", async () => {
	// Arrange
	const { container } = renderChart();

	// Act
	drag(2, 12);

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
});
