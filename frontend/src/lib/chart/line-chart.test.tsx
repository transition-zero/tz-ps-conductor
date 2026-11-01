import { act, fireEvent } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import { drawnLine, strokeColours, stubChartBox } from "#/test/canvas";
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
	const values: ExtendedFloat[] = [1, "NaN", 3, "Infinity", 5, "-Infinity"];

	// Act
	await chart(hourly(6), values);

	// Assert
	const line = drawnLine();
	expect(line).toHaveLength(3);
	for (const { x, y } of line) {
		expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
	}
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

test("the span shown names the zoomed steps, not the padding either side of them", async () => {
	// Arrange
	restoreBox = stubChartBox(WIDTH, 160);
	const labels = hourly(48);

	// Act
	renderWithQuery(
		<LineChart
			labels={labels}
			lines={[{ name: "ES1-solar", values: labels.map(() => 0.2) }]}
			label="p_max_pu of the page"
			initialSteps={24}
		/>,
	);
	await settle();

	// Assert
	expect(
		screen.getByText("Showing 1 Jan 2030 to 1 Jan 2030 · drag to zoom"),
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
