import { act, cleanup, fireEvent } from "@testing-library/react";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import { afterEach, expect, test, vi } from "vitest";
import {
	CHAR_WIDTH,
	drawnLabels,
	drawnLine,
	forgetDrawnPaths,
	strokeColours,
	stubChartBox,
} from "#/test/canvas";
import { renderWithQuery, screen, userEvent } from "#/test/render";
import { LineChart } from "./line-chart";

const WIDTH = 600;

let restoreBox = () => {};
afterEach(() => restoreBox());

// uPlot paints in a microtask.
async function settle() {
	await act(async () => {});
}

async function chart(labels: string[], values: ExtendedFloat[]) {
	restoreBox = stubChartBox(WIDTH, 160);
	const { container } = renderWithQuery(
		<LineChart labels={labels} values={values} label="p_max_pu" />,
	);
	await settle();
	const over = container.querySelector<HTMLElement>(".u-over");
	if (over === null) {
		throw new Error("the chart drew no plot area");
	}
	return over;
}

function pointsKept(): number {
	return Number(
		document.querySelector("[data-chart]")?.getAttribute("data-points"),
	);
}

function hourly(count: number): string[] {
	return Array.from({ length: count }, (_, index) =>
		new Date(Date.UTC(2030, 0, 1, index)).toISOString().slice(0, 16),
	);
}

test("a year of hours draws at most two points per pixel and still reaches its spike and dip", async () => {
	// Arrange
	const values: ExtendedFloat[] = Array.from({ length: 8760 }, () => 0.5);
	values[4000] = 1;
	values[6000] = 0;

	// Act
	await chart(hourly(8760), values);

	// Assert
	const line = drawnLine();
	const ys = line.map((point) => point.y);
	expect(pointsKept()).toBeLessThanOrEqual(2 * WIDTH);
	expect(pointsKept()).toBeGreaterThan(WIDTH / 2);
	expect(line.length).toBeGreaterThan(WIDTH / 2);
	expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(50);
});

test("hovering a date axis shows the timestep and its value", async () => {
	// Arrange
	const labels = hourly(48);
	const values: ExtendedFloat[] = labels.map((_, index) => index / 100);
	const over = await chart(labels, values);

	// Act
	fireEvent.mouseMove(over, { clientX: WIDTH / 2, clientY: 40 });
	await settle();

	// Assert
	expect(screen.getByText(/2030-01-02T/)).toBeInTheDocument();
});

test("a non-date axis draws by position and names the label on hover", async () => {
	// Arrange
	const labels = ["low", "mid", "high", "top"];
	const over = await chart(labels, [1, 2, 3, 4]);

	// Act
	fireEvent.mouseMove(over, { clientX: WIDTH, clientY: 40 });
	await settle();

	// Assert
	expect(screen.getByText("top")).toBeInTheDocument();
	expect(screen.getByText("4")).toBeInTheDocument();
});

test('"NaN" and the infinities are left out of the line', async () => {
	// Arrange
	const values: ExtendedFloat[] = [
		1.5,
		"NaN",
		3.5,
		"Infinity",
		5.5,
		"-Infinity",
	];

	// Act
	await chart(hourly(6), values);

	// Assert
	const line = drawnLine();
	expect(line).toHaveLength(3);
	for (const { x, y } of line) {
		expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
	}
});

test("a click on the plot names the step under the pointer, and a drag names none", async () => {
	// Arrange
	restoreBox = stubChartBox(WIDTH, 160);
	const onStepClick = vi.fn();
	const { container } = renderWithQuery(
		<LineChart
			labels={["low", "mid", "high", "top"]}
			values={[1, 2, 3, 4]}
			label="p_max_pu"
			onStepClick={onStepClick}
		/>,
	);
	await settle();
	const over = container.querySelector<HTMLElement>(".u-over") as HTMLElement;

	// Act
	fireEvent.mouseMove(over, { clientX: 300, clientY: 40 });
	fireEvent.mouseDown(over, { clientX: 300, clientY: 40 });
	fireEvent.mouseUp(document, { clientX: 300, clientY: 40 });
	fireEvent.click(over, { clientX: 300, clientY: 40 });
	fireEvent.mouseDown(over, { clientX: 100, clientY: 50 });
	fireEvent.mouseMove(over, { clientX: 160, clientY: 50, movementX: 60 });
	fireEvent.mouseUp(document, { clientX: 160, clientY: 50 });
	fireEvent.click(over, { clientX: 160, clientY: 50 });
	await settle();

	// Assert
	expect(onStepClick.mock.calls).toEqual([[2]]);
});

test("a click with no pointer move before it names the step it lands on", async () => {
	// Arrange
	restoreBox = stubChartBox(WIDTH, 160);
	const onStepClick = vi.fn();
	const { container } = renderWithQuery(
		<LineChart
			labels={["low", "mid", "high", "top"]}
			values={[1, 2, 3, 4]}
			label="p_max_pu"
			onStepClick={onStepClick}
		/>,
	);
	await settle();
	const over = container.querySelector<HTMLElement>(".u-over") as HTMLElement;

	// Act
	fireEvent.mouseDown(over, { clientX: 300, clientY: 40 });
	fireEvent.mouseUp(document, { clientX: 300, clientY: 40 });
	fireEvent.click(over, { clientX: 300, clientY: 40 });
	await settle();

	// Assert
	expect(onStepClick.mock.calls).toEqual([[2]]);
});

test("a click whose pointer moved a pixel still names its step", async () => {
	// Arrange
	restoreBox = stubChartBox(WIDTH, 160);
	const onStepClick = vi.fn();
	const { container } = renderWithQuery(
		<LineChart
			labels={["low", "mid", "high", "top"]}
			values={[1, 2, 3, 4]}
			label="p_max_pu"
			onStepClick={onStepClick}
		/>,
	);
	await settle();
	const over = container.querySelector<HTMLElement>(".u-over") as HTMLElement;

	// Act
	fireEvent.mouseDown(over, { clientX: 300, clientY: 40 });
	fireEvent.mouseMove(over, { clientX: 301, clientY: 40, movementX: 1 });
	fireEvent.mouseUp(document, { clientX: 301, clientY: 40 });
	fireEvent.click(over, { clientX: 301, clientY: 40 });
	await settle();

	// Assert
	expect(onStepClick.mock.calls).toEqual([[2]]);
});

test("dragging across the plot zooms to that range and Reset zoom restores the whole series", async () => {
	// Arrange
	const user = userEvent.setup();
	const labels = hourly(100);
	const over = await chart(
		labels,
		labels.map((_, index) => index),
	);
	const whole = pointsKept();

	// Act
	fireEvent.mouseDown(over, { clientX: 100, clientY: 50 });
	fireEvent.mouseMove(over, { clientX: 160, clientY: 50, movementX: 60 });
	fireEvent.mouseUp(document, { clientX: 160, clientY: 50 });
	await settle();
	const zoomed = pointsKept();
	await user.click(screen.getByRole("button", { name: "Reset zoom" }));
	await settle();

	// Assert
	expect(zoomed).toBeGreaterThan(0);
	expect(zoomed).toBeLessThan(whole / 2);
	expect(pointsKept()).toBe(whole);
	expect(screen.queryByRole("button", { name: "Reset zoom" })).toBeNull();
});

test("the tooltip hides while a zoom is dragged, so it cannot cover the drag box", async () => {
	// Arrange
	const labels = hourly(100);
	const over = await chart(
		labels,
		labels.map((_, index) => index),
	);
	fireEvent.mouseMove(over, { clientX: 100, clientY: 50 });
	await settle();
	expect(screen.getByRole("tooltip")).toBeInTheDocument();

	// Act
	fireEvent.mouseDown(over, { clientX: 100, clientY: 50 });
	fireEvent.mouseMove(over, { clientX: 130, clientY: 50, movementX: 30 });
	await settle();

	// Assert
	expect(screen.queryByRole("tooltip")).toBeNull();
});

test("the line takes its colour from the theme's chart token and follows a change of theme", async () => {
	// Arrange
	const style = document.createElement("style");
	style.textContent = ":root{--chart-2:rgb(1,2,3)} .dark{--chart-2:rgb(4,5,6)}";
	document.head.append(style);
	await chart(hourly(5), [1, 2, 3, 4, 5]);
	const light = strokeColours();

	// Act
	await act(async () => {
		document.documentElement.classList.add("dark");
	});
	await settle();

	// Assert
	style.remove();
	expect(light).toContain("rgb(1,2,3)");
	expect(strokeColours()).toContain("rgb(4,5,6)");
});

test("zooming refits the y range to the points inside the window", async () => {
	// Arrange
	restoreBox = stubChartBox(WIDTH, 160);
	const labels = hourly(100);
	const xs = labels.map((label) => Date.parse(`${label}Z`) / 1000);
	const ys = labels.map((_, index) => (index < 50 ? 1 + (index % 2) : 1000));
	const { container } = renderWithQuery(
		<LineChart
			labels={labels}
			values={ys}
			points={{ xs, ys }}
			label="p_max_pu"
		/>,
	);
	await settle();
	const element = container.querySelector<HTMLElement>("[data-chart]");
	const over = container.querySelector<HTMLElement>(".u-over") as HTMLElement;
	const top = () => Number(String(element?.dataset.yRange).split(",")[1]);
	const whole = top();

	// Act
	fireEvent.mouseDown(over, { clientX: 100, clientY: 50 });
	fireEvent.mouseMove(over, { clientX: 160, clientY: 50, movementX: 60 });
	fireEvent.mouseUp(document, { clientX: 160, clientY: 50 });
	await settle();

	// Assert
	expect(whole).toBeGreaterThan(900);
	expect(top()).toBeLessThan(10);
});

async function lines(
	labels: string[],
	shown: { name: string; values: ExtendedFloat[] }[],
) {
	restoreBox = stubChartBox(WIDTH, 160);
	const { container } = renderWithQuery(
		<LineChart labels={labels} lines={shown} label="p_max_pu of the page" />,
	);
	await settle();
	const over = container.querySelector<HTMLElement>(".u-over");
	if (over === null) {
		throw new Error("the chart drew no plot area");
	}
	return over;
}

test("several lines each take their own series colour, and the legend names them and the span shown", async () => {
	// Arrange
	const style = document.createElement("style");
	style.textContent =
		":root{--chart-series-1:rgb(10,0,0);--chart-series-2:rgb(20,0,0)}";
	document.head.append(style);
	const labels = hourly(48);

	// Act
	await lines(labels, [
		{ name: "ES1-solar", values: labels.map(() => 0.2) },
		{ name: "ES1-wind", values: labels.map(() => 0.7) },
	]);

	// Assert
	style.remove();
	expect(strokeColours()).toEqual(
		expect.arrayContaining(["rgb(10,0,0)", "rgb(20,0,0)"]),
	);
	const legend = screen.getByRole("list", { name: "Lines" });
	expect(legend).toHaveTextContent("ES1-solar");
	expect(legend).toHaveTextContent("ES1-wind");
	expect(
		screen.getByText("Showing 1 Jan 2030 to 2 Jan 2030 · drag to zoom"),
	).toBeInTheDocument();
});

test("hovering several lines lists each line's value at the timestep", async () => {
	// Arrange
	const labels = hourly(4);
	const over = await lines(labels, [
		{ name: "ES1-solar", values: [0.1, 0.2, 0.3, 0.4] },
		{ name: "ES1-wind", values: [0.5, 0.6, 0.7, 0.8] },
	]);

	// Act
	fireEvent.mouseMove(over, { clientX: WIDTH, clientY: 40 });
	await settle();

	// Assert
	const tip = screen.getByRole("tooltip");
	expect(tip).toHaveTextContent("2030-01-01T03:00");
	expect(tip).toHaveTextContent("ES1-solar0.4");
	expect(tip).toHaveTextContent("ES1-wind0.8");
});

test("opens on the whole series, its span naming the steps and not the padding past them", async () => {
	// Arrange
	restoreBox = stubChartBox(WIDTH, 160);
	const labels = hourly(48);

	// Act
	renderWithQuery(
		<LineChart
			labels={labels}
			lines={[{ name: "ES1-solar", values: labels.map(() => 0.2) }]}
			label="p_max_pu of the page"
		/>,
	);
	await settle();

	// Assert
	expect(
		screen.getByText("Showing 1 Jan 2030 to 2 Jan 2030 · drag to zoom"),
	).toBeInTheDocument();
});

test("the span shown reads date-only labels as UTC whatever the browser's zone", async () => {
	// Arrange
	const zone = process.env.TZ;
	process.env.TZ = "America/Los_Angeles";
	restoreBox = stubChartBox(WIDTH, 160);
	const labels = ["2030-01-01", "2030-01-02", "2030-01-03"];

	// Act
	try {
		renderWithQuery(
			<LineChart
				labels={labels}
				lines={[{ name: "ES1-solar", values: [0.1, 0.2, 0.3] }]}
				label="p_max_pu of the page"
			/>,
		);
		await settle();
	} finally {
		if (zone === undefined) {
			delete process.env.TZ;
		} else {
			process.env.TZ = zone;
		}
	}

	// Assert
	expect(
		screen.getByText("Showing 1 Jan 2030 to 3 Jan 2030 · drag to zoom"),
	).toBeInTheDocument();
});

type Highlight = { from: number; to: number } | undefined;

async function highlighted(count: number, highlight: Highlight) {
	restoreBox = stubChartBox(WIDTH, 160);
	const labels = hourly(count);
	const values = labels.map((_, index) => index);
	const view = renderWithQuery(
		<LineChart
			labels={labels}
			values={values}
			label="p_max_pu"
			highlight={highlight}
		/>,
	);
	await settle();
	const element = view.container.querySelector<HTMLElement>(
		"[data-chart]",
	) as HTMLElement;
	const over = view.container.querySelector<HTMLElement>(
		".u-over",
	) as HTMLElement;
	const band = () => element.querySelector<HTMLElement>("[data-band-box]");
	const show = async (next: Highlight) => {
		view.rerender(
			<LineChart
				labels={labels}
				values={values}
				label="p_max_pu"
				highlight={next}
			/>,
		);
		await settle();
	};
	const seconds = (index: number) => Date.parse(`${labels[index]}Z`) / 1000;
	return { element, over, band, show, seconds };
}

async function dragZoom(over: HTMLElement) {
	fireEvent.mouseDown(over, { clientX: 100, clientY: 50 });
	fireEvent.mouseMove(over, { clientX: 160, clientY: 50, movementX: 60 });
	fireEvent.mouseUp(document, { clientX: 160, clientY: 50 });
	await settle();
}

test("a highlighted range of steps is drawn as a band from its first step to the step after its last", async () => {
	// Act
	const { element, band, seconds } = await highlighted(100, {
		from: 10,
		to: 19,
	});

	// Assert
	expect(element.dataset.band).toBe(`${seconds(10)},${seconds(20)}`);
	expect(band()).not.toBeNull();
});

test("a one-step highlight is a band one step wide", async () => {
	// Act
	const { element, seconds } = await highlighted(100, { from: 5, to: 5 });

	// Assert
	expect(element.dataset.band).toBe(`${seconds(5)},${seconds(6)}`);
});

test("a highlight that ends on the last step is a band as wide as its steps", async () => {
	// Act
	const { element, seconds } = await highlighted(100, { from: 98, to: 99 });

	// Assert
	expect(element.dataset.band).toBe(`${seconds(98)},${seconds(99) + 3600}`);
});

test("a highlight that ends on the last step is drawn to the plot's right edge", async () => {
	// Arrange
	const { over, band } = await highlighted(100, { from: 98, to: 99 });
	const plotWidth = Number.parseFloat(over.style.width);

	// Act
	const box = band() as HTMLElement;
	const left = Number.parseFloat(box.style.left);
	const width = Number.parseFloat(box.style.width);

	// Assert
	expect(left / plotWidth).toBeCloseTo(0.98, 2);
	expect(left + width).toBeCloseTo(plotWidth, 0);
});

test("the band of only the last step starts a step after the band that also covers the step before it", async () => {
	// Arrange
	const { over, band, show } = await highlighted(100, { from: 98, to: 99 });
	const plotWidth = Number.parseFloat(over.style.width);
	const both = band() as HTMLElement;
	const bothLeft = Number.parseFloat(both.style.left);

	// Act
	await show({ from: 99, to: 99 });
	const box = band() as HTMLElement;
	const left = Number.parseFloat(box.style.left);
	const width = Number.parseFloat(box.style.width);

	// Assert
	expect(left - bothLeft).toBeCloseTo(plotWidth / 100, 0);
	expect(left + width).toBeCloseTo(plotWidth, 0);
});

test("removing the highlight removes the band", async () => {
	// Arrange
	const { element, band, show } = await highlighted(100, { from: 10, to: 19 });

	// Act
	await show(undefined);

	// Assert
	expect(element.dataset.band).toBeUndefined();
	expect(band()).toBeNull();
});

test("a band follows a highlight that changes without resetting the zoom", async () => {
	// Arrange
	const { element, over, show, seconds } = await highlighted(100, {
		from: 10,
		to: 19,
	});
	await dragZoom(over);

	// Act
	await show({ from: 30, to: 31 });

	// Assert
	expect(element.dataset.band).toBe(`${seconds(30)},${seconds(32)}`);
	expect(screen.getByRole("button", { name: "Reset zoom" })).toBeVisible();
});

test("zooming keeps the band on the same steps, wider on the screen", async () => {
	// Arrange
	const { element, over, band } = await highlighted(100, { from: 10, to: 19 });
	const before = element.dataset.band;
	const wide = (box: HTMLElement | null) =>
		Number.parseFloat(box?.style.width ?? "0");
	const whole = wide(band());

	// Act
	await dragZoom(over);

	// Assert
	expect(element.dataset.band).toBe(before);
	expect(whole).toBeGreaterThan(0);
	expect(wide(band())).toBeGreaterThan(whole);
});

test("the band takes its tint from the theme's muted token and follows a change of theme", async () => {
	// Arrange
	const style = document.createElement("style");
	style.textContent =
		":root{--muted-foreground:rgb(1,2,3)} .dark{--muted-foreground:rgb(4,5,6)}";
	document.head.append(style);
	const { band } = await highlighted(10, { from: 2, to: 3 });
	const light = band()?.style.background;

	// Act
	await act(async () => {
		document.documentElement.classList.add("dark");
	});
	await settle();

	// Assert
	const dark = band()?.style.background;
	const opacity = band()?.style.opacity;
	style.remove();
	expect(light).toBe("rgb(1, 2, 3)");
	expect(dark).toBe("rgb(4, 5, 6)");
	expect(opacity).toBe("0.12");
});

test("the y axis is as wide as its widest label, so a six-figure value keeps its leading digits", async () => {
	// Arrange
	const labels = hourly(48);
	const values: ExtendedFloat[] = labels.map((_, index) => index * 250_000);

	// Act
	const over = await chart(labels, values);

	// Assert
	const widest = Math.max(
		...drawnLabels()
			.filter((text) => /^[\d,]{6,}$/.test(text))
			.map((text) => text.length * CHAR_WIDTH),
	);
	expect(widest).toBeGreaterThan(0);
	expect(Number.parseFloat(over.style.left)).toBeGreaterThanOrEqual(widest);
});

test("an integer series is drawn as steps, where a fractional one is drawn as slopes", async () => {
	// Arrange
	const status: ExtendedFloat[] = [0, 0, 1, 1, 0, 1];
	const level: ExtendedFloat[] = [0, 0.5, 1, 0.5, 0, 1];
	const slopes = (line: { x: number; y: number }[]) =>
		line.slice(1).filter((point, index) => {
			const before = line[index] as { x: number; y: number };
			return point.x !== before.x && point.y !== before.y;
		}).length;

	// Act
	await chart(hourly(6), status);
	const stepped = slopes(drawnLine());
	forgetDrawnPaths();
	cleanup();
	await chart(hourly(6), level);
	const sloped = slopes(drawnLine());

	// Assert
	expect(stepped).toBe(0);
	expect(sloped).toBeGreaterThan(0);
});

test("the x ticks fall no closer than the timestep, so hourly data has no 15-minute ticks", async () => {
	// Arrange
	const labels = hourly(4);

	// Act
	await chart(labels, [1, 2, 3, 4]);

	// Assert
	const hours = drawnLabels().filter((text) => /\d\d:\d\d$/.test(text));
	expect(hours.length).toBeGreaterThan(0);
	for (const text of hours) {
		expect(text).toMatch(/:00$/);
	}
});

test("ticks under a minute apart carry their seconds", async () => {
	// Arrange
	const labels = Array.from(
		{ length: 30 },
		(_, second) => `2030-01-01T12:34:${String(second).padStart(2, "0")}`,
	);

	// Act
	await chart(
		labels,
		labels.map((_, index) => index),
	);

	// Assert
	expect(
		drawnLabels().filter((text) => /^\d\d:\d\d:\d\d$/.test(text)),
	).not.toEqual([]);
});

test("the x axis labels dates and times in simplified ISO, never US order or a 12-hour clock", async () => {
	// Arrange
	const labels = hourly(72);

	// Act
	await chart(
		labels,
		labels.map((_, index) => index),
	);

	// Assert
	const drawn = drawnLabels();
	expect(drawn.some((text) => /^2030-01-0\d/.test(text))).toBe(true);
	expect(drawn.filter((text) => /[ap]m$|^\d{1,2}\/\d{1,2}/.test(text))).toEqual(
		[],
	);
});

test("a stepped line's last segment is one step wide", async () => {
	// Arrange
	const status: ExtendedFloat[] = [0, 0, 1, 1, 0, 1];

	// Act
	await chart(hourly(6), status);

	// Assert
	const line = drawnLine();
	const xs = line.map((point) => point.x);
	const end = Math.max(...xs);
	const step = (end - Math.min(...xs)) / 6;
	const lastEdge = Math.max(
		...line
			.slice(1)
			.filter((point, index) => {
				const before = line[index] as { x: number; y: number };
				return point.x === before.x && point.y !== before.y;
			})
			.map((point) => point.x),
	);
	expect(end - lastEdge).toBeCloseTo(step, 0);
});

test("a sloped line's x range reaches one step past its last timestep", async () => {
	// Arrange
	const level: ExtendedFloat[] = [0, 0.5, 1, 0.5, 0, 0.25];

	// Act
	const over = await chart(hourly(6), level);

	// Assert
	const xs = drawnLine().map((point) => point.x);
	const plotWidth = Number.parseFloat(over.style.width);
	expect(plotWidth).toBeGreaterThan(0);
	expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo((plotWidth * 5) / 6, 0);
});

test("hovering the step past the last timestep reads the last value", async () => {
	// Arrange
	const status: ExtendedFloat[] = [0, 0, 1, 1, 0, 7];
	const over = await chart(hourly(6), status);

	// Act
	fireEvent.mouseMove(over, { clientX: WIDTH - 1, clientY: 40 });
	await settle();

	// Assert
	expect(screen.getByText("7")).toBeInTheDocument();
});

test("a reduced series that ends between its extremes still reads its last value one step past the end", async () => {
	// Arrange
	const status: ExtendedFloat[] = Array.from({ length: 6000 }, () => 5);
	status[5990] = 9;
	status[5991] = 0;
	status[5999] = 7;
	const over = await chart(hourly(6000), status);

	// Act
	fireEvent.mouseMove(over, { clientX: WIDTH - 1, clientY: 40 });
	await settle();

	// Assert
	expect(screen.getByText("7")).toBeInTheDocument();
});

test("a date axis leaves room right of the plot for half its last label, so a label on the end is not cut", async () => {
	// Arrange
	const labels = Array.from({ length: 2920 }, (_, index) =>
		new Date(Date.UTC(2011, 0, 1, index * 3)).toISOString().slice(0, 16),
	);

	// Act
	const over = await chart(
		labels,
		labels.map((_, index) => index % 7),
	);

	// Assert
	const right =
		WIDTH -
		Number.parseFloat(over.style.left) -
		Number.parseFloat(over.style.width);
	expect(drawnLabels()).toContain("2012-01-01");
	expect(right).toBeGreaterThanOrEqual(("2012-01-01".length * CHAR_WIDTH) / 2);
});
