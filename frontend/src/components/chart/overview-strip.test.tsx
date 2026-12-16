import axe from "axe-core";
import { expect, test, vi } from "vitest";
import type { ChartWindow } from "@/components/chart";
import { Chart, type ChartProps } from "@/components/chart";
import { ChartOverviewStrip } from "@/components/chart/overview-strip";
import { ChartStoreContext, createChartStore } from "@/components/chart/store";
import {
	BUCKETS,
	bucketProps,
	CHART,
	COUNT,
	columns,
	DAYS,
	drag,
	HEIGHT,
	handles,
	STRIP_SLOT,
	stubPlotRect,
	WIDTH,
	WIND,
} from "@/components/chart/testing";
import {
	fireEvent,
	renderWithQuery as render,
	screen,
	userEvent,
} from "@/test/render";

function renderChart(props: Partial<ChartProps> = {}) {
	stubPlotRect(WIDTH, HEIGHT);
	return render(<Chart {...CHART} {...props} />);
}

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
	const box = document.querySelector('[data-slot="chart-overview-grab"]');
	if (!box) throw new Error("the strip draws its window");

	// Act
	fireEvent.pointerDown(box, { clientX: 100, button: 0 });
	fireEvent.pointerMove(box, { clientX: 100 + 10 * STRIP_SLOT });
	fireEvent.pointerUp(box, { clientX: 100 + 10 * STRIP_SLOT });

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
	fireEvent.pointerUp(handles().end, { clientX: WIDTH - 12 * STRIP_SLOT });

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 0, length: 36 });
});

test("the strip of a bucketed chart runs over every snapshot", () => {
	// Act
	renderChart(bucketProps(vi.fn()));

	// Assert
	const { end } = handles();
	expect(end.getAttribute("aria-valuemax")).toBe(String(DAYS * 24 - 1));
	expect(end.getAttribute("aria-valuetext")).toBe("3 Jan 2011, 23:00");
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

test("a strip with a minimum of one lets its handles meet", () => {
	// Arrange
	const labels = Array.from(
		{ length: 24 },
		(_, hour) => `2019-01-01T${String(hour).padStart(2, "0")}:00:00`,
	);

	// Act
	render(
		<ChartStoreContext value={createChartStore({ offset: 5, length: 1 })}>
			<ChartOverviewStrip
				labels={labels}
				silhouette={labels.map(() => 0)}
				minLength={1}
			/>
		</ChartStoreContext>,
	);

	// Assert
	const { start, end } = handles();
	expect(start.getAttribute("aria-valuemax")).toBe("5");
	expect(end.getAttribute("aria-valuemin")).toBe("5");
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

test("a strip drag takes the release point", () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });

	// Act
	fireEvent.pointerDown(handles().end, { clientX: WIDTH, button: 0 });
	fireEvent.pointerUp(handles().end, { clientX: WIDTH - 12 * STRIP_SLOT });

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 0, length: 36 });
});

test("the handles reach outward from the box, which keeps a grab area", () => {
	// Act
	renderChart();

	// Assert
	const { start, end } = handles();
	expect(start.className).toContain("end-full");
	expect(end.className).toContain("start-full");
	const grab = document.querySelector('[data-slot="chart-overview-grab"]');
	expect(grab?.className).toContain("min-w-2");
});

test("dragging a handle's painted grip moves its edge", () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });
	const grip = handles().start.querySelector(
		'[data-slot="chart-overview-grip"]',
	);
	if (!grip) throw new Error("the handle paints a grip");

	// Act
	fireEvent.pointerDown(grip, { clientX: 0, button: 0 });
	fireEvent.pointerMove(grip, { clientX: 12 * STRIP_SLOT });
	fireEvent.pointerUp(grip, { clientX: 12 * STRIP_SLOT });

	// Assert
	expect(grip.className).not.toContain("pointer-events-none");
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 12, length: 36 });
});

test("another pointer neither ends nor takes over a strip drag", () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderChart({ onWindowChange });
	const { end } = handles();
	fireEvent.pointerDown(end, { pointerId: 1, clientX: WIDTH, button: 0 });

	// Act
	fireEvent.pointerDown(handles().start, {
		pointerId: 2,
		clientX: 0,
		button: 0,
	});
	fireEvent.pointerUp(end, { pointerId: 2, clientX: WIDTH - 12 * STRIP_SLOT });

	// Assert
	expect(onWindowChange).not.toHaveBeenCalled();

	// Act
	fireEvent.pointerUp(end, { pointerId: 1, clientX: WIDTH - 12 * STRIP_SLOT });

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 0, length: 36 });
});

test("an empty period has no strip", () => {
	// Act
	renderChart({ period: [], silhouette: [] });

	// Assert
	expect(screen.queryAllByRole("slider")).toEqual([]);
});

test("the strip has no accessibility violations", async () => {
	// Act
	const { container } = renderChart();

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
});

test("dragging a handle of a strip with a minimum of one stops a snapshot from the other", () => {
	// Arrange
	const labels = Array.from(
		{ length: 24 },
		(_, hour) => `2019-01-01T${String(hour).padStart(2, "0")}:00:00`,
	);
	const store = createChartStore({ offset: 5, length: 10 });
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
		DOMRect.fromRect({ width: 240, height: 34 }),
	);
	render(
		<ChartStoreContext value={store}>
			<ChartOverviewStrip
				labels={labels}
				silhouette={labels.map(() => 0)}
				minLength={1}
			/>
		</ChartStoreContext>,
	);
	const { end } = handles();

	// Act
	fireEvent.pointerDown(end, { clientX: 150, button: 0, pointerId: 1 });
	fireEvent.pointerMove(end, { clientX: 0, pointerId: 1 });
	fireEvent.pointerUp(end, { clientX: 0, pointerId: 1 });

	// Assert
	expect(store.getState().window).toEqual({ offset: 5, length: 1 });
});
