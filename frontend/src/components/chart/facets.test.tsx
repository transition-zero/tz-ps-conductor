import axe from "axe-core";
import { expect, onTestFinished, test, vi } from "vitest";
import {
	Chart,
	type ChartEntry,
	type ChartProps,
	type ChartWindow,
	type PlotRect,
} from "@/components/chart";
import {
	COUNT,
	centre,
	HEIGHT,
	HOURS,
	handles,
	stubPlotRect,
	WIDTH,
	WIND,
	Y,
} from "@/components/chart/testing";
import { clipEvery } from "@/test/clipping";
import {
	fireEvent,
	renderWithQuery as render,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";

const GAS: ChartEntry = {
	label: "Gas",
	colour: "#e8833a",
	values: Array.from({ length: COUNT }, () => 5000),
	negative: Array.from({ length: COUNT }, () => 0),
};
const shifted = (by: number): ChartEntry => ({
	...WIND,
	values: WIND.values.map((value) => value + by),
});
// Gas sets the shared range; without it South's wind does, up to 2,047.
const PANELS = [
	{ title: "North", entries: [WIND, GAS] },
	{ title: "South", entries: [shifted(1000), GAS] },
	{ title: "East", entries: [WIND] },
];
const TITLES = PANELS.map((panel) => panel.title);

function renderFacets(props: Partial<ChartProps> = {}, width = WIDTH) {
	stubPlotRect(width, HEIGHT);
	return render(
		<Chart
			type="column"
			title="Dispatch"
			entries={[WIND, GAS]}
			positions={HOURS}
			unit="MW"
			silhouette={WIND.values}
			facets={{ panels: PANELS, total: PANELS.length }}
			{...props}
		/>,
	);
}

const panel = (title: string) =>
	screen.getByRole("img", { name: `Dispatch: ${title}` });

// The plot's top and bottom edges in a 180px panel.
const PLOT_TOP = 24;
const PLOT_BOTTOM = 150;

function valueTickEdges(title: string) {
	const ys = [
		...panel(title).querySelectorAll('[data-ts-key^="y-tick-label"]'),
	].map((text) => Number(text.getAttribute("y")));
	return [Math.min(...ys), Math.max(...ys)];
}

function ticks(title: string) {
	return [...panel(title).querySelectorAll("text")]
		.map((text) => text.textContent)
		.filter((text) => /^-?[\d.]+k?$/.test(text ?? ""));
}

const marks = (title: string, colour: string) =>
	panel(title).querySelectorAll(`rect[fill="${colour}"]`).length;

function readouts() {
	return [
		...document.querySelectorAll<HTMLElement>('[data-slot="chart-readout"]'),
	];
}

function readoutTitles() {
	return readouts().map(
		(readout) => within(readout).queryByText(/ 2011, /)?.textContent,
	);
}

test("each facet draws a panel under its title", () => {
	// Act
	renderFacets();

	// Assert
	for (const title of TITLES) {
		expect(panel(title)).toBeVisible();
		expect(screen.getByText(title, { selector: "span" })).toBeVisible();
	}
	expect(screen.getAllByRole("button", { name: /^(Wind|Gas)$/ })).toHaveLength(
		2,
	);
});

test("hiding an entry removes it from every panel and gives every panel the same new range", async () => {
	// Arrange
	const user = userEvent.setup();
	renderFacets();
	const before = ticks("North");
	for (const title of TITLES) expect(ticks(title)).toEqual(before);

	expect(marks("North", GAS.colour)).toBeGreaterThan(0);
	expect(marks("South", GAS.colour)).toBeGreaterThan(0);

	// Act
	await user.click(screen.getByRole("button", { name: "Gas" }));

	// Assert
	expect(marks("North", GAS.colour)).toBe(0);
	expect(marks("South", GAS.colour)).toBe(0);
	const after = ticks("North");
	expect(after).not.toEqual(before);
	for (const title of TITLES) expect(ticks(title)).toEqual(after);
});

test("Share y-axis off gives each panel its own range, and on gives them one", async () => {
	// Arrange
	const user = userEvent.setup();
	renderFacets();
	const share = screen.getByRole("switch", { name: "Share y-axis" });
	expect(share).toBeChecked();

	// Act
	await user.click(share);

	// Assert
	expect(share).not.toBeChecked();
	expect(ticks("East")).not.toEqual(ticks("North"));
	expect(ticks("South")).not.toEqual(ticks("East"));

	// Act
	await user.click(share);

	// Assert
	expect(ticks("East")).toEqual(ticks("North"));
	expect(ticks("South")).toEqual(ticks("North"));
});

test("the shared range ends on the top and bottom ticks", () => {
	// Arrange
	const low: ChartEntry = {
		...WIND,
		values: WIND.values.map((value) => value + 5000),
		negative: WIND.values.map(() => -1300),
	};

	// Act
	renderFacets({
		type: "stacked-column",
		entries: [low],
		facets: { panels: [{ title: "North", entries: [low] }], total: 1 },
	});

	// Assert
	expect(valueTickEdges("North")).toEqual([PLOT_TOP, PLOT_BOTTOM]);
});

test("bars over groups share a range that holds each row's stack", () => {
	// Arrange
	const groups = { kind: "groups", names: ["Gen 1", "Gen 2"] } as const;
	const solar: ChartEntry = { ...GAS, values: [7000, 0], negative: [0, 0] };
	const wind: ChartEntry = { ...WIND, values: [6000, 0], negative: [0, 0] };

	// Act
	renderFacets({
		type: "bar",
		positions: groups,
		entries: [solar, wind],
		facets: { panels: [{ title: "North", entries: [solar, wind] }], total: 1 },
	});

	// Assert
	const top = Math.max(
		...[...panel("North").querySelectorAll('[data-ts-key^="x-tick-label"]')]
			.map((text) => Number.parseFloat(text.textContent ?? ""))
			.filter(Number.isFinite),
	);
	expect(top).toBeGreaterThanOrEqual(13);
});

test("a short panel's shared axis keeps its data in most of the plot", () => {
	// Arrange
	const mixed: ChartEntry = {
		...WIND,
		values: WIND.values.map(() => 12_000),
		negative: WIND.values.map(() => -1500),
	};

	// Act
	renderFacets({
		type: "stacked-column",
		entries: [mixed],
		facets: { panels: [{ title: "North", entries: [mixed] }], total: 1 },
	});

	// Assert
	const labels = [
		...panel("North").querySelectorAll('[data-ts-key^="y-tick-label"]'),
	].map((text) => text.textContent);
	expect(labels).toEqual(["-5k", "0", "5k", "10k", "15k"]);
});

test("bar facets with different label widths share one value axis", () => {
	// Arrange
	const groups = { kind: "groups", names: ["A", "B"] } as const;
	const north: ChartEntry = { ...GAS, values: [5230, 0], negative: [0, -1430] };
	const south: ChartEntry = { ...GAS, values: [1, 0], negative: [0, -1] };

	// Act
	renderFacets(
		{
			type: "bar",
			positions: groups,
			entries: [GAS],
			facets: {
				panels: [
					{ title: "North", entries: [north] },
					{ title: "South", entries: [south] },
				],
				total: 2,
			},
		},
		350,
	);

	// Assert
	const axis = (title: string) =>
		[...panel(title).querySelectorAll('[data-ts-key^="x-tick-label"]')].map(
			(text) => text.textContent,
		);
	expect(axis("North").length).toBeGreaterThan(1);
	expect(axis("South")).toEqual(axis("North"));
});

test("bar facets with different label widths draw the same value at the same length", () => {
	// Arrange
	const groups = { kind: "groups", names: ["A", "B"] } as const;
	const north: ChartEntry = {
		...GAS,
		values: [5000, 0],
		negative: [0, -1430],
	};
	const south: ChartEntry = { ...GAS, values: [5000, 4], negative: [0, 0] };

	// Act
	renderFacets(
		{
			type: "bar",
			positions: groups,
			entries: [GAS],
			facets: {
				panels: [
					{ title: "North", entries: [north] },
					{ title: "South", entries: [south] },
				],
				total: 2,
			},
		},
		280,
	);

	// Assert
	const length = (title: string) =>
		Number(
			panel(title)
				.querySelector(`rect[fill="${GAS.colour}"]`)
				?.getAttribute("width"),
		);
	expect(length("North")).toBeGreaterThan(0);
	expect(length("South")).toBeCloseTo(length("North"), 1);
});

test("a bar panel with every entry hidden prints no totals", async () => {
	// Arrange
	const user = userEvent.setup();
	const groups = { kind: "groups", names: ["A", "B"] } as const;
	const gas: ChartEntry = { ...GAS, values: [5230, 100], negative: [0, 0] };
	renderFacets({
		type: "bar",
		positions: groups,
		entries: [gas, WIND],
		facets: { panels: [{ title: "North", entries: [gas] }], total: 1 },
	});

	// Act
	await user.click(screen.getByRole("button", { name: "Gas" }));

	// Assert
	const labels = [...panel("North").querySelectorAll("text")].filter(
		(text) => !text.getAttribute("data-ts-key")?.includes("tick-label"),
	);
	expect(labels.map((text) => text.textContent)).not.toContain("0");
});

test("a panel whose entries are all hidden still hovers and takes the arrow keys", async () => {
	// Arrange
	const user = userEvent.setup();
	renderFacets({
		facets: {
			panels: [
				{ title: "North", entries: [WIND] },
				{ title: "South", entries: [GAS] },
			],
			total: 2,
		},
	});
	await user.click(screen.getByRole("button", { name: "Gas" }));

	// Act
	fireEvent.pointerMove(panel("South"), { clientX: centre(3), clientY: Y });

	// Assert
	expect(readoutTitles()).toEqual(Array(2).fill("1 Jan 2011, 03:00"));

	// Act
	panel("South").focus();
	await user.keyboard("{ArrowRight}");

	// Assert
	expect(readoutTitles()).toEqual(Array(2).fill("1 Jan 2011, 04:00"));
});

test("a readout in a panel lists only the rows that fit, then Total and how many more", () => {
	// Arrange
	const many = Array.from(
		{ length: 12 },
		(_, index): ChartEntry => ({
			label: `Unit ${index + 1}`,
			colour: `#0000${(index + 16).toString(16)}`,
			values: WIND.values.map(() => (index + 1) * 100),
			negative: WIND.values.map(() => 0),
		}),
	);
	renderFacets({
		type: "stacked-column",
		entries: many,
		facets: { panels: [{ title: "North", entries: many }], total: 1 },
	});

	// Act
	fireEvent.pointerMove(panel("North"), { clientX: centre(3), clientY: Y });

	// Assert
	const [readout = document.body] = readouts();
	expect(within(readout).getAllByRole("listitem")).toHaveLength(1);
	expect(within(readout).getByText("+ 11 more")).toBeInTheDocument();
	expect(within(readout).getByText("Total")).toBeInTheDocument();
});

test("a panel whose names turn lists only the readout rows its shorter plot holds", () => {
	// Arrange
	const names = [
		"Coal",
		"Utility Scale Solar",
		"Combined Cycle Gas",
		"Onshore Wind",
		"Oil",
		"Hydropower",
		"Offshore Wind",
		"Geothermal",
		"Run of River Hydropower",
		"Biomass",
		"Open Cycle Gas",
	];
	const many = Array.from(
		{ length: 12 },
		(_, index): ChartEntry => ({
			label: `Unit ${index + 1}`,
			colour: `#0000${(index + 16).toString(16)}`,
			values: names.map(() => (index + 1) * 100),
			negative: names.map(() => 0),
		}),
	);
	renderFacets({
		entries: many,
		positions: { kind: "groups", names },
		facets: { panels: [{ title: "North", entries: many }], total: 1 },
	});

	// Act
	fireEvent.pointerMove(panel("North"), { clientX: 100, clientY: Y });

	// Assert
	// Level, the 180px panel's plot holds two rows; its turned labels take 40px more.
	const [readout = document.body] = readouts();
	expect(within(readout).getAllByRole("listitem")).toHaveLength(1);
	expect(within(readout).getByText("+ 11 more")).toBeInTheDocument();
});

// Only a horizontal bar chart places its readout by its height: a read on every pointer
// move laid out the whole page.
test("a column chart never measures its readout as the pointer moves", () => {
	// Arrange
	renderFacets();
	const measure = vi.spyOn(Element.prototype, "getBoundingClientRect");
	onTestFinished(() => measure.mockRestore());

	// Act
	for (const at of [1, 2, 3])
		fireEvent.pointerMove(panel("South"), { clientX: centre(at), clientY: Y });

	// Assert
	expect(readouts()).not.toEqual([]);
	expect(
		measure.mock.contexts.filter(
			(element) =>
				element instanceof Element &&
				element.matches('[data-slot="chart-readout"]'),
		),
	).toEqual([]);
});

test("hovering one panel shows a readout on every panel at that position, and arrow keys move them all", async () => {
	// Arrange
	const user = userEvent.setup();
	renderFacets();

	// Act
	fireEvent.pointerMove(panel("South"), { clientX: centre(3), clientY: Y });

	// Assert
	expect(readoutTitles()).toEqual(Array(3).fill("1 Jan 2011, 03:00"));

	// Act
	panel("East").focus();
	await user.keyboard("{ArrowRight}");

	// Assert
	expect(readoutTitles()).toEqual(Array(3).fill("1 Jan 2011, 04:00"));
});

test("a drag on any panel sets the window on every panel", () => {
	// Arrange
	const onWindowChange = vi.fn<(window: ChartWindow | null) => void>();
	renderFacets({ onWindowChange });

	// Act
	fireEvent.pointerDown(panel("East"), {
		clientX: centre(10),
		clientY: Y,
		button: 0,
	});
	fireEvent.pointerMove(panel("East"), { clientX: centre(15), clientY: Y });
	fireEvent.pointerUp(panel("East"), { clientX: centre(15), clientY: Y });

	// Assert
	expect(onWindowChange).toHaveBeenLastCalledWith({ offset: 10, length: 6 });
	for (const title of TITLES) expect(marks(title, WIND.colour)).toBe(6);
});

test("the strip sets the window on every panel", async () => {
	// Arrange
	renderFacets();

	// Act
	handles().start.focus();
	await userEvent.keyboard("{ArrowRight}");

	// Assert
	expect(screen.getAllByRole("slider")).toHaveLength(2);
	for (const title of TITLES) expect(marks(title, WIND.colour)).toBe(24);
});

test("a short panel's readout drops the line for entries at zero before a row", () => {
	// Arrange
	const zero: ChartEntry = {
		...WIND,
		label: "Idle",
		values: WIND.values.map(() => 0),
	};
	const many = Array.from(
		{ length: 12 },
		(_, index): ChartEntry => ({
			label: `Unit ${index + 1}`,
			colour: `#0000${(index + 16).toString(16)}`,
			values: WIND.values.map(() => (index + 1) * 100),
			negative: WIND.values.map(() => 0),
		}),
	);
	const entries = [...many, zero];
	renderFacets({
		type: "stacked-column",
		entries,
		facets: { panels: [{ title: "North", entries }], total: 1 },
	});

	// Act
	fireEvent.pointerMove(panel("North"), { clientX: centre(3), clientY: Y });

	// Assert
	const [readout = document.body] = readouts();
	expect(within(readout).getAllByRole("listitem")).toHaveLength(1);
	expect(within(readout).getByText("+ 11 more")).toBeInTheDocument();
	expect(within(readout).queryByText("1 more at 0")).toBeNull();
});

test("only the readout of the panel under the pointer is announced", () => {
	// Arrange
	renderFacets();

	// Act
	fireEvent.pointerMove(panel("South"), { clientX: centre(3), clientY: Y });

	// Assert
	const index = TITLES.indexOf("South");
	expect(screen.getAllByRole("status")).toHaveLength(1);
	expect(
		within(readouts()[index] ?? document.body).getByRole("status"),
	).toHaveAttribute("aria-live", "polite");
	for (const [other, readout] of readouts().entries())
		if (other !== index)
			expect(readout.querySelector('[aria-live="off"]')).not.toBeNull();
});

test("arrow keys on a panel announce that panel's readout", async () => {
	// Arrange
	const user = userEvent.setup();
	renderFacets();

	// Act
	panel("East").focus();
	await user.keyboard("{ArrowRight}");

	// Assert
	const index = TITLES.indexOf("East");
	expect(screen.getAllByRole("status")).toHaveLength(1);
	expect(
		within(readouts()[index] ?? document.body).getByRole("status"),
	).toHaveAttribute("aria-live", "polite");
});

test("a narrow panel's readout leaves room to flip at the plot's edge", () => {
	// Arrange
	renderFacets({}, 260);

	// Act
	fireEvent.pointerMove(panel("North"), { clientX: 230, clientY: Y });

	// Assert
	const style = readouts()[0]?.style;
	const left = Number.parseFloat(style?.left ?? "");
	const width = Number.parseFloat(style?.width ?? "");
	expect(left + width).toBeLessThan(230);
	expect(left).toBeGreaterThanOrEqual(48);
});

test("bar facets take their tick count from the plot's width", () => {
	// Arrange
	const groups = { kind: "groups", names: ["A", "B"] } as const;
	const gas: ChartEntry = { ...GAS, values: [5230, 100], negative: [0, 0] };

	// Act
	renderFacets(
		{
			type: "bar",
			positions: groups,
			entries: [gas],
			facets: { panels: [{ title: "North", entries: [gas] }], total: 1 },
		},
		800,
	);

	// Assert
	expect(
		panel("North").querySelectorAll('[data-ts-key^="x-tick-label"]').length,
	).toBeGreaterThan(4);
});

test("a panel that becomes the first reports the plot", () => {
	// Arrange
	const onPlot = vi.fn<(plot: PlotRect) => void>();
	const { rerender } = renderFacets({ onPlot });

	// Act
	rerender(
		<Chart
			type="column"
			title="Dispatch"
			entries={[WIND, GAS]}
			positions={HOURS}
			unit="MW"
			onPlot={onPlot}
			facets={{ panels: [...PANELS].reverse(), total: PANELS.length }}
		/>,
	);

	// Assert
	expect(onPlot).toHaveBeenCalledTimes(2);
});

test("with facets, panels fill their grid cells whatever the width", () => {
	// Act
	renderFacets({ width: 600 });

	// Assert
	for (const title of TITLES) {
		expect(panel(title).closest(".ts-chart-host")).toHaveStyle({
			width: "100%",
		});
	}
});

test("the plot is reported once, from the first panel", () => {
	// Arrange
	const onPlot = vi.fn<(plot: PlotRect) => void>();

	// Act
	renderFacets({ onPlot });

	// Assert
	expect(onPlot).toHaveBeenCalledTimes(1);
});

test("more panels than drawn prints how many are shown", () => {
	// Act
	renderFacets({ facets: { panels: PANELS, total: 489 } });

	// Assert
	expect(
		screen.getByText("Showing 3 of 489 · open full view for all"),
	).toBeVisible();
});

test("every panel drawn prints no count", () => {
	// Act
	renderFacets();

	// Assert
	expect(screen.queryByText(/^Showing/)).toBeNull();
});

test("axe finds nothing on facets with a readout on every panel", async () => {
	// Arrange
	const { container } = renderFacets({
		facets: { panels: PANELS, total: 489 },
	});

	// Act
	fireEvent.pointerMove(panel("North"), { clientX: centre(3), clientY: Y });

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
});

test("a facet title its panel cuts off shows in full on hover", async () => {
	// Arrange
	clipEvery(HTMLSpanElement);
	const user = userEvent.setup();
	renderFacets();

	// Act
	await user.hover(screen.getByText("North", { selector: "span" }));

	// Assert
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent("North"),
	);
});

test("a key in one panel scrolls its readout into view once, and a pointer in another panel does not bring it back", async () => {
	// Arrange
	const scrolled = vi.fn();
	Element.prototype.scrollIntoView = scrolled;
	onTestFinished(() => {
		Reflect.deleteProperty(Element.prototype, "scrollIntoView");
	});
	const user = userEvent.setup();
	renderFacets();
	panel("North").focus();
	await user.keyboard("{ArrowRight}");
	const keyed = scrolled.mock.calls.length;
	expect(keyed).toBeGreaterThan(0);

	// Act
	fireEvent.pointerMove(panel("South"), { clientX: centre(5), clientY: Y });

	// Assert
	expect(scrolled).toHaveBeenCalledTimes(keyed);
});
