import axe from "axe-core";
import { expect, onTestFinished, test, vi } from "vitest";
import {
	Chart,
	type ChartEntry,
	type ChartProps,
	type ChartType,
} from "@/components/chart";
import { MIN_BAR_WIDTH } from "@/components/chart/chart";
import { CANVAS_BARS } from "@/components/chart/renderer-tanstack-definitions";
import { stubPlotRect } from "@/components/chart/testing";
import {
	act,
	fireEvent,
	renderWithQuery as render,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";

const WIDTH = 600;
const HEIGHT = 280;
// A column chart's plot runs from 48px to 588px, so with three positions each is
// 180px wide.
const COLUMN_CENTRES = [138, 318, 498];
const READOUT_WIDTH = 240;

const HOURS = {
	kind: "time",
	snapshots: [
		{ index: 0, label: "00:00" },
		{ index: 1, label: "01:00" },
		{ index: 2, label: "02:00" },
	],
} as const;

const WIND: ChartEntry = {
	label: "Wind",
	colour: "#3b6fd6",
	values: [4000, 5000, 6000],
	negative: [0, 0, 0],
};
const GAS: ChartEntry = {
	label: "Gas",
	colour: "#e8833a",
	values: [1000, 500, 0],
	negative: [0, 0, 0],
};
const SOLAR: ChartEntry = {
	label: "Solar",
	colour: "#e6c229",
	values: [0, 2000, 3000],
	negative: [0, 0, 0],
};
const STORAGE: ChartEntry = {
	label: "Storage",
	colour: "#2bb39a",
	values: [300, 0, 200],
	negative: [-500, -800, 0],
};

function renderChart(
	props: Partial<ChartProps> & { type: ChartType },
	readoutHeight = 0,
) {
	stubPlotRect(WIDTH, HEIGHT, readoutHeight);
	return render(
		<Chart
			title="Dispatch"
			entries={[WIND, GAS, SOLAR]}
			positions={HOURS}
			unit="MW"
			width={WIDTH}
			height={HEIGHT}
			{...props}
		/>,
	);
}

function plot() {
	return screen.getByRole("img", { name: "Dispatch" });
}

function rectsOf(colour: string) {
	return [...plot().querySelectorAll(`rect[fill="${colour}"]`)];
}

function pointAt(clientX: number) {
	fireEvent.pointerMove(plot(), { clientX, clientY: 120 });
}

const MANY_LEGEND: ChartEntry[] = Array.from({ length: 40 }, (_, index) => ({
	label: `Unit ${index + 1}`,
	colour: "#3b6fd6",
	values: [index + 1, index + 1, index + 1],
	negative: [0, 0, 0],
}));

function legendEntry(name: string) {
	return screen.getByRole("button", { name });
}

function readoutRows() {
	return within(screen.getByRole("status"))
		.queryAllByRole("listitem")
		.map((row) => row.textContent);
}

test("the legend lists each entry largest first, each shown", () => {
	// Act
	renderChart({ type: "column" });

	// Assert
	const entries = screen
		.getAllByRole("button")
		.map((button) => [button.textContent, button.getAttribute("aria-pressed")]);
	expect(entries).toEqual([
		["Wind", "true"],
		["Solar", "true"],
		["Gas", "true"],
	]);
});

test.each([
	[false, true],
	[true, false],
])("a legend drawn whole (%s) cuts its labels: %s", (whole, cut) => {
	// Act
	renderChart({ type: "pie", whole });

	// Assert
	for (const name of ["Wind", "Solar", "Gas"])
		expect(
			within(legendEntry(name)).getByText(name).classList.contains("truncate"),
		).toBe(cut);
});

test("a chart with one entry has no legend", () => {
	// Act
	renderChart({ type: "column", entries: [WIND] });

	// Assert
	expect(screen.queryAllByRole("button")).toEqual([]);
});

test("a click hides an entry's marks and Show all brings them back", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column" });

	// Act
	await user.click(legendEntry("Gas"));
	await user.unhover(legendEntry("Gas"));

	// Assert
	expect(legendEntry("Gas")).toHaveAttribute("aria-pressed", "false");
	expect(rectsOf(GAS.colour)).toHaveLength(0);
	expect(rectsOf(WIND.colour)).toHaveLength(3);
	expect(rectsOf(SOLAR.colour)).toHaveLength(3);

	// Act
	await user.click(screen.getByRole("button", { name: "Show all" }));

	// Assert
	expect(legendEntry("Gas")).toHaveAttribute("aria-pressed", "true");
	expect(rectsOf(GAS.colour)).toHaveLength(3);
	expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
});

test.each(["pie", "column"] as const)(
	"a %s chart's Show all keeps its place at the end of the legend while nothing is hidden, so hiding an entry moves nothing",
	async (type) => {
		// Arrange
		const user = userEvent.setup();
		// Four entries in three columns leave Show all a cell of its own.
		renderChart({ type, entries: [WIND, GAS, SOLAR, STORAGE] });
		const cell = legendEntry("Gas").parentElement;
		const row = (type === "pie" ? cell : cell?.parentElement) as HTMLElement;
		const reserved = within(row).getByText("Show all").closest("button");

		// Assert
		expect(row.lastElementChild).toBe(reserved);
		expect(reserved).toHaveClass("invisible");
		expect(reserved).toHaveAttribute("inert");
		expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();

		// Act
		await user.click(legendEntry("Gas"));

		// Assert
		expect(screen.getByRole("button", { name: "Show all" })).toBe(reserved);
		expect(reserved).not.toHaveClass("invisible");
		expect(row.lastElementChild).toBe(reserved);
	},
);

test("a second click shows a hidden entry again", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column" });
	await user.click(legendEntry("Gas"));

	// Act
	await user.click(legendEntry("Gas"));

	// Assert
	expect(legendEntry("Gas")).toHaveAttribute("aria-pressed", "true");
	expect(rectsOf(GAS.colour)).toHaveLength(3);
});

test("an option-click leaves only that entry", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column" });

	// Act
	await user.keyboard("{Alt>}");
	await user.click(legendEntry("Solar"));
	await user.keyboard("{/Alt}");

	// Assert
	expect(legendEntry("Solar")).toHaveAttribute("aria-pressed", "true");
	expect(legendEntry("Wind")).toHaveAttribute("aria-pressed", "false");
	expect(legendEntry("Gas")).toHaveAttribute("aria-pressed", "false");
	expect(rectsOf(SOLAR.colour)).toHaveLength(3);
	expect(rectsOf(WIND.colour)).toHaveLength(0);
});

test("a double click shows only that entry, even a hidden one", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column" });
	await user.click(legendEntry("Solar"));

	// Act
	await user.dblClick(legendEntry("Solar"));

	// Assert
	expect(legendEntry("Solar")).toHaveAttribute("aria-pressed", "true");
	expect(legendEntry("Wind")).toHaveAttribute("aria-pressed", "false");
	expect(legendEntry("Gas")).toHaveAttribute("aria-pressed", "false");
	await user.unhover(legendEntry("Solar"));
	expect(rectsOf(SOLAR.colour)).toHaveLength(3);
	expect(rectsOf(WIND.colour)).toHaveLength(0);
});

test("a double click on the only entry shown brings every entry back", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column" });
	await user.dblClick(legendEntry("Gas"));

	// Act
	await user.dblClick(legendEntry("Gas"));

	// Assert
	for (const name of ["Wind", "Gas", "Solar"])
		expect(legendEntry(name)).toHaveAttribute("aria-pressed", "true");
	expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
});

const dimmed = (colour: string) =>
	`color-mix(in srgb, ${colour} 20%, transparent)`;

test("hovering an entry dims every other entry's marks to a fifth", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column" });

	// Act
	await user.hover(legendEntry("Gas"));

	// Assert
	expect(rectsOf(GAS.colour)).toHaveLength(3);
	expect(rectsOf(dimmed(WIND.colour))).toHaveLength(3);
	expect(rectsOf(dimmed(SOLAR.colour))).toHaveLength(3);

	// Act
	await user.unhover(legendEntry("Gas"));

	// Assert
	expect(rectsOf(WIND.colour)).toHaveLength(3);
});

test("focusing an entry from the keyboard dims a pie's other slices, and a pointer passing over leaves it dimmed", async () => {
	// Arrange
	renderChart({ type: "pie", entries: [WIND, GAS] });

	// Act
	await userEvent.tab();
	while (document.activeElement !== legendEntry("Wind")) await userEvent.tab();

	// Assert
	const fills = [...plot().querySelectorAll("path[fill]")].map((path) =>
		path.getAttribute("fill"),
	);
	expect(fills).toContain(WIND.colour);
	expect(fills).toContain(dimmed(GAS.colour));

	// Act
	await userEvent.hover(legendEntry("Gas"));
	await userEvent.unhover(legendEntry("Gas"));

	// Assert
	expect(
		[...plot().querySelectorAll("path[fill]")].map((path) =>
			path.getAttribute("fill"),
		),
	).toContain(dimmed(GAS.colour));
});

test("a pie's legend scrolls past the plot's height", () => {
	// Act
	renderChart({ type: "pie", entries: MANY_LEGEND });

	// Assert
	expect(
		legendEntry("Unit 1").closest('[data-slot="scroll-area"]'),
	).toHaveStyle({ maxHeight: `${HEIGHT}px` });
});

test.each(["pie", "treemap"] as const)(
	"a %s's legend drawn whole scrolls past the plot's height beside the plot, so it never sets the card's height",
	(type) => {
		// Act
		renderChart({ type, entries: MANY_LEGEND, whole: true });

		// Assert
		const area = legendEntry("Unit 1").closest('[data-slot="scroll-area"]');
		expect(area).toHaveClass("@lg/pie:max-h-(--legend-height)");
		expect(area).toHaveStyle({ "--legend-height": `${HEIGHT}px` });
	},
);

test("hiding an entry keeps the others' colours and stacking order", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "stacked-column" });
	// At 01:00 Gas's 500 sits between Wind and Solar.
	const rect = (colour: string) => rectsOf(colour)[1];
	const top = (colour: string) => Number(rect(colour)?.getAttribute("y"));
	const bottom = (colour: string) =>
		top(colour) + Number(rect(colour)?.getAttribute("height"));
	const wind = rect(WIND.colour)?.outerHTML;
	expect(bottom(SOLAR.colour)).toBeLessThan(top(WIND.colour) - 1);

	// Act
	await user.click(legendEntry("Gas"));
	await user.unhover(legendEntry("Gas"));

	// Assert
	expect(rect(WIND.colour)?.outerHTML).toBe(wind);
	expect(rectsOf(SOLAR.colour)).toHaveLength(3);
	expect(bottom(SOLAR.colour)).toBeCloseTo(top(WIND.colour));
});

test.each(["pie", "treemap"] as const)(
	"a %s's legend gives each entry's share",
	(type) => {
		// Act
		renderChart({ type, entries: [WIND, GAS] });

		// Assert
		expect(
			screen.getByRole("button", { name: "Wind", description: "90.9%" }),
		).toHaveAttribute("aria-pressed", "true");
		expect(
			screen.getByRole("button", { name: "Gas", description: "9.1%" }),
		).toHaveAttribute("aria-pressed", "true");
	},
);

test.each(["pie", "treemap"] as const)(
	"hiding a %s's entry keeps every legend name",
	async (type) => {
		// Arrange
		renderChart({ type, entries: [WIND, GAS] });

		// Act
		await userEvent.click(legendEntry("Gas"));

		// Assert
		expect(legendEntry("Gas")).toHaveAttribute("aria-pressed", "false");
		expect(
			screen.getByRole("button", { name: "Wind", description: "100%" }),
		).toBeInTheDocument();
	},
);

test("hiding a treemap's entry removes its tile and re-tiles the rest", async () => {
	// Arrange
	renderChart({ type: "treemap", entries: [WIND, GAS] });
	const area = () => {
		const [tile] = rectsOf(WIND.colour);
		return (
			Number(tile?.getAttribute("width")) * Number(tile?.getAttribute("height"))
		);
	};
	const before = area();

	// Act
	await userEvent.click(legendEntry("Gas"));

	// Assert
	expect(rectsOf(GAS.colour)).toEqual([]);
	expect(area()).toBeGreaterThan(before);
	expect(
		screen.getByText("100%", { selector: "[aria-hidden] > span" }),
	).toBeVisible();
});

const MANY: ChartEntry[] = Array.from({ length: 14 }, (_, index) => ({
	label: `Unit ${index + 1}`,
	colour: `#0000${(index + 16).toString(16)}`,
	values: [0, index < 12 ? (index + 1) * 100 : 0, 0],
	negative: [0, 0, 0],
}));

test("a pointer over a position shows its readout, largest first", () => {
	// Arrange
	renderChart({ type: "stacked-column", entries: MANY });

	// Act
	pointAt(COLUMN_CENTRES[1] ?? 0);

	// Assert
	const readout = screen.getByRole("status");
	expect(readout).toHaveAttribute("aria-live", "polite");
	expect(within(readout).getByText("01:00")).toBeInTheDocument();
	expect(readoutRows()).toEqual([
		"Unit 121,200MW",
		"Unit 111,100MW",
		"Unit 101,000MW",
		"Unit 9900MW",
		"Unit 8800MW",
		"Unit 7700MW",
		"Unit 6600MW",
		"Unit 5500MW",
		"Unit 4400MW",
		"Unit 3300MW",
	]);
	expect(within(readout).getByText("+ 2 more")).toBeInTheDocument();
	expect(within(readout).getByText("2 more at 0")).toBeInTheDocument();
	expect(within(readout).getByText("Total").parentElement).toHaveTextContent(
		"Total7,800MW",
	);
});

test("a readout leaves out entries at zero and has no Total on a column chart", () => {
	// Arrange
	renderChart({ type: "column", entries: [WIND, GAS, SOLAR, STORAGE] });

	// Act
	pointAt(COLUMN_CENTRES[2] ?? 0);

	// Assert
	expect(readoutRows()).toEqual([
		"Wind6,000MW",
		"Solar3,000MW",
		"Storage200MW",
	]);
	expect(screen.getByText("1 more at 0")).toBeInTheDocument();
	expect(screen.queryByText("Total")).toBeNull();
});

test("a readout shows a net value below zero", () => {
	// Arrange
	renderChart({ type: "column", entries: [WIND, STORAGE] });

	// Act
	pointAt(COLUMN_CENTRES[1] ?? 0);

	// Assert
	expect(readoutRows()).toEqual(["Wind5,000MW", "Storage-800MW"]);
});

test("a hidden entry leaves the readout", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "stacked-column" });
	await user.click(legendEntry("Solar"));

	// Act
	pointAt(COLUMN_CENTRES[1] ?? 0);

	// Assert
	expect(readoutRows()).toEqual(["Wind5,000MW", "Gas500MW"]);
});

test("the pointer leaving the plot clears the readout", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column" });
	await user.hover(plot());
	pointAt(COLUMN_CENTRES[0] ?? 0);

	// Act
	await user.unhover(plot());

	// Assert
	expect(readoutRows()).toEqual([]);
	expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

test("on a column chart the other columns dim", () => {
	// Arrange
	renderChart({ type: "column" });

	// Act
	pointAt(COLUMN_CENTRES[1] ?? 0);

	// Assert
	const opacities = rectsOf(WIND.colour).map(
		(rect) => rect.getAttribute("fill-opacity") ?? "1",
	);
	expect(Number(opacities[1])).toBe(1);
	expect(Number(opacities[0])).toBeLessThan(1);
	expect(Number(opacities[2])).toBeLessThan(1);
});

test("a chart over time draws a crosshair with a dot on each entry", () => {
	// Arrange
	renderChart({ type: "line", entries: [WIND, GAS] });

	// Act
	pointAt(WIDTH / 2);

	// Assert
	expect(plot().querySelector(".ts-chart__crosshair-rule--x")).not.toBeNull();
	const dots = [...document.querySelectorAll("svg[aria-hidden] circle")];
	expect(dots.map((dot) => dot.getAttribute("fill"))).toEqual([
		WIND.colour,
		GAS.colour,
	]);
	expect(new Set(dots.map((dot) => dot.getAttribute("cx"))).size).toBe(1);
	expect(
		within(screen.getByRole("status")).getByText("01:00"),
	).toBeInTheDocument();
});

test("an entry at zero has no dot on the crosshair", () => {
	// Arrange
	renderChart({ type: "line", entries: [WIND, GAS] });

	// Act
	pointAt(WIDTH - 20);

	// Assert
	const dots = [...document.querySelectorAll("svg[aria-hidden] circle")];
	expect(dots.map((dot) => dot.getAttribute("fill"))).toEqual([WIND.colour]);
});

test("hiding an entry while hovering takes its dot away", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "line", entries: [WIND, GAS] });
	pointAt(WIDTH / 2);
	const fills = () =>
		[...document.querySelectorAll("svg[aria-hidden] circle")].map((dot) =>
			dot.getAttribute("fill"),
		);
	expect(fills()).toContain(GAS.colour);

	// Act
	await user.click(legendEntry("Gas"));
	await user.unhover(legendEntry("Gas"));

	// Assert
	expect(fills()).toEqual([WIND.colour]);
});

test.each(["stacked-area", "stacked-line"])(
	"a %s entry with both signs at a position has one dot, on its net side",
	(type) => {
		// Arrange
		renderChart({ type: type as ChartType, entries: [WIND, STORAGE] });

		// Act
		pointAt(50);

		// Assert
		const zero = Number(
			[...plot().querySelectorAll("text")]
				.find((text) => text.textContent === "0")
				?.getAttribute("y"),
		);
		const storage = [
			...document.querySelectorAll(
				`svg[aria-hidden] circle[fill="${STORAGE.colour}"]`,
			),
		].map((dot) => Number(dot.getAttribute("cy")));
		expect(storage).toHaveLength(1);
		expect(storage[0]).toBeGreaterThan(zero + 1);
	},
);

test("a stacked chart's dots sit on each layer's edge", () => {
	// Arrange
	renderChart({ type: "stacked-area", entries: [WIND, GAS] });

	// Act
	pointAt(40);

	// Assert
	const [wind, gas] = [
		...document.querySelectorAll("svg[aria-hidden] circle"),
	].map((dot) => Number(dot.getAttribute("cy")));
	const zero = Number(
		[...plot().querySelectorAll("text")]
			.find((text) => text.textContent === "0")
			?.getAttribute("y"),
	);
	// Gas stacks 1,000 on Wind's 4,000: its edge is a fifth higher again.
	expect(zero - (gas ?? 0)).toBeCloseTo(((zero - (wind ?? 0)) * 5) / 4);
});

test.each(["stacked-area", "stacked-line"])(
	"a %s chart's dot for a value below zero sits on its edge below the axis",
	(type) => {
		// Arrange
		renderChart({ type: type as ChartType, entries: [WIND, STORAGE] });

		// Act
		pointAt(WIDTH / 2);

		// Assert
		const zero = Number(
			[...plot().querySelectorAll("text")]
				.find((text) => text.textContent === "0")
				?.getAttribute("y"),
		);
		const cy = (entry: ChartEntry) =>
			[
				...document.querySelectorAll(
					`svg[aria-hidden] circle[fill="${entry.colour}"]`,
				),
			].map((dot) => Number(dot.getAttribute("cy")));
		const [wind] = cy(WIND);
		const storage = cy(STORAGE);
		expect(storage).toHaveLength(1);
		// Storage's −800 sits 800/5,000 of Wind's height below zero.
		expect((storage[0] ?? 0) - zero).toBeCloseTo(
			((zero - (wind ?? 0)) * 800) / 5000,
		);
	},
);

test("the readout flips to the left at the plot's far edge", () => {
	// Arrange
	renderChart({ type: "column" });

	const left = () =>
		Number.parseFloat(
			screen.getByRole("status").parentElement?.style.left ?? "",
		);

	// Act
	pointAt(COLUMN_CENTRES[0] ?? 0);
	const near = left();
	pointAt(COLUMN_CENTRES[2] ?? 0);
	const far = left();

	// Assert
	const wind = rectsOf(WIND.colour)[2];
	const solar = rectsOf(SOLAR.colour)[2];
	const centre =
		(Number(wind?.getAttribute("x")) +
			Number(solar?.getAttribute("x")) +
			Number(solar?.getAttribute("width"))) /
		2;
	expect(near).toBeGreaterThan(COLUMN_CENTRES[0] ?? 0);
	expect(far + READOUT_WIDTH).toBeLessThan(centre);
});

test("a flipped readout stays inside the plot", () => {
	// Arrange
	stubPlotRect(400, HEIGHT);
	render(
		<Chart
			type="column"
			title="Dispatch"
			entries={[WIND, GAS]}
			positions={HOURS}
			unit="MW"
			width={400}
			height={HEIGHT}
		/>,
	);

	// Act
	fireEvent.pointerMove(plot(), { clientX: 218, clientY: 120 });

	// Assert
	const style = screen.getByRole("status").parentElement?.style;
	expect(Number.parseFloat(style?.left ?? "")).toBeGreaterThanOrEqual(48);
});

test("a readout in a plot narrower than the card takes the plot's width", () => {
	// Arrange
	stubPlotRect(200, HEIGHT);
	render(
		<Chart
			type="column"
			title="Dispatch"
			entries={[WIND, GAS]}
			positions={HOURS}
			unit="MW"
			width={200}
			height={HEIGHT}
		/>,
	);

	// Act
	fireEvent.pointerMove(plot(), { clientX: 100, clientY: 120 });

	// Assert
	const style = screen.getByRole("status").parentElement?.style;
	const left = Number.parseFloat(style?.left ?? "");
	expect(left).toBeGreaterThanOrEqual(48);
	expect(left + Number.parseFloat(style?.width ?? "")).toBeLessThanOrEqual(
		200 - 12,
	);
});

const REGIONS = {
	kind: "groups",
	names: ["North", "Midlands", "South"],
} as const;

function barRow(name: string) {
	const index = REGIONS.names.indexOf(name as never);
	const rect = rectsOf(WIND.colour)[index];
	return (
		Number(rect?.getAttribute("y")) + Number(rect?.getAttribute("height")) / 2
	);
}

function readoutTop() {
	return Number.parseFloat(
		screen.getByRole("status").parentElement?.style.top ?? "",
	);
}

test("a bar chart's readout opens below a top row", () => {
	// Arrange
	renderChart({ type: "bar", positions: REGIONS, entries: [WIND, GAS] });

	// Act
	fireEvent.pointerMove(plot(), { clientX: 300, clientY: 40 });

	// Assert
	expect(
		within(screen.getByRole("status")).getByText("North"),
	).toBeInTheDocument();
	expect(readoutTop()).toBeGreaterThan(barRow("North"));
});

test("a bar chart's readout opens above a bottom row it cannot fit below", () => {
	// Arrange
	renderChart({ type: "bar", positions: REGIONS, entries: [WIND, GAS] }, 80);

	// Act
	fireEvent.pointerMove(plot(), { clientX: 300, clientY: HEIGHT - 50 });

	// Assert
	expect(
		within(screen.getByRole("status")).getByText("South"),
	).toBeInTheDocument();
	expect(readoutTop() + 80).toBeLessThan(barRow("South"));
});

test("a readout taller than room either side starts at the plot's top", () => {
	// Arrange
	renderChart({ type: "bar", positions: REGIONS, entries: [WIND, GAS] }, 300);

	// Act
	fireEvent.pointerMove(plot(), { clientX: 300, clientY: HEIGHT / 2 });

	// Assert
	expect(readoutTop()).toBe(24);
});

test("a bar chart's readout stays inside a narrow plot", () => {
	// Arrange
	stubPlotRect(300, HEIGHT);
	render(
		<Chart
			type="bar"
			title="Dispatch"
			entries={[WIND, GAS]}
			positions={REGIONS}
			unit="MW"
			width={300}
			height={HEIGHT}
		/>,
	);

	// Act
	fireEvent.pointerMove(plot(), { clientX: 200, clientY: 40 });

	// Assert
	const left = Number.parseFloat(
		screen.getByRole("status").parentElement?.style.left ?? "",
	);
	expect(left + READOUT_WIDTH).toBeLessThanOrEqual(300);
});

test("Show all stays reachable when every entry left is hidden", async () => {
	// Arrange
	const user = userEvent.setup();
	const { rerender } = renderChart({ type: "column", entries: [WIND, GAS] });
	await user.click(legendEntry("Gas"));

	// Act
	rerender(
		<Chart
			type="column"
			title="Dispatch"
			entries={[GAS]}
			positions={HOURS}
			unit="MW"
			width={WIDTH}
			height={HEIGHT}
		/>,
	);
	await user.click(screen.getByRole("button", { name: "Show all" }));

	// Assert
	expect(rectsOf(GAS.colour)).toHaveLength(3);
});

test("a key that moves the readout scrolls it into view, and a pointer does not", async () => {
	// Arrange
	const scrolled = vi.fn();
	Element.prototype.scrollIntoView = scrolled;
	onTestFinished(() => {
		Reflect.deleteProperty(Element.prototype, "scrollIntoView");
	});
	const user = userEvent.setup();
	renderChart({ type: "column" });
	plot().focus();
	pointAt(COLUMN_CENTRES[1] ?? 0);
	expect(scrolled).not.toHaveBeenCalled();

	// Act
	await user.keyboard("{ArrowRight}");

	// Assert
	expect(scrolled).toHaveBeenCalledWith({ block: "nearest" });
});

test("clicking one entry, then hovering another, dims the others", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column" });
	await user.click(legendEntry("Gas"));
	await user.click(legendEntry("Gas"));

	// Act
	await user.hover(legendEntry("Solar"));

	// Assert
	expect(rectsOf(dimmed(WIND.colour))).toHaveLength(3);
});

test("a line chart of more points than a canvas column chart holds still dims on hover", async () => {
	// Arrange
	const user = userEvent.setup();
	const many = (entry: ChartEntry) => ({
		...entry,
		values: Array.from({ length: CANVAS_BARS }, (_, index) => index),
		negative: Array.from({ length: CANVAS_BARS }, () => 0),
	});
	renderChart({
		type: "line",
		entries: [many(WIND), many(GAS)],
		positions: {
			kind: "groups",
			names: Array.from({ length: CANVAS_BARS }, (_, index) => `${index}`),
		},
	});

	// Act
	await user.hover(legendEntry("Gas"));

	// Assert
	expect(
		plot().querySelector(`[stroke="${dimmed(WIND.colour)}"]`),
	).not.toBeNull();
});

test("a stacked column chart whose entries each hold one sign counts each once, and dims on hover", async () => {
	// Arrange
	const user = userEvent.setup();
	const length = 2000;
	const zeros = Array.from({ length }, () => 0);
	const ones = Array.from({ length }, () => 1);
	renderChart({
		type: "stacked-column",
		entries: [
			{ ...WIND, values: zeros, negative: ones },
			{ ...GAS, values: ones, negative: zeros },
		],
		positions: {
			kind: "groups",
			names: Array.from({ length }, (_, index) => `${index}`),
		},
	});

	// Act
	await user.hover(legendEntry("Gas"));

	// Assert
	expect(rectsOf(dimmed(WIND.colour)).length).toBeGreaterThan(0);
});

test("hiding the entry under the pointer leaves the rest at full colour", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column" });

	// Act
	await user.click(legendEntry("Gas"));

	// Assert
	expect(rectsOf(WIND.colour)).toHaveLength(3);
	expect(rectsOf(SOLAR.colour)).toHaveLength(3);
});

test("focusing the chart shows the first position, the arrow keys move the readout and Esc clears it", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column" });
	const title = () =>
		within(screen.getByRole("status")).queryByText(/^0\d:00$/);

	// Act
	plot().focus();

	// Assert
	expect(await screen.findByText("00:00", { selector: "span" })).toBeVisible();

	// Act
	await user.keyboard("{ArrowRight}");

	// Assert
	expect(title()).toHaveTextContent("01:00");

	// Act
	await user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");

	// Assert
	expect(title()).toHaveTextContent("02:00");

	// Act
	await user.keyboard("{ArrowLeft}");

	// Assert
	expect(title()).toHaveTextContent("01:00");
	expect(readoutRows()).toEqual(["Wind5,000MW", "Solar2,000MW", "Gas500MW"]);

	// Act
	await user.keyboard("{Escape}");

	// Assert
	expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

test("the arrow keys move on from a position the pointer chose", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "line", entries: [WIND, GAS] });
	plot().focus();
	fireEvent.pointerMove(plot(), { clientX: WIDTH / 2, clientY: 240 });
	const title = () =>
		within(screen.getByRole("status")).queryByText(/^0\d:00$/);
	expect(title()).toHaveTextContent("01:00");

	// Act
	await user.keyboard("{ArrowRight}");

	// Assert
	expect(title()).toHaveTextContent("02:00");
});

test("a chart with every entry hidden shows no readout", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column", entries: [WIND, GAS] });
	await user.click(legendEntry("Wind"));
	await user.click(legendEntry("Gas"));

	// Act
	pointAt(COLUMN_CENTRES[1] ?? 0);

	// Assert
	expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

test("axe finds nothing on a chart with a hidden entry and a readout", async () => {
	// Arrange
	const user = userEvent.setup();
	const { container } = renderChart({ type: "stacked-column" });
	await user.click(legendEntry("Gas"));

	// Act
	pointAt(COLUMN_CENTRES[1] ?? 0);

	// Assert
	expect((await axe.run(container)).violations).toEqual([]);
});

test("hovering an entry dims another entry's colours for each position too", async () => {
	// Arrange
	const user = userEvent.setup();
	const PER_POSITION: ChartEntry = {
		...WIND,
		colours: ["#111111", "#222222", "#333333"],
	};
	renderChart({ type: "column", entries: [PER_POSITION, GAS] });

	// Act
	await user.hover(legendEntry("Gas"));

	// Assert
	expect(rectsOf(dimmed("#222222"))).toHaveLength(1);
	expect(rectsOf("#222222")).toHaveLength(0);
});

function groupsOf(
	count: number,
	entries = 1,
): Pick<ChartProps, "positions" | "entries"> {
	const names = Array.from({ length: count }, (_, index) => `Bus ${index}`);
	return {
		positions: { kind: "groups", names },
		entries: [WIND, GAS, SOLAR].slice(0, entries).map((entry) => ({
			...entry,
			values: names.map((_, index) => index + 1),
			negative: names.map(() => 0),
		})),
	};
}

// A plot of n groups at k bars a group gives each bar 0.8 * plot / ((n + 0.2) * k)
// pixels, and 60px of the panel are axis room.
const widthFor = (groups: number, bars: number) =>
	60 + Math.ceil((MIN_BAR_WIDTH * bars * (groups + 0.2)) / 0.8);

const pinnedYAxis = () =>
	document.querySelector('[data-slot="chart-pinned-y-axis"]');

const scroller = () =>
	document.querySelector('[data-slot="chart-scroll-x"]') as HTMLElement | null;

test.each([
	["column", 60, 1],
	["column", 20, 3],
	["stacked-column", 60, 3],
] as const)(
	"a %s chart whose %i groups would draw bars thinner than the smallest scrolls sideways with its value axis pinned",
	async (type, groups, entries) => {
		// Act
		render(
			<Chart
				type={type}
				title="Dispatch"
				unit="MW"
				width={WIDTH}
				height={HEIGHT}
				{...groupsOf(groups, entries)}
			/>,
		);

		// Assert
		const bars = type === "column" ? entries : 1;
		expect(widthFor(groups, bars)).toBeGreaterThan(WIDTH);
		expect(scroller()).not.toBeNull();
		expect(scroller()?.querySelector('[data-slot="chart-panel"]')).toHaveStyle({
			width: `${widthFor(groups, bars)}px`,
		});
		await waitFor(() => expect(pinnedYAxis()).not.toBeNull());
		const axis = pinnedYAxis() as HTMLElement;
		expect(scroller()?.contains(axis)).toBe(true);
		expect(axis).toHaveClass("sticky");
		expect(within(axis).getByText("MW")).toBeInTheDocument();
		expect(within(axis).getAllByText(/\d/).length).toBeGreaterThan(1);
	},
);

test("a scrolling column chart leaves its scrollbar room under its labels", () => {
	// Act
	render(
		<Chart
			type="column"
			title="Dispatch"
			unit="MW"
			width={WIDTH}
			height={HEIGHT}
			{...groupsOf(60, 1)}
		/>,
	);

	// Assert
	expect(scroller()).toHaveClass("pb-2.5");
});

test("a scrolling column chart whose labels stay level keeps its height", () => {
	// Arrange
	const names = Array.from({ length: 60 }, (_, index) => String(index % 10));

	// Act
	render(
		<Chart
			type="column"
			title="Dispatch"
			unit="MW"
			width={WIDTH}
			height={HEIGHT}
			positions={{ kind: "groups", names }}
			entries={groupsOf(60, 1).entries}
		/>,
	);

	// Assert
	expect(scroller()).not.toHaveClass("pb-2.5");
});

test("hiding an entry keeps a scrolling column chart its width, so its labels stay put", async () => {
	// Arrange
	const user = userEvent.setup();
	render(
		<Chart
			type="column"
			title="Dispatch"
			unit="MW"
			width={WIDTH}
			height={HEIGHT}
			{...groupsOf(20, 3)}
		/>,
	);

	// Act
	await user.click(legendEntry("Gas"));

	// Assert
	expect(scroller()?.querySelector('[data-slot="chart-panel"]')).toHaveStyle({
		width: `${widthFor(20, 3)}px`,
	});
});

test("a column chart that may not scroll draws no scroller however many bars it has", () => {
	// Act
	render(
		<Chart
			type="column"
			title="Dispatch"
			unit="MW"
			width={WIDTH}
			height={HEIGHT}
			scrolls={false}
			{...groupsOf(60, 1)}
		/>,
	);

	// Assert
	expect(scroller()).toBeNull();
	expect(pinnedYAxis()).toBeNull();
});

test.each([
	["column", 40, 1],
	["column", 10, 3],
	["bar", 200, 1],
] as const)(
	"a %s chart of %i groups that draws its bars at least the smallest width does not scroll",
	(type, groups, entries) => {
		// Act
		render(
			<Chart
				type={type}
				title="Dispatch"
				unit="MW"
				width={WIDTH}
				height={HEIGHT}
				{...groupsOf(groups, entries)}
			/>,
		);

		// Assert
		expect(scroller()).toBeNull();
		expect(pinnedYAxis()).toBeNull();
	},
);

// Seven 160px columns and the 4px gaps between them, so three rows hold 21 entries.
const FULL_WIDTH = 1144;

const colourOf = (unit: number) => `#${unit.toString(16).padStart(6, "0")}`;

const units = (count: number): ChartEntry[] =>
	Array.from({ length: count }, (_, index) => ({
		label: `Unit ${index + 1}`,
		colour: colourOf(index + 1),
		values: [index + 1, index + 1, index + 1],
		negative: [0, 0, 0],
	}));

function legendNames() {
	return screen
		.getAllByRole("button", { pressed: true })
		.map((button) => button.textContent);
}

const filterBox = () =>
	screen.queryByRole("searchbox", { name: "Filter the legend" });

test("a legend longer than three rows shows three rows less one, largest first, then +N more and a filter box", () => {
	// Act
	renderChart({ type: "column", entries: units(40), width: FULL_WIDTH });

	// Assert
	expect(legendNames()).toEqual(
		Array.from({ length: 20 }, (_, index) => `Unit ${40 - index}`),
	);
	expect(screen.getByRole("button", { name: "+20 more" })).toHaveAttribute(
		"aria-expanded",
		"false",
	);
	expect(filterBox()).toHaveAttribute("placeholder", "Filter 40 entries");
});

test.each([
	[22, 20, "+2 more", true],
	[21, 21, null, false],
	[12, 12, null, false],
])(
	"a full-width legend of %i entries shows %i, %s, and a filter box: %s",
	(count, shown, more, filterable) => {
		// Act
		renderChart({ type: "column", entries: units(count), width: FULL_WIDTH });

		// Assert
		expect(legendNames()).toHaveLength(shown);
		expect(
			screen.queryByRole("button", { name: /more$/ })?.textContent ?? null,
		).toBe(more);
		expect(filterBox() !== null).toBe(filterable);
	},
);

test.each([
	[7, 5, true],
	[6, 6, false],
])(
	"a legend two columns wide of %i entries shows %i, and a filter box: %s",
	(count, shown, filterable) => {
		// Act
		// Two 160px columns and the 4px gap between them.
		renderChart({ type: "column", entries: units(count), width: 324 });

		// Assert
		expect(legendNames()).toHaveLength(shown);
		expect(filterBox() !== null).toBe(filterable);
	},
);

test("+N more opens every entry in a scroll box, and Show fewer cuts it back, each moving the focus", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column", entries: units(40), width: FULL_WIDTH });

	// Act
	await user.click(screen.getByRole("button", { name: "+20 more" }));

	// Assert
	expect(legendNames()).toHaveLength(40);
	expect(
		legendEntry("Unit 1").closest('[data-slot="scroll-area"]'),
	).toHaveClass("max-h-39");
	expect(legendEntry("Unit 20")).toHaveFocus();
	// A focus a click moved dims no marks.
	expect(rectsOf(colourOf(1))).toHaveLength(3);
	const fewer = screen.getByRole("button", { name: "Show fewer" });
	expect(fewer).toHaveAttribute("aria-expanded", "true");

	// Act
	await user.click(fewer);

	// Assert
	expect(legendNames()).toHaveLength(20);
	expect(screen.getByRole("button", { name: "+20 more" })).toHaveFocus();
});

test("the filter lists the matching entries, counts them, and fades every other entry's marks", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column", entries: units(40), width: FULL_WIDTH });

	// Act
	await user.type(filterBox() as HTMLElement, "UNIT 1");

	// Assert
	expect(legendNames()).toEqual([
		...Array.from({ length: 10 }, (_, index) => `Unit ${19 - index}`),
		"Unit 1",
	]);
	expect(screen.getByText("11 of 40 match")).toBeInTheDocument();
	expect(rectsOf(colourOf(1))).toHaveLength(3);
	expect(rectsOf(dimmed(colourOf(2)))).toHaveLength(3);

	// Act
	await user.hover(legendEntry("Unit 12"));

	// Assert
	expect(rectsOf(colourOf(12))).toHaveLength(3);
	expect(rectsOf(dimmed(colourOf(1)))).toHaveLength(3);
});

test("a filter that matches one entry says it matches, and one with more matches than three rows hold cuts them with +N more", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column", entries: units(40), width: FULL_WIDTH });

	// Act
	await user.type(filterBox() as HTMLElement, "40");

	// Assert
	expect(screen.getByText("1 of 40 matches")).toBeInTheDocument();

	// Act
	await user.clear(filterBox() as HTMLElement);
	await user.type(filterBox() as HTMLElement, "unit");

	// Assert
	expect(legendNames()).toHaveLength(20);
	expect(screen.getByRole("button", { name: "+20 more" })).toBeInTheDocument();
});

test("Show only these hides every entry the filter does not match, and Hide these hides every match", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column", entries: units(40), width: FULL_WIDTH });
	await user.type(filterBox() as HTMLElement, "3");

	// Act
	await user.click(screen.getByRole("button", { name: "Show only these" }));

	// Assert
	// Unit 3, Unit 13, Unit 23 and Unit 30 to Unit 39, each shown.
	expect(legendNames()).toHaveLength(13);
	expect(screen.queryAllByRole("button", { pressed: false })).toHaveLength(0);

	// Act
	await user.click(screen.getByRole("button", { name: "Clear the filter" }));

	// Assert
	expect(legendEntry("Unit 40")).toHaveAttribute("aria-pressed", "false");
	expect(legendEntry("Unit 22")).toHaveAttribute("aria-pressed", "false");

	// Act
	await user.click(screen.getByRole("button", { name: "Show all" }));
	await user.type(filterBox() as HTMLElement, "3");
	await user.click(screen.getByRole("button", { name: "Hide these" }));

	// Assert
	expect(screen.getAllByRole("button", { pressed: false })).toHaveLength(13);

	// Act
	await user.click(filterBox() as HTMLElement);
	await user.keyboard("{Escape}");

	// Assert
	expect(legendEntry("Unit 40")).toHaveAttribute("aria-pressed", "true");
	expect(legendEntry("Unit 39")).toHaveAttribute("aria-pressed", "false");
});

test("a cut legend keeps Show all's place beside +N more", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column", entries: units(40), width: FULL_WIDTH });
	const cell = screen.getByRole("button", { name: "+20 more" })
		.parentElement as HTMLElement;
	const reserved = within(cell).getByText("Show all").closest("button");
	expect(reserved).toHaveClass("invisible");

	// Act
	await user.click(legendEntry("Unit 40"));

	// Assert
	expect(screen.getByRole("button", { name: "Show all" })).toBe(reserved);
});

test("a legend its entries fill to three rows keeps Show all's place beside the last entry, with no row under them", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column", entries: units(21), width: FULL_WIDTH });
	const reserved = screen.getByText("Show all").closest("button");
	expect(reserved).toHaveClass("invisible");
	expect(reserved?.parentElement).toBe(legendEntry("Unit 1").parentElement);

	// Act
	await user.click(legendEntry("Unit 21"));

	// Assert
	expect(screen.getByRole("button", { name: "Show all" })).toBe(reserved);
});

test("the last of three full rows keeps the focus when a wider legend gives Show all a cell of its own", async () => {
	// Arrange
	const { rerender } = renderChart({
		type: "column",
		entries: units(21),
		width: FULL_WIDTH,
	});
	await userEvent.tab();
	while (document.activeElement !== legendEntry("Unit 1"))
		await userEvent.tab();

	// Act
	rerender(
		<Chart
			type="column"
			title="Dispatch"
			entries={units(21)}
			positions={HOURS}
			unit="MW"
			width={1308}
			height={HEIGHT}
		/>,
	);

	// Assert
	expect(legendEntry("Unit 1")).toHaveFocus();
});

test("an entry cut from the legend while it holds the keyboard's focus stops dimming the others", async () => {
	// Arrange
	const { rerender } = renderChart({
		type: "column",
		entries: units(7),
		width: FULL_WIDTH,
	});
	await userEvent.tab();
	while (document.activeElement !== legendEntry("Unit 1"))
		await userEvent.tab();
	expect(rectsOf(colourOf(2))).toHaveLength(0);

	// Act
	rerender(
		<Chart
			type="column"
			title="Dispatch"
			entries={units(7)}
			positions={HOURS}
			unit="MW"
			width={324}
			height={HEIGHT}
		/>,
	);

	// Assert
	expect(rectsOf(colourOf(2))).toHaveLength(3);
});

test("a filter that drops the entry under the pointer stops it lighting its line", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column", entries: units(40), width: FULL_WIDTH });
	(filterBox() as HTMLElement).focus();
	await user.hover(legendEntry("Unit 40"));
	expect(rectsOf(colourOf(1))).toHaveLength(0);

	// Act
	await user.keyboard("UNIT 1");

	// Assert
	expect(rectsOf(colourOf(1))).toHaveLength(3);
	expect(rectsOf(colourOf(40))).toHaveLength(0);
});

test("Escape in an opened legend clears the filter, not the dialog it sits in", async () => {
	// Arrange
	const user = userEvent.setup();
	const closed = vi.fn();
	renderChart({ type: "column", entries: units(40), width: FULL_WIDTH });
	document.addEventListener("keydown", closed);
	await user.type(filterBox() as HTMLElement, "unit");
	screen.getByRole("button", { name: "+20 more" }).focus();
	await user.keyboard("{Enter}");
	screen.getByRole("button", { name: "Show fewer" }).focus();

	// Act
	await user.keyboard("{Escape}");

	// Assert
	expect(filterBox()).toHaveValue("");
	expect(filterBox()).toHaveFocus();
	expect(closed).not.toHaveBeenCalledWith(
		expect.objectContaining({ key: "Escape" }),
	);
	document.removeEventListener("keydown", closed);
});

test("a facet fades by the legend's labels, whatever its own entries are called", async () => {
	// Arrange
	const user = userEvent.setup();
	const entries = units(40).map((entry) => ({ ...entry, id: entry.label }));
	renderChart({
		type: "column",
		entries,
		width: FULL_WIDTH,
		facets: {
			panels: [
				{
					title: "North",
					entries: entries.map((entry) => ({
						...entry,
						label: entry.label.replace("Unit", "Bus"),
					})),
				},
			],
			total: 1,
		},
	});

	// Act
	await user.type(filterBox() as HTMLElement, "UNIT 1");

	// Assert
	const bars = (unit: number) =>
		document.querySelectorAll(`rect[fill="${colourOf(unit)}"]`);
	expect(bars(1)).toHaveLength(3);
	expect(bars(2)).toHaveLength(0);
});

test("Escape on Hide these clears the filter too, and gives the focus back to the box", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column", entries: units(40), width: FULL_WIDTH });
	await user.type(filterBox() as HTMLElement, "1");
	await user.click(screen.getByRole("button", { name: "Hide these" }));

	// Act
	await user.keyboard("{Escape}");

	// Assert
	expect(filterBox()).toHaveValue("");
	expect(filterBox()).toHaveFocus();
});

test("Escape clears the filter and the legend returns to three rows", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column", entries: units(40), width: FULL_WIDTH });
	await user.type(filterBox() as HTMLElement, "1");

	// Act
	await user.keyboard("{Escape}");

	// Assert
	expect(filterBox()).toHaveValue("");
	expect(legendNames()).toHaveLength(20);
	expect(rectsOf(colourOf(2))).toHaveLength(3);
});

test("a filter that matches nothing says so, with no count, Show only these or Hide these", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column", entries: units(40), width: FULL_WIDTH });

	// Act
	await user.type(filterBox() as HTMLElement, "MANILLA");

	// Assert
	expect(screen.getByText("No entry matches “MANILLA”")).toBeInTheDocument();
	expect(screen.queryByText(/ of 40 /)).toBeNull();
	expect(screen.queryByRole("button", { name: "Show only these" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Hide these" })).toBeNull();
});

test("a legend drawn for an export lists every entry, wrapped, with no +N more or filter box", () => {
	// Act
	renderChart({
		type: "column",
		entries: units(40),
		width: FULL_WIDTH,
		exported: true,
	});

	// Assert
	expect(legendNames()).toHaveLength(40);
	expect(within(legendEntry("Unit 1")).getByText("Unit 1")).not.toHaveClass(
		"truncate",
	);
	expect(screen.queryByRole("button", { name: /more$/ })).toBeNull();
	expect(filterBox()).toBeNull();
	expect(screen.queryByText("Show all")).toBeNull();
});

test("the clear button empties the filter and gives the focus back to the box", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column", entries: units(40), width: FULL_WIDTH });
	await user.type(filterBox() as HTMLElement, "1");

	// Act
	await user.click(screen.getByRole("button", { name: "Clear the filter" }));

	// Assert
	expect(filterBox()).toHaveValue("");
	expect(filterBox()).toHaveFocus();
});

test("an opened legend widened until every entry fits drops Show fewer, and comes back cut", async () => {
	// Arrange
	const user = userEvent.setup();
	const { rerender } = renderChart({
		type: "column",
		entries: units(7),
		width: 324,
	});
	await user.click(screen.getByRole("button", { name: "+2 more" }));

	// Act
	rerender(
		<Chart
			type="column"
			title="Dispatch"
			entries={units(7)}
			positions={HOURS}
			unit="MW"
			width={FULL_WIDTH}
			height={HEIGHT}
		/>,
	);

	// Assert
	expect(legendNames()).toHaveLength(7);
	expect(screen.queryByRole("button", { name: "Show fewer" })).toBeNull();

	// Act
	rerender(
		<Chart
			type="column"
			title="Dispatch"
			entries={units(7)}
			positions={HOURS}
			unit="MW"
			width={324}
			height={HEIGHT}
		/>,
	);

	// Assert
	expect(screen.getByRole("button", { name: "+2 more" })).toBeInTheDocument();
});

test("a chart left with one entry, and so no legend, fades nothing the filter left", async () => {
	// Arrange
	const user = userEvent.setup();
	const { rerender } = renderChart({
		type: "column",
		entries: units(40),
		width: FULL_WIDTH,
	});
	await user.type(filterBox() as HTMLElement, "Unit 2");

	// Act
	rerender(
		<Chart
			type="column"
			title="Dispatch"
			entries={units(1)}
			positions={HOURS}
			unit="MW"
			width={FULL_WIDTH}
			height={HEIGHT}
		/>,
	);

	// Assert
	expect(rectsOf(colourOf(1))).toHaveLength(3);
});

test("a column chart painted on a canvas still fades the entries the filter does not match", async () => {
	// Arrange
	// jsdom has no 2D context; this one records every fill and reads back nothing.
	const fills = new Set<unknown>();
	const context: object = new Proxy(
		{},
		{
			get: (_, key) =>
				key === "canvas"
					? document.createElement("canvas")
					: key === "measureText"
						? () => ({ width: 0 })
						: () => context,
			set: (_, key, value) => {
				if (key === "fillStyle") fills.add(value);
				return true;
			},
		},
	);
	vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
		context as CanvasRenderingContext2D,
	);
	onTestFinished(() => {
		vi.restoreAllMocks();
	});
	const length = Math.ceil(CANVAS_BARS / 40) + 1;
	const user = userEvent.setup();
	renderChart({
		type: "column",
		entries: units(40).map((entry) => ({
			...entry,
			values: Array.from({ length }, () => 1),
			negative: Array.from({ length }, () => 0),
		})),
		positions: {
			kind: "groups",
			names: Array.from({ length }, (_, index) => `${index}`),
		},
		width: FULL_WIDTH,
	});
	expect(plot().querySelector("canvas")).not.toBeNull();

	// Act
	await user.type(filterBox() as HTMLElement, "Unit 1");

	// Assert
	// The canvas resolves each paint through CSS, so Unit 2 at a fifth reads back as this.
	await waitFor(() =>
		expect(fills).toContain("color(srgb 0 0 0.00784314 / 0.2)"),
	);
});

const widen = (
	rerender: (ui: React.ReactElement) => void,
	count: number,
	width: number,
) =>
	rerender(
		<Chart
			type="column"
			title="Dispatch"
			entries={units(count)}
			positions={HOURS}
			unit="MW"
			width={width}
			height={HEIGHT}
		/>,
	);

test("a legend whose last row its entries fill keeps Show all's place beside the last entry, short of three rows too", () => {
	// Act
	renderChart({ type: "column", entries: units(7), width: FULL_WIDTH });

	// Assert
	const reserved = screen.getByText("Show all").closest("button");
	expect(reserved?.parentElement).toBe(legendEntry("Unit 1").parentElement);
});

test("a filter that matches nothing keeps Show all beside the message while entries are hidden", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column", entries: units(40), width: FULL_WIDTH });
	await user.click(legendEntry("Unit 40"));

	// Act
	await user.type(filterBox() as HTMLElement, "MANILLA");
	await user.click(screen.getByRole("button", { name: "Show all" }));

	// Assert
	await user.clear(filterBox() as HTMLElement);
	expect(legendEntry("Unit 40")).toHaveAttribute("aria-pressed", "true");
});

test("Escape with no filter closes an opened legend and gives the focus back to +N more", async () => {
	// Arrange
	const user = userEvent.setup();
	renderChart({ type: "column", entries: units(40), width: FULL_WIDTH });
	await user.click(screen.getByRole("button", { name: "+20 more" }));

	// Act
	await user.keyboard("{Escape}");

	// Assert
	expect(legendNames()).toHaveLength(20);
	expect(screen.getByRole("button", { name: "+20 more" })).toHaveFocus();
});

test.each(["+2 more", "Show fewer"])(
	"a resize that removes a focused %s gives the focus to the last entry",
	async (name) => {
		// Arrange
		const user = userEvent.setup();
		const { rerender } = renderChart({
			type: "column",
			entries: units(7),
			width: 324,
		});
		if (name === "Show fewer")
			await user.click(screen.getByRole("button", { name: "+2 more" }));
		act(() => screen.getByRole("button", { name }).focus());

		// Act
		widen(rerender, 7, FULL_WIDTH);

		// Assert
		expect(legendEntry("Unit 1")).toHaveFocus();
	},
);

test("the legend is a group named Legend", () => {
	// Act
	renderChart({ type: "column", entries: units(40), width: FULL_WIDTH });

	// Assert
	expect(screen.getByRole("group", { name: "Legend" })).toBeInTheDocument();
});
