import axe from "axe-core";
import { expect, test, vi } from "vitest";
import { setDate, stubPlotRect } from "@/components/chart/testing";
import {
	SeriesChart,
	type SeriesChartProps,
} from "@/features/series/series-chart";
import {
	renderWithQuery as render,
	screen,
	userEvent,
	within,
} from "@/test/render";

const HOUR = 3_600_000;

function hours(count: number, from = "2019-01-01T00:00:00Z") {
	const start = Date.parse(from);
	return Array.from({ length: count }, (_, index) =>
		new Date(start + index * HOUR).toISOString().slice(0, 16).replace("T", " "),
	);
}

const YEAR = hours(8760);
const WEEK = hours(168);
const DRAFT = "var(--brand)";
const EDITED = "var(--warning)";
const SAVED = "var(--foreground-faint)";

function renderSeries(props: Partial<SeriesChartProps> = {}) {
	stubPlotRect(props.width ?? 600, 280);
	return render(
		<SeriesChart
			title="p_max_pu of Z1_1 wind"
			unit="p.u."
			labels={WEEK}
			series={[{ label: "Z1_1 wind", saved: WEEK.map(() => 0.5) }]}
			width={600}
			height={280}
			{...props}
		/>,
	);
}

function plot() {
	return screen.getByRole("img", { name: "p_max_pu of Z1_1 wind" });
}

const linesOf = (colour: string) => [
	...plot().querySelectorAll(`path[stroke="${colour}"]`),
];
const bandOf = (colour: string) =>
	plot().querySelector(`path[fill="${colour}"]`);
const pointsIn = (path: Element | null | undefined) =>
	((path?.getAttribute("d") ?? "").match(/-?\d+(\.\d+)?/g) ?? []).length / 2;
const ticks = () =>
	[...plot().querySelectorAll("text")].map((text) => text.textContent);

test("8,760 hours on a plot about 540 pixels wide draw one bucket a day, each with its minimum and maximum", () => {
	// Act
	renderSeries({
		labels: YEAR,
		series: [{ label: "Z1_1 wind", saved: YEAR.map((_, hour) => hour % 24) }],
	});

	// Assert
	const [line] = linesOf(DRAFT);
	expect(pointsIn(line)).toBe(365);
	expect(pointsIn(bandOf(DRAFT))).toBe(2 * 365);
	expect(ticks()).toEqual(expect.arrayContaining(["0", "25"]));
});

test("8,760 hours on a narrower plot draw one bucket a week", () => {
	// Act
	renderSeries({
		labels: YEAR,
		series: [{ label: "Z1_1 wind", saved: YEAR.map(() => 0.5) }],
		width: 300,
	});

	// Assert
	expect(pointsIn(linesOf(DRAFT)[0])).toBe(53);
});

test("a one-hour spike and a one-hour dip show in the band", () => {
	// Act
	renderSeries({
		labels: YEAR,
		series: [
			{
				label: "Z1_1 wind",
				saved: YEAR.map((_, hour) =>
					hour === 1000 ? 1000 : hour === 5000 ? -500 : 10,
				),
			},
		],
	});

	// Assert
	expect(ticks()).toEqual(expect.arrayContaining(["1k", "-500"]));
});

test("labels that are not dates still draw no more points than the plot is wide", () => {
	// Act
	renderSeries({
		labels: YEAR.map((_, index) => String(index)),
		series: [{ label: "Z1_1 wind", saved: YEAR.map((_, hour) => hour % 7) }],
	});

	// Assert
	const points = pointsIn(linesOf(DRAFT)[0]);
	expect(points).toBeGreaterThan(100);
	expect(points).toBeLessThanOrEqual(540);
	expect(bandOf(DRAFT)).not.toBeNull();
});

test("a week of hours draws each hour, with no band", () => {
	// Act
	renderSeries();

	// Assert
	expect(pointsIn(linesOf(DRAFT)[0])).toBe(168);
	expect(bandOf(DRAFT)).toBeNull();
});

test("zooming a year to a week draws each hour of it", async () => {
	// Arrange
	renderSeries({
		labels: YEAR,
		series: [{ label: "Z1_1 wind", saved: YEAR.map(() => 0.5) }],
	});
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Act
	setDate("To", "2019-01-07T23:00");

	// Assert
	expect(pointsIn(linesOf(DRAFT)[0])).toBe(168);
	expect(bandOf(DRAFT)).toBeNull();
});

const EDITS = Object.fromEntries(
	[100, 101, 102, 103, 104, 105].map((hour) => [String(hour), "0.2"]),
);

test("an edited stretch draws in amber over the saved line, dashed, with a gap in the draft line", () => {
	// Act
	renderSeries({
		series: [
			{
				label: "Z1_1 wind",
				saved: WEEK.map(() => 0.5),
				draft: { cells: EDITS },
			},
		],
	});

	// Assert
	expect(linesOf(DRAFT)).toHaveLength(2);
	const [edited] = linesOf(EDITED);
	expect(pointsIn(edited)).toBe(8);
	expect(edited?.getAttribute("stroke-dasharray")).toBeFalsy();
	const [saved] = linesOf(SAVED);
	expect(pointsIn(saved)).toBe(8);
	expect(saved?.getAttribute("stroke-dasharray")).toBeTruthy();
	expect(
		screen.getAllByRole("button", { pressed: true }).map((b) => b.textContent),
	).toEqual(expect.arrayContaining(["Draft", "Edited", "Saved"]));
});

test("the readout gives the edited and the saved value at an edited hour", async () => {
	// Arrange
	const user = userEvent.setup();
	renderSeries({
		series: [
			{
				label: "Z1_1 wind",
				saved: WEEK.map(() => 0.5),
				draft: { values: Float64Array.from(WEEK, () => 0.9) },
			},
		],
	});
	plot().focus();

	// Act
	await user.keyboard("{ArrowRight}");

	// Assert
	const rows = within(screen.getByRole("status"))
		.getAllByRole("listitem")
		.map((row) => row.textContent);
	expect(rows).toEqual(["Edited0.9p.u.", "Saved0.5p.u."]);
});

test("an edit inside a reduced year draws its day in amber", () => {
	// Act
	renderSeries({
		labels: YEAR,
		series: [
			{
				label: "Z1_1 wind",
				saved: YEAR.map(() => 0.5),
				draft: { cells: { "1000": "0.9" } },
			},
		],
	});

	// Assert
	expect(pointsIn(linesOf(EDITED)[0])).toBe(3);
	expect(pointsIn(linesOf(SAVED)[0])).toBe(3);
});

test("a cell that is not a number keeps the saved value", () => {
	// Act
	renderSeries({
		series: [
			{
				label: "Z1_1 wind",
				saved: WEEK.map(() => 0.5),
				draft: { cells: { "3": "0.3o" } },
			},
		],
	});

	// Assert
	expect(linesOf(EDITED)).toHaveLength(0);
	expect(linesOf(DRAFT)).toHaveLength(1);
});

test("a series only the draft holds draws as one line, with nothing edited", () => {
	// Act
	renderSeries({
		series: [
			{
				label: "Z1_1 wind",
				draft: { values: Float64Array.from(WEEK, () => 0.7) },
			},
		],
	});

	// Assert
	expect(linesOf(DRAFT)).toHaveLength(1);
	expect(linesOf(EDITED)).toHaveLength(0);
});

test("several series draw a line each in its own colour", () => {
	// Act
	renderSeries({
		series: [
			{ label: "Z1_1 wind", saved: WEEK.map(() => 0.5) },
			{ label: "Z1_2 wind", saved: WEEK.map(() => 0.3) },
		],
	});

	// Assert
	expect(linesOf("var(--chart-1)")).toHaveLength(1);
	expect(linesOf("var(--chart-2)")).toHaveLength(1);
	expect(
		screen.getAllByRole("button", { pressed: true }).map((b) => b.textContent),
	).toEqual(["Z1_1 wind", "Z1_2 wind"]);
});

test("onHover reports the hovered bucket's first hour", async () => {
	// Arrange
	const user = userEvent.setup();
	const onHover = vi.fn<(snapshot: number | null) => void>();
	renderSeries({
		labels: YEAR,
		series: [{ label: "Z1_1 wind", saved: YEAR.map(() => 0.5) }],
		onHover,
	});
	plot().focus();

	// Act
	await user.keyboard("{ArrowRight}");

	// Assert
	expect(onHover).toHaveBeenLastCalledWith(24);
});

test("axe finds nothing on an edited series", async () => {
	// Arrange
	const { container } = renderSeries({
		series: [
			{
				label: "Z1_1 wind",
				saved: WEEK.map(() => 0.5),
				draft: { cells: EDITS },
			},
		],
	});

	// Act
	const results = await axe.run(container);

	// Assert
	expect(results.violations).toEqual([]);
});
