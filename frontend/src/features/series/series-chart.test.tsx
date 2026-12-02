import axe from "axe-core";
import { expect, onTestFinished, test, vi } from "vitest";
import {
	ChartStoreContext,
	type ChartWindow,
	createChartStore,
	POSITION_LABEL_ROOM,
	VALUE_AXIS_ROOM,
} from "@/components/chart";
import { setWindow, stubPlotRect } from "@/components/chart/testing";
import {
	SeriesChart,
	type SeriesChartProps,
} from "@/features/series/series-chart";
import { captureResizeObservers } from "@/test/clipping";
import {
	act,
	fireEvent,
	renderWithQuery as render,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function hours(count: number, from = "2019-01-01T00:00:00Z") {
	const start = Date.parse(from);
	return Array.from({ length: count }, (_, index) =>
		new Date(start + index * HOUR).toISOString().slice(0, 16).replace("T", " "),
	);
}

const YEAR = hours(8760);
const WEEK = hours(168);
const DRAFT = "var(--chart-1)";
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

const solidLinesOf = (colour: string) =>
	[...plot().querySelectorAll(`path[stroke="${colour}"]`)].filter(
		(path) => !path.getAttribute("stroke-dasharray"),
	);
const dashedLinesOf = (colour: string) =>
	[...plot().querySelectorAll(`path[stroke="${colour}"]`)].filter((path) =>
		path.getAttribute("stroke-dasharray"),
	);
const bandOf = (colour: string) =>
	plot().querySelector(`path[fill="${colour}"]`);
const numbersIn = (path: Element | null | undefined) =>
	((path?.getAttribute("d") ?? "").match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
const pointsIn = (path: Element | null | undefined) =>
	numbersIn(path).length / 2;
const ysIn = (path: Element | null | undefined) =>
	numbersIn(path).filter((_, index) => index % 2 === 1);
const marksOf = (colour: string) =>
	plot().querySelectorAll(`[stroke="${colour}"], [fill="${colour}"]`).length;
const legend = () =>
	screen
		.queryAllByRole("button", { pressed: true })
		.concat(screen.queryAllByRole("button", { pressed: false }))
		.map((button) => button.textContent);
const readout = () =>
	within(screen.getByRole("status"))
		.queryAllByRole("listitem")
		.map((row) => row.textContent);

async function hoverPosition(position: number) {
	plot().focus();
	if (position > 0) await userEvent.keyboard(`{ArrowRight>${position}/}`);
}

test("8,760 hours on a plot about 540 pixels wide draw one bucket a day, its band above and below its mean", () => {
	// Act
	renderSeries({
		labels: YEAR,
		series: [{ label: "Z1_1 wind", saved: YEAR.map((_, hour) => hour % 24) }],
	});

	// Assert
	const [line] = solidLinesOf(DRAFT);
	const band = bandOf(DRAFT);
	expect(pointsIn(line)).toBe(365);
	expect(pointsIn(band)).toBe(2 * 365);
	expect(Math.min(...ysIn(band))).toBeLessThan(Math.min(...ysIn(line)) - 20);
	expect(Math.max(...ysIn(band))).toBeGreaterThan(Math.max(...ysIn(line)) + 20);
});

test("8,760 hours on a narrower plot draw one bucket a week", () => {
	// Act
	renderSeries({
		labels: YEAR,
		series: [{ label: "Z1_1 wind", saved: YEAR.map(() => 0.5) }],
		width: 300,
	});

	// Assert
	expect(pointsIn(solidLinesOf(DRAFT)[0])).toBe(53);
});

test("a card made wider draws finer buckets", () => {
	// Arrange
	const series = [{ label: "Z1_1 wind", saved: YEAR.map(() => 0.5) }];
	const { rerender } = renderSeries({ labels: YEAR, series, width: 300 });
	expect(pointsIn(solidLinesOf(DRAFT)[0])).toBe(53);

	// Act
	stubPlotRect(600, 280);
	rerender(
		<SeriesChart
			title="p_max_pu of Z1_1 wind"
			unit="p.u."
			labels={YEAR}
			series={series}
			width={600}
			height={280}
		/>,
	);

	// Assert
	expect(pointsIn(solidLinesOf(DRAFT)[0])).toBe(365);
});

test("a long last label cannot set the buckets swinging", () => {
	// Arrange
	const labels = Array.from({ length: 1000 }, (_, index) =>
		index === 998
			? "a label far longer than any other on the axis"
			: String(index),
	);

	// Act
	renderSeries({
		labels,
		series: [
			{ label: "Z1_1 wind", saved: labels.map((_, index) => index % 5) },
		],
	});

	// Assert
	const points = pointsIn(solidLinesOf(DRAFT)[0]);
	expect(points).toBeGreaterThan(100);
	expect(points).toBeLessThanOrEqual(
		600 - VALUE_AXIS_ROOM - POSITION_LABEL_ROOM,
	);
});

test("a card one pixel too narrow for a bucket a day, with its safety margin, draws a bucket a week", () => {
	// Arrange
	const series = [{ label: "Z1_1 wind", saved: YEAR.map(() => 0.5) }];
	const { rerender } = renderSeries({ labels: YEAR, series, width: 445 });
	expect(pointsIn(solidLinesOf(DRAFT)[0])).toBe(365);

	// Act
	rerender(
		<SeriesChart
			title="p_max_pu of Z1_1 wind"
			unit="p.u."
			labels={YEAR}
			series={series}
			width={444}
			height={280}
		/>,
	);

	// Assert
	expect(pointsIn(solidLinesOf(DRAFT)[0])).toBe(53);
});

// The card's own width, and the width a transform such as a dialog's zoom-in scales it
// to on screen.
function stubCard(width: number, onScreen = width) {
	stubPlotRect(600, 280);
	const plotted = Element.prototype.getBoundingClientRect;
	Element.prototype.getBoundingClientRect = function (this: Element) {
		return this.matches('[data-slot="series-chart"]')
			? new DOMRect(0, 0, onScreen, 400)
			: plotted.call(this);
	};
	Object.defineProperty(HTMLElement.prototype, "clientWidth", {
		configurable: true,
		get(this: HTMLElement) {
			return this.matches('[data-slot="series-chart"]') ? width : 0;
		},
	});
	onTestFinished(() => {
		Element.prototype.getBoundingClientRect = plotted;
		Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
	});
}

const unsized = (
	<SeriesChart
		title="p_max_pu of Z1_1 wind"
		unit="p.u."
		labels={YEAR}
		series={[{ label: "Z1_1 wind", saved: YEAR.map(() => 0.5) }]}
		height={280}
	/>
);

test("a chart given no width draws its first frame for the width its card measures", () => {
	// Arrange
	stubCard(300);
	const drawn: number[] = [];
	const line = `path[stroke="${DRAFT}"]:not([stroke-dasharray])`;
	const note = (records: MutationRecord[]) => {
		for (const record of records) {
			if (record.type === "attributes" && record.target instanceof Element) {
				if (record.target.matches(line))
					drawn.push(
						(record.oldValue?.match(/-?\d+(\.\d+)?/g) ?? []).length / 2,
					);
				continue;
			}
			for (const node of record.addedNodes)
				if (node instanceof Element)
					for (const path of node.querySelectorAll(line))
						drawn.push(pointsIn(path));
		}
	};
	const observer = new MutationObserver(note);
	observer.observe(document.body, {
		childList: true,
		subtree: true,
		attributeFilter: ["d"],
		attributeOldValue: true,
	});

	// Act
	render(unsized);
	note(observer.takeRecords());
	observer.disconnect();

	// Assert
	expect(pointsIn(solidLinesOf(DRAFT)[0])).toBe(53);
	expect(drawn).not.toContain(365);
});

test("a chart given no width, mounted under a transform that scales it down, buckets for the card's own width", () => {
	// Arrange
	stubCard(540, 513);

	// Act
	render(unsized);

	// Assert
	expect(pointsIn(solidLinesOf(DRAFT)[0])).toBe(365);
});

test("a chart given no width buckets again for the width its card is resized to", () => {
	// Arrange
	stubCard(600);
	const resize = captureResizeObservers();
	render(unsized);
	expect(pointsIn(solidLinesOf(DRAFT)[0])).toBe(365);

	// Act
	act(() => resize([{ contentRect: { width: 300 } } as ResizeObserverEntry]));

	// Assert
	expect(pointsIn(solidLinesOf(DRAFT)[0])).toBe(53);
});

test("labels that would fill the plot exactly are bucketed with a safety margin", () => {
	// Arrange
	const room = 600 - VALUE_AXIS_ROOM - POSITION_LABEL_ROOM;
	const labels = Array.from({ length: room }, (_, index) => String(index));

	// Act
	renderSeries({
		labels,
		series: [
			{ label: "Z1_1 wind", saved: labels.map((_, index) => index % 5) },
		],
	});

	// Assert
	expect(pointsIn(solidLinesOf(DRAFT)[0])).toBeLessThanOrEqual(0.95 * room);
});

test("thirty years of days on a narrow plot still draw no more points than the plot is wide", () => {
	// Arrange
	const start = Date.parse("2000-01-01T00:00:00Z");
	const days = Array.from({ length: 10_958 }, (_, index) =>
		new Date(start + index * DAY).toISOString().slice(0, 10),
	);

	// Act
	renderSeries({
		labels: days,
		series: [{ label: "Z1_1 wind", saved: days.map((_, day) => day % 9) }],
		width: 300,
	});

	// Assert
	const points = pointsIn(solidLinesOf(DRAFT)[0]);
	expect(points).toBeGreaterThan(100);
	expect(points).toBeLessThanOrEqual(240);
});

test("a one-hour spike and a one-hour dip draw in the band, well beyond the daily mean", () => {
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
	const line = ysIn(solidLinesOf(DRAFT)[0]);
	const band = ysIn(bandOf(DRAFT));
	expect(Math.min(...band)).toBeLessThan(Math.min(...line) - 100);
	expect(Math.max(...band)).toBeGreaterThan(Math.max(...line) + 50);
});

test("labels that are not dates still draw no more points than the plot is wide", () => {
	// Act
	renderSeries({
		labels: YEAR.map((_, index) => String(index)),
		series: [{ label: "Z1_1 wind", saved: YEAR.map((_, hour) => hour % 7) }],
	});

	// Assert
	const points = pointsIn(solidLinesOf(DRAFT)[0]);
	expect(points).toBeGreaterThan(100);
	expect(points).toBeLessThanOrEqual(540);
	expect(bandOf(DRAFT)).not.toBeNull();
});

test("a week of hours draws each hour, with no band", () => {
	// Act
	renderSeries();

	// Assert
	expect(pointsIn(solidLinesOf(DRAFT)[0])).toBe(168);
	expect(bandOf(DRAFT)).toBeNull();
});

test("zooming a year to a week draws each hour of it", async () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderSeries({
		labels: YEAR,
		series: [{ label: "Z1_1 wind", saved: YEAR.map(() => 0.5) }],
		onWindowChange,
	});
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Act
	setWindow("2019-01-01T00:00", "2019-01-07T23:00");

	// Assert
	expect(pointsIn(solidLinesOf(DRAFT)[0])).toBe(168);
	expect(bandOf(DRAFT)).toBeNull();
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 0, length: 168 });
});

test("a zoom under the hover reports no hour from the old buckets", async () => {
	// Arrange
	const store = createChartStore();
	const onHover = vi.fn<(timestep: number | null) => void>();
	stubPlotRect(600, 280);
	render(
		<ChartStoreContext value={store}>
			<SeriesChart
				title="p_max_pu of Z1_1 wind"
				unit="p.u."
				labels={YEAR}
				series={[{ label: "Z1_1 wind", saved: YEAR.map(() => 0.5) }]}
				width={600}
				height={280}
				onHover={onHover}
			/>
		</ChartStoreContext>,
	);
	await hoverPosition(3);
	expect(onHover.mock.lastCall?.[0]).toBe(72);
	onHover.mockClear();

	// Act
	act(() => store.getState().zoom({ offset: 24, length: 6 }));

	// Assert
	expect(onHover.mock.calls).toEqual([[null]]);
});

test.each([
	["long", "a final label far longer than any other label on this axis at all"],
	["wide", "W".repeat(40)],
])(
	"a %s last label leaves the plot at least as wide as its buckets",
	(_, last) => {
		// Arrange
		const labels = Array.from({ length: 900 }, (_, index) =>
			index >= 898 ? last : String(index),
		);

		// Act
		renderSeries({
			labels,
			series: [
				{ label: "Z1_1 wind", saved: labels.map((_, index) => index % 5) },
			],
		});

		// Assert
		const xs = numbersIn(solidLinesOf(DRAFT)[0]).filter(
			(_, index) => index % 2 === 0,
		);
		expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(xs.length);
	},
);

test("a window over a leap day reduces each of its days, from its first to its last", async () => {
	// Arrange
	const twoYears = hours(17_544);
	renderSeries({
		labels: twoYears,
		series: [
			{
				label: "Z1_1 wind",
				saved: twoYears.map((_, hour) => Math.floor(hour / 24)),
			},
		],
	});
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));
	setWindow("2020-02-01T00:00", "2020-03-31T23:00");
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "Time window" })).toBeNull(),
	);

	// Act
	await hoverPosition(0);

	// Assert
	expect(pointsIn(solidLinesOf(DRAFT)[0])).toBe(60);
	const status = screen.getByRole("status");
	expect(within(status).getByText("1 Feb 2020")).toBeInTheDocument();
	expect(readout()).toEqual(["Z1_1 wind396p.u."]);

	// Act
	fireEvent.pointerMove(plot(), { clientX: 586, clientY: 120 });

	// Assert
	expect(
		within(screen.getByRole("status")).getByText("31 Mar 2020"),
	).toBeInTheDocument();
	expect(readout()).toEqual(["Z1_1 wind455p.u."]);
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
	expect(solidLinesOf(DRAFT)).toHaveLength(2);
	const [edited] = solidLinesOf(EDITED);
	expect(pointsIn(edited)).toBe(8);
	const [saved] = dashedLinesOf(SAVED);
	expect(pointsIn(saved)).toBe(8);
	expect(legend()).toEqual(
		expect.arrayContaining(["Draft", "Edited", "Saved"]),
	);
});

test("the readout gives the edited and the saved value at an edited hour", async () => {
	// Arrange
	renderSeries({
		series: [
			{
				label: "Z1_1 wind",
				saved: WEEK.map(() => 0.5),
				draft: { values: Float64Array.from(WEEK, () => 0.9) },
			},
		],
	});

	// Act
	await hoverPosition(1);

	// Assert
	expect(readout()).toEqual(["Edited0.9p.u.", "Saved0.5p.u."]);
});

test("the readout names a series at zero, not folding it into a count", async () => {
	// Arrange
	renderSeries({
		series: [{ label: "Z1_1 wind", saved: WEEK.map(() => 0) }],
	});

	// Act
	await hoverPosition(1);

	// Assert
	expect(readout()).toEqual(["Z1_1 wind0p.u."]);
	expect(screen.getByRole("status")).not.toHaveTextContent("more at 0");
});

test("the readout names the saved value at zero under an edit from zero", async () => {
	// Arrange
	renderSeries({
		series: [
			{
				label: "Z1_1 wind",
				saved: WEEK.map(() => 0),
				draft: { cells: { "1": "0.2" } },
			},
		],
	});

	// Act
	await hoverPosition(1);

	// Assert
	expect(readout()).toEqual(["Edited0.2p.u.", "Saved0p.u."]);
});

test("the readout names the edited value at zero under an edit to zero", async () => {
	// Arrange
	renderSeries({
		series: [
			{
				label: "Z1_1 wind",
				saved: WEEK.map(() => 0.4),
				draft: { cells: { "1": "0" } },
			},
		],
	});

	// Act
	await hoverPosition(1);

	// Assert
	expect(readout()).toEqual(["Saved0.4p.u.", "Edited0p.u."]);
});

test("the readout gives only the draft value at the hour beside an edited stretch", async () => {
	// Arrange
	renderSeries({
		series: [
			{
				label: "Z1_1 wind",
				saved: WEEK.map(() => 0.5),
				draft: { cells: EDITS },
			},
		],
	});

	// Act
	await hoverPosition(99);

	// Assert
	expect(readout()).toEqual(["Draft0.5p.u."]);
});

test("an edit inside a reduced year draws its day in amber, its mean in the readout", async () => {
	// Arrange
	renderSeries({
		labels: YEAR,
		series: [
			{
				label: "Z1_1 wind",
				saved: YEAR.map(() => 0.5),
				draft: { cells: { "1000": "0.98" } },
			},
		],
	});

	// Act
	await hoverPosition(41);

	// Assert
	expect(pointsIn(solidLinesOf(EDITED)[0])).toBe(3);
	expect(pointsIn(dashedLinesOf(SAVED)[0])).toBe(3);
	expect(readout()).toEqual(["Edited0.52p.u.", "Saved0.5p.u."]);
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
	expect(marksOf(EDITED)).toBe(0);
	expect(solidLinesOf(DRAFT)).toHaveLength(1);
});

test("a cell with no timestep in its key edits nothing", () => {
	// Act
	renderSeries({
		series: [
			{
				label: "Z1_1 wind",
				saved: WEEK.map(() => 0.5),
				draft: { cells: { "": "0.9", "1.5": "0.9", "-1": "0.9" } },
			},
		],
	});

	// Assert
	expect(marksOf(EDITED)).toBe(0);
});

test("a cell edited to NaN leaves a gap in the line and marks its hour edited", () => {
	// Act
	renderSeries({
		series: [
			{
				label: "Z1_1 wind",
				saved: WEEK.map(() => 0.5),
				draft: { cells: { "100": "NaN" } },
			},
		],
	});

	// Assert
	expect(solidLinesOf(DRAFT)).toHaveLength(2);
	expect(marksOf(EDITED)).toBeGreaterThan(0);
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
	expect(solidLinesOf(DRAFT)).toHaveLength(1);
	expect(marksOf(EDITED)).toBe(0);
});

test("a hidden draft line stays hidden once the window leaves its edits", async () => {
	// Arrange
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
	await userEvent.click(screen.getByRole("button", { name: "Draft" }));
	await userEvent.click(screen.getByRole("button", { name: /^Time window/ }));

	// Act
	setWindow("2019-01-01T00:00", "2019-01-07T23:00");

	// Assert
	expect(solidLinesOf(DRAFT)).toHaveLength(0);
	expect(screen.getByRole("button", { name: "Z1_1 wind" })).toHaveAttribute(
		"aria-pressed",
		"false",
	);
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
	expect(solidLinesOf("var(--chart-1)")).toHaveLength(1);
	expect(solidLinesOf("var(--chart-2)")).toHaveLength(1);
	expect(legend()).toEqual(["Z1_1 wind", "Z1_2 wind"]);
});

test("several edited series draw each edit in its own colour over its saved line dashed, with one legend entry each", () => {
	// Act
	renderSeries({
		series: [
			{
				label: "Z1_1 wind",
				saved: WEEK.map(() => 0.5),
				draft: { cells: EDITS },
			},
			{
				label: "Z1_2 wind",
				saved: WEEK.map(() => 0.3),
				draft: { cells: { "20": "0.9" } },
			},
		],
	});

	// Assert
	expect(marksOf(EDITED)).toBe(0);
	expect(solidLinesOf("var(--chart-1)")).toHaveLength(1);
	expect(solidLinesOf("var(--chart-2)")).toHaveLength(1);
	expect(pointsIn(dashedLinesOf("var(--chart-1)")[0])).toBe(8);
	expect(pointsIn(dashedLinesOf("var(--chart-2)")[0])).toBe(3);
	expect(legend()).toEqual(["Z1_1 wind", "Z1_2 wind"]);
});

test("onHover reports the hovered bucket's first hour and the one after its last", async () => {
	// Arrange
	const onHover = vi.fn<(timestep: number | null) => void>();
	renderSeries({
		labels: YEAR,
		series: [{ label: "Z1_1 wind", saved: YEAR.map(() => 0.5) }],
		onHover,
	});

	// Act
	await hoverPosition(1);

	// Assert
	expect(onHover).toHaveBeenLastCalledWith(24, 48);
});

test("onHover reports the new first hour when a resize rebuckets under the hover", async () => {
	// Arrange
	const onHover = vi.fn<(timestep: number | null) => void>();
	const series = [{ label: "Z1_1 wind", saved: YEAR.map(() => 0.5) }];
	const { rerender } = renderSeries({ labels: YEAR, series, onHover });
	await hoverPosition(7);
	expect(onHover.mock.lastCall?.[0]).toBe(168);

	// Act
	stubPlotRect(300, 280);
	rerender(
		<SeriesChart
			title="p_max_pu of Z1_1 wind"
			unit="p.u."
			labels={YEAR}
			series={series}
			width={300}
			height={280}
			onHover={onHover}
		/>,
	);

	// Assert
	expect(onHover.mock.lastCall?.[0]).toBe(7 * 168);
});

test("unedited hours between two edits draw in the draft colour, over any amber", () => {
	// Act
	renderSeries({
		series: [
			{
				label: "Z1_1 wind",
				saved: WEEK.map(() => 0.5),
				draft: { cells: { "10": "0.2", "13": "0.2" } },
			},
		],
	});

	// Assert
	const [edited] = solidLinesOf(EDITED);
	if (!edited) throw new Error("the edits are drawn");
	for (const draft of solidLinesOf(DRAFT))
		expect(
			edited.compareDocumentPosition(draft) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
});

test("two series with one label hide apart", async () => {
	// Arrange
	renderSeries({
		series: [
			{ label: "Z1 wind", saved: WEEK.map(() => 0.5) },
			{ label: "Z1 wind", saved: WEEK.map(() => 0.3) },
		],
	});
	const [first] = screen.getAllByRole("button", { name: "Z1 wind" });

	// Act
	await userEvent.click(first as HTMLElement);

	// Assert
	expect(
		screen
			.getAllByRole("button", { name: "Z1 wind" })
			.map((button) => button.getAttribute("aria-pressed")),
	).toEqual(["false", "true"]);
});

test("a chart under a store already zoomed to six hours draws each of those hours", () => {
	// Arrange
	const store = createChartStore();
	store.getState().zoom({ offset: 24, length: 6 });
	stubPlotRect(600, 280);

	// Act
	render(
		<ChartStoreContext value={store}>
			<SeriesChart
				title="p_max_pu of Z1_1 wind"
				unit="p.u."
				labels={YEAR}
				series={[
					{ label: "Z1_1 wind", saved: YEAR.map((_, hour) => hour % 24) },
				]}
				width={600}
				height={280}
			/>
		</ChartStoreContext>,
	);

	// Assert
	expect(pointsIn(solidLinesOf(DRAFT)[0])).toBe(6);
	expect(bandOf(DRAFT)).toBeNull();
});

test('a series keyed "1" and an unkeyed second series hide apart', async () => {
	// Arrange
	renderSeries({
		series: [
			{ key: "1", label: "Z1_1 wind", saved: WEEK.map(() => 0.5) },
			{ label: "Z1_2 wind", saved: WEEK.map(() => 0.3) },
		],
	});

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Z1_1 wind" }));

	// Assert
	expect(screen.getByRole("button", { name: "Z1_2 wind" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
});

test("onHover reports null when the chart unmounts while hovered", async () => {
	// Arrange
	const onHover = vi.fn<(timestep: number | null) => void>();
	const { unmount } = renderSeries({ onHover });
	await hoverPosition(3);
	expect(onHover.mock.lastCall?.[0]).toBe(3);

	// Act
	unmount();

	// Assert
	expect(onHover).toHaveBeenLastCalledWith(null);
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

test("a new draft over the same saved values redraws its edits", () => {
	// Arrange
	const saved = WEEK.map(() => 0.5);
	const chart = (cells: Record<string, string>) => (
		<SeriesChart
			title="p_max_pu of Z1_1 wind"
			unit="p.u."
			labels={WEEK}
			series={[{ label: "Z1_1 wind", saved, draft: { cells } }]}
			width={600}
			height={280}
		/>
	);
	const { rerender } = renderSeries();
	rerender(chart({ "100": "0.2" }));
	const before = pointsIn(solidLinesOf(EDITED)[0]);

	// Act
	rerender(chart({ "100": "0.2", "101": "0.2", "102": "0.2" }));

	// Assert
	expect(pointsIn(solidLinesOf(EDITED)[0])).toBeGreaterThan(before);
});

test("the same saved values over a longer axis draw to its end", () => {
	// Arrange
	const saved = WEEK.map(() => 0.5);
	const { rerender } = renderSeries({
		labels: WEEK.slice(0, 24),
		series: [{ label: "Z1_1 wind", saved }],
	});

	// Act
	rerender(
		<SeriesChart
			title="p_max_pu of Z1_1 wind"
			unit="p.u."
			labels={WEEK}
			series={[{ label: "Z1_1 wind", saved }]}
			width={600}
			height={280}
		/>,
	);

	// Assert
	expect(pointsIn(solidLinesOf(DRAFT)[0])).toBe(168);
});

test("a year with one hour that is not a number still draws that day's mean and band", () => {
	// Act
	renderSeries({
		labels: YEAR,
		series: [
			{
				label: "Z1_1 wind",
				saved: YEAR.map((_, hour) => (hour === 1000 ? Number.NaN : hour % 24)),
			},
		],
	});

	// Assert
	expect(pointsIn(solidLinesOf(DRAFT)[0])).toBe(365);
	expect(pointsIn(bandOf(DRAFT))).toBe(2 * 365);
});

test("a saved hour that is not a number, under a draft that leaves it, draws no amber", () => {
	// Act
	renderSeries({
		series: [
			{
				label: "Z1_1 wind",
				saved: WEEK.map((_, hour) => (hour === 50 ? Number.NaN : 0.5)),
				draft: { cells: {} },
			},
		],
	});

	// Assert
	expect(solidLinesOf(EDITED)).toEqual([]);
	expect(legend()).not.toContain("Edited");
});

test("a store zoomed over labels that are not dates buckets inside the window", async () => {
	// Arrange
	const labels = Array.from({ length: 5000 }, (_, index) => `t${index}`);
	const store = createChartStore();
	store.getState().zoom({ offset: 3000, length: 1000 });
	stubPlotRect(300, 280);
	const onHover = vi.fn<(timestep: number | null) => void>();
	render(
		<ChartStoreContext value={store}>
			<SeriesChart
				title="p_max_pu of Z1_1 wind"
				unit="p.u."
				labels={labels}
				series={[{ label: "Z1_1 wind", saved: labels.map(() => 0.5) }]}
				width={300}
				height={280}
				onHover={onHover}
			/>
		</ChartStoreContext>,
	);

	// Act
	await hoverPosition(0);

	// Assert
	expect(onHover.mock.lastCall?.[0]).toBe(3000);
});
